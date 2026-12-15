/* Copyright 1992-2012 AUTHORS.
   See the LICENSE file for license information. */

# include <deque>
# include <new>
# include <string>
# include <emscripten.h>
# include "_shell.cpp.incl"
# include "wasm_interp.hh"

// Implemented in shell.cpp for EMSCRIPTEN_VERSION
extern void shell_wasm_init(int argc, char* argv[]);
extern bool shell_wasm_post_read_snapshot();
extern void shell_wasm_clear_post_read_snapshot();
extern int  shell_wasm_parse_next_method(Scanner* scanner, oop& out_method);

// ---------------------------------------------------------------------------
// Non-blocking stdin ring buffer for Node & Browser REPL
// ---------------------------------------------------------------------------

static const size_t WASM_STDIN_CAP = 65536;
static unsigned char wasm_stdin_buf[WASM_STDIN_CAP];
static size_t wasm_stdin_head = 0;
static size_t wasm_stdin_tail = 0;
static bool   wasm_stdin_eof_flag = false;
static bool   wasm_stdin_ring_enabled = false;

static inline size_t wasm_stdin_count() {
  return (wasm_stdin_tail + WASM_STDIN_CAP - wasm_stdin_head) % WASM_STDIN_CAP;
}

bool wasm_stdin_is_active() { return wasm_stdin_ring_enabled; }

bool wasm_stdin_has_data_or_eof() {
  return wasm_stdin_count() > 0 || wasm_stdin_eof_flag;
}

int wasm_stdin_read(void* buf, size_t count) {
  size_t avail = wasm_stdin_count();
  if (avail == 0) {
    if (wasm_stdin_eof_flag) return 0; // EOF
    errno = EAGAIN;
    return -1;
  }
  size_t n = count < avail ? count : avail;
  unsigned char* dst = (unsigned char*)buf;
  for (size_t i = 0; i < n; ++i) {
    dst[i] = wasm_stdin_buf[wasm_stdin_head];
    wasm_stdin_head = (wasm_stdin_head + 1) % WASM_STDIN_CAP;
  }
  return (int)n;
}

// ---------------------------------------------------------------------------
// Cooperative top-level driver state machine (c_nesting_depth == 0)
// ---------------------------------------------------------------------------

enum WasmDriverStage {
  STAGE_UNINIT = 0,
  STAGE_STARTUP_FILE,
  STAGE_POST_READ_SNAPSHOT,
  STAGE_REPL_IDLE,
  STAGE_EXITED
};

static WasmDriverStage        driver_stage = STAGE_UNINIT;
alignas(FileScanner) static char startup_scanner_storage[sizeof(FileScanner)];
static FileScanner*           startup_scanner = NULL;
static WasmEvalBoundaryFrame* active_boundary = NULL;
static bool                   active_is_repl  = false;
static double                 wasm_slice_ms   =
# ifdef WASM_DEFAULT_SLICE_MS
  (double)WASM_DEFAULT_SLICE_MS;
# else
  20.0;
# endif

static std::deque<std::string> pending_eval_queue;

void wasm_on_terminate(int code) {
  WasmInterp::exited = true;
  WasmInterp::exit_code = code;
  driver_stage = STAGE_EXITED;
  prepare_to_exit_self();
}

static bool pop_completed_boundary() {
  if (!active_boundary) return false;
  WasmFrame* top = WasmInterp::top_frame(currentProcess);
  if (top != active_boundary || !active_boundary->completed) return false;

  oop res = active_boundary->result;
  WasmInterp::pop_frame(currentProcess, active_boundary);
  active_boundary = NULL;

  currentProcess->cleanup_after_calling_self();
  if (active_is_repl && res != badOop && !WasmInterp::exited) {
    res->print_oop();
    lprintf("\n");
  }
  active_is_repl = false;

  if (Memory->needs_scavenge()) Memory->scavenge();
  return true;
}

static bool start_eval_from_string(const std::string& code, const char* label, bool print_res) {
  StringScanner scnr(code.c_str(), (int32)code.size(), label);
  oop meth = NULL;
  int st = shell_wasm_parse_next_method(&scnr, meth);
  if (st == 1 && meth != NULL) {
    active_is_repl = print_res;
    active_boundary = WasmInterp::push_top_level_doit(Memory->lobbyObj, meth, NULL, 0);
    return active_boundary != NULL;
  }
  return false;
}

