/* Copyright 1992-2012 AUTHORS.
   See the LICENSE file for license information. */

# ifndef WASM_INTERP_HH
# define WASM_INTERP_HH

// Cooperative return statuses for vm_resume() and WasmInterp::step_slice().
enum WasmRunStatus {
  WASM_RUN_BUSY          = 0, // timeslice expired; more work ready
  WASM_RUN_SLEEPING      = 1, // idle in TWAINS awaiting signal/timer/I/O
  WASM_RUN_EXITED        = 2, // VM called OS::terminate()
  WASM_RUN_BOUNDARY_DONE = 3, // internal: EvalBoundaryFrame finished
  WASM_RUN_IDLE          = 4  // internal: no frames on currentProcess
};

class WasmInterp {
 public:
  // Initialize a Process's empty VMTop anchor on its stack.
  static void init_process_stack(Process* p);

  // Stack inspection helpers
  static WasmFrame* top_anchor(Process* p);
  static WasmFrame* top_frame(Process* p);
  static void set_top_frame(Process* p, WasmFrame* top);

  // Push / pop explicit frames inside Process::stk
  static WasmFrame* alloc_frame(Process* p, size_t bytes, WasmFrameKind kind);
  static void pop_frame(Process* p, WasmFrame* expected);

  // Push a new Self method/block activation frame
  static WasmSelfFrame* push_self_frame(Process* p,
                                        oop rcv, oop sel, oop del,
                                        oop meth, oop mh,
                                        oop* args, int32 nargs);

  // Zap cloned blocks of a SelfFrame when popping (normal return, NLR, abort, kill)
  static void zap_self_frame_blocks(WasmSelfFrame* sf);

  // Run the flat explicit-frame interpreter loop until deadline_ms, sleep, exit,
  // stop_boundary completes, or currentProcess switches away from restrict_proc.
  static WasmRunStatus step_slice(double deadline_ms,
                                  WasmEvalBoundaryFrame* stop_boundary = NULL,
                                  Process* restrict_proc = NULL);

  // Synchronous C++ -> Self entry point (used by interpret() / runDoItMethod / Parser)
  static oop eval_sync(oop rcv, oop sel, oop del, oop meth, oop mh, oop* args, int32 nargs);

  // Asynchronous top-level DoIt push (for c_nesting_depth == 0 startup / REPL)
  static WasmEvalBoundaryFrame* push_top_level_doit(oop rcv, oop meth, oop* args, int32 nargs);

  // Process lifecycle operations without setjmp/longjmp or SetSPAndCall
  static void kill_process(Process* proc, bool is_abort);
  static void kill_frames_up_to(Process* proc, abstract_vframe* vf);
  static void goto_bytecode(Process* proc, abstract_vframe* vf, smi newBCI,
                            objVectorOop exprStack, void* FH);
  static void handle_non_lifo();
  static void start_vm_process();

  // Nesting depth of synchronous C++ -> Self evaluations (0 at top-level)
  static int32 c_nesting_depth;
  static bool  exited;
  static int   exit_code;

 private:
  static void deliver_result_to_sender(Process* p, oop res);
  static void handle_stack_overflow(Process* p);
  static void handle_self_frame_nlr(Process* p, WasmSelfFrame* sf);
  static bool check_prologue_preemption(Process* p, WasmSelfFrame* sf);
  static void step_self_frame_bytecode(Process* p, WasmSelfFrame* sf);
  static void start_send(Process* p, WasmSelfFrame* sf, LookupType type,
                         oop delegatee, fint arg_count);
  static void start_prim(Process* p, WasmSelfFrame* sf, int32 resSP);
  static void start_lookup_and_send(Process* p, WasmSelfFrame* sf,
                                    LookupType type, oop mh,
                                    oop delOrNameToSend, int32 resSP);
  static void start_unwind_protect(Process* p, WasmSelfFrame* sf,
                                   oop doBlock, oop protectBlock, int32 resSP);
  static void start_yield(Process* p, WasmSelfFrame* sf,
                          oop rcvr, oop arg, int32 resSP);
  static void start_twains(Process* p, WasmSelfFrame* sf,
                           oop rcvr, oop* args, int32 nargs,
                           bool hasFailBlock, int32 resSP);
  static void start_mirror_evaluate(Process* p, WasmSelfFrame* sf,
                                    oop rcvr, oop* args, int32 nargs,
                                    bool hasFailBlock, int32 resSP);
  static void fail_primitive(Process* p, WasmSelfFrame* sf, oop errMark,
                             bool hasFailBlock, int32 resSP);
  static void push_or_eval_lookup(Process* p, simpleLookup& L,
                                  oop* argp, int32 nargs);
  static void finish_process_start(Process* p, WasmProcessStartFrame* pf, oop res);
  static void switch_to_process(Process* target, bool initializing);
};

// External virtual timer & signal hooks
extern void   wasm_timers_poll(double now_ms);
extern double wasm_timers_next_wakeup_ms(double now_ms);
extern void   wasm_deliver_signal(int ossig);

// Stdin ring buffer hooks (used by unixPrims.cpp and emscriptenMain.cpp)
extern bool  wasm_stdin_has_data_or_eof();
extern int   wasm_stdin_read(void* buf, size_t count);
extern bool  wasm_stdin_is_active();

# endif // WASM_INTERP_HH
