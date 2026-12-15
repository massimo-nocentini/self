/* Copyright 1992-2012 AUTHORS.
   See the LICENSE file for license information. */

# ifdef INTERFACE_PRAGMAS
  # pragma interface
# endif

// Explicit frame layout for WASM_ARCH inside each Process::stk buffer.
//
// Frames grow strictly downward from stk.end(), 8-byte aligned.
// frame* IS WasmFrame*.
//
// Below the active top frame sits a 24-byte VMTop anchor frame whose
// sender points to the top real frame (SelfFrame or continuation frame).
// Process::suspendedSP always points to that process's VMTop anchor so
// Stack::first_VM_frame(), Stack::last_self_frame(), currentFrame(),
// Process::contains(), and Stack::isStackOverflow() all work seamlessly.

enum WasmFrameKind : uint32 {
  WASM_FRAME_VM_TOP         = 0,
  WASM_FRAME_SELF           = 1,
  WASM_FRAME_PROCESS_START  = 2,
  WASM_FRAME_TWAINS         = 3,
  WASM_FRAME_YIELD          = 4,
  WASM_FRAME_PREEMPT        = 5,
  WASM_FRAME_UNWIND_PROTECT = 6,
  WASM_FRAME_EVAL_BOUNDARY  = 7
};

static const uint32 WASM_FRAME_MAGIC = 0x5741534Cu; // low 2 bits == 00
const int32 frame_word_alignment = 2;             // 8-byte aligned WasmFrame
const int32 frame_alignment_offset = 0;

struct WasmFrame {
  uint32        magic;
  WasmFrameKind kind;
  WasmFrame*    sender;
  uint32        frame_bytes;   // total byte size of this frame (8-byte aligned)
  uint32        generation_id; // monotonic frame ID (even, low 2 bits == 00)
  uint32        _pad;

  bool is_valid() const { return magic == WASM_FRAME_MAGIC; }
  bool is_self()  const { return kind == WASM_FRAME_SELF; }
  frame* as_frame()     { return reinterpret_cast<frame*>(this); }
  static WasmFrame* from_frame(frame* f) { return reinterpret_cast<WasmFrame*>(f); }
  static const WasmFrame* from_frame(const frame* f) { return reinterpret_cast<const WasmFrame*>(f); }
};

struct WasmSelfFrame : public WasmFrame {
  // Pending send / primitive continuation state across callee returns
  int32      pending_res_sp;
  LookupType pending_lookup_type;
  uint32     pending_flags; // bit 0: has_send, bit 1: has_fail_block, bit 2: is_prim
  oop        pending_delegatee;
  // Raw aligned storage for in-place `interpreter` (constructed via placement new)
  // followed immediately in Process::stk by inline oop arrays:
  //   cloned_blocks[length_literals], locals[length_locals], stack[length_stack]
  // Access via wasm_self_frame_interp(WasmSelfFrame*).
  uint32     interp_offset; // byte offset from `this` to embedded interpreter
};

struct WasmProcessStartFrame : public WasmFrame {
  Process* proc;
  oop      saved_method;
  bool     started;
};

struct WasmTwainsFrame : public WasmFrame {
  processOop   receiver_proc_obj;
  objVectorOop result_arg;
  oop          stop_oop;
  Process*     target_proc;
  bool         stepping;
  bool         awaiting_signal; // proc == twainsProcess (idle wait)
  bool         transferred;     // already transferred to target_proc
};

struct WasmYieldFrame : public WasmFrame {
  oop saved_rcvr;
};

struct WasmPreemptFrame : public WasmFrame {
  uint32 flags; // bit 0: from_prologue
};

struct WasmUnwindProtectFrame : public WasmFrame {
  oop    do_block;
  oop    protect_block;
  oop    saved_nlr_res;
  oop    nlr_arg;
  int32  orig_nlr_home;
  int32  orig_nlr_home_id;
  uint32 stage; // 0: running do_block, 1: running protect_block
  bool   orig_aborting;
};

struct WasmEvalBoundaryFrame : public WasmFrame {
  oop    result;
  int32  saved_nesting;
  int32  nargs;
  bool   completed;
  bool   is_doit;
  bool   is_mirror_eval;
  // Followed by `oop incoming_args[nargs]` inside the same stack allocation
  oop* incoming_args() { return reinterpret_cast<oop*>(this + 1); }
};

inline size_t wasm_align8(size_t n) { return (n + 7u) & ~size_t(7u); }

// Forward declaration of helper defined in frame_wasm.cpp / wasm_interp.cpp
interpreter* wasm_self_frame_interp(WasmSelfFrame* sf);