static bool read_line_from_stdin_ring(std::string& out) {
  size_t avail = wasm_stdin_count();
  if (avail == 0) return false;
  // Look for newline or EOF
  size_t pos = wasm_stdin_head;
  bool found_nl = false;
  size_t len = 0;
  for (size_t i = 0; i < avail; ++i) {
    unsigned char ch = wasm_stdin_buf[pos];
    pos = (pos + 1) % WASM_STDIN_CAP;
    ++len;
    if (ch == '\n') { found_nl = true; break; }
  }
  if (!found_nl && !wasm_stdin_eof_flag) return false;
  out.resize(len);
  for (size_t i = 0; i < len; ++i) {
    out[i] = (char)wasm_stdin_buf[wasm_stdin_head];
    wasm_stdin_head = (wasm_stdin_head + 1) % WASM_STDIN_CAP;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Exported C ABI for Node & Browser drivers
// ---------------------------------------------------------------------------

int main(int argc, char* argv[]) {
  wasm_stdin_ring_enabled = true;
  shell_wasm_init(argc, argv);

  if (startUpSelfFile) {
    startup_scanner = ::new (startup_scanner_storage) FileScanner(startUpSelfFile);
    if (startup_scanner->fileError) {
      lprintf("Couldn't read file %s!\n\n", startUpSelfFile);
      wasm_on_terminate(1);
      return 1;
    }
    lprintf("Reading %s...", startup_scanner->fileName());
    driver_stage = STAGE_STARTUP_FILE;
  } else if (shell_wasm_post_read_snapshot()) {
    driver_stage = STAGE_POST_READ_SNAPSHOT;
  } else {
    driver_stage = STAGE_REPL_IDLE;
  }

  // With -sEXIT_RUNTIME=0, returning from main() hands control to the host
  // pump which drives execution via vm_resume().
  EM_ASM({
    if (typeof Module !== 'undefined' && typeof Module.onVMStarted === 'function') {
      Module.onVMStarted();
    }
  });
  return 0;
}

extern "C" {

int vm_resume() {
  if (WasmInterp::exited || driver_stage == STAGE_EXITED) {
    return WASM_RUN_EXITED;
  }

  double deadline = emscripten_get_now() + wasm_slice_ms;
  wasm_timers_poll(emscripten_get_now());

  for (;;) {
    if (WasmInterp::exited) {
      driver_stage = STAGE_EXITED;
      return WASM_RUN_EXITED;
    }

    // 1. If a top-level evaluation or scheduler process is currently active, run it!
    if (active_boundary != NULL || WasmInterp::top_frame(currentProcess) != NULL) {
      WasmRunStatus st = WasmInterp::step_slice(deadline, NULL);
      if (st == WASM_RUN_EXITED) {
        driver_stage = STAGE_EXITED;
        return WASM_RUN_EXITED;
      }
      if (st == WASM_RUN_BUSY || st == WASM_RUN_SLEEPING) {
        return (int)st;
      }
      if (st == WASM_RUN_BOUNDARY_DONE) {
        pop_completed_boundary();
        if (emscripten_get_now() >= deadline) return WASM_RUN_BUSY;
        continue;
      }
      // WASM_RUN_IDLE: fall through to advance driver stage
      pop_completed_boundary();
    }

    // 2. Advance cooperative startup / REPL state machine
    if (driver_stage == STAGE_STARTUP_FILE) {
      oop meth = NULL;
      int pst = shell_wasm_parse_next_method(startup_scanner, meth);
      if (pst == 1 && meth != NULL) {
        active_is_repl = false;
        active_boundary = WasmInterp::push_top_level_doit(Memory->lobbyObj, meth, NULL, 0);
        continue;
      }
      if (pst == 0 && !startup_scanner->is_done()) {
        // empty line/comment; keep reading
        continue;
      }
      // Finished (or error) reading startup file
      lprintf("done\n");
      startup_scanner->~FileScanner();
      startup_scanner = NULL;
      if (shell_wasm_post_read_snapshot()) {
        driver_stage = STAGE_POST_READ_SNAPSHOT;
      } else {
        driver_stage = STAGE_REPL_IDLE;
      }
      continue;
    }

    if (driver_stage == STAGE_POST_READ_SNAPSHOT) {
      shell_wasm_clear_post_read_snapshot();
      driver_stage = STAGE_REPL_IDLE;
      if (start_eval_from_string("snapshotAction postRead", "<postRead Snapshot>", false)) {
        continue;
      }
    }

    // 3. STAGE_REPL_IDLE: check queued vm_eval_string expressions first
    if (!pending_eval_queue.empty()) {
      std::string expr = pending_eval_queue.front();
      pending_eval_queue.pop_front();
      if (start_eval_from_string(expr, "<wasm eval>", true)) {
        continue;
      }
      continue;
    }

    // 4. Check non-blocking stdin ring buffer for VM# prompt lines
    if (wasm_stdin_ring_enabled) {
      std::string line;
      if (read_line_from_stdin_ring(line)) {
        if (start_eval_from_string(line, "<stdin>", true)) {
          continue;
        }
        continue;
      }
      if (wasm_stdin_eof_flag) {
        wasm_on_terminate(0);
        return WASM_RUN_EXITED;
      }
    }

    processes->idle = true;
    return WASM_RUN_SLEEPING;
  }
}

double vm_wakeup_ms() {
  if (WasmInterp::exited) return -1.0;
  return wasm_timers_next_wakeup_ms(emscripten_get_now());
}

void vm_signal(int ossig) {
  wasm_deliver_signal(ossig);
}

void vm_set_slice_ms(double ms) {
  if (ms > 0.0) wasm_slice_ms = ms;
}

void vm_dump_stacks() {
  if (processes) processes->print();
}

int vm_exit_code() {
  return WasmInterp::exit_code;
}

int vm_stdin_push(const unsigned char* data, int len) {
  wasm_stdin_ring_enabled = true;
  int pushed = 0;
  for (int i = 0; i < len; ++i) {
    size_t next = (wasm_stdin_tail + 1) % WASM_STDIN_CAP;
    if (next == wasm_stdin_head) break; // full
    wasm_stdin_buf[wasm_stdin_tail] = data[i];
    wasm_stdin_tail = next;
    ++pushed;
  }
  if (pushed > 0) {
    wasm_deliver_signal(SIGIO);
  }
  return pushed;
}

void vm_stdin_eof() {
  wasm_stdin_ring_enabled = true;
  wasm_stdin_eof_flag = true;
  wasm_deliver_signal(SIGIO);
}

int vm_stdin_pending() {
  return (int)wasm_stdin_count();
}

int vm_eval_string(const char* expr) {
  if (!expr) return 0;
  pending_eval_queue.emplace_back(expr);
  return 1;
}

} // extern "C"
