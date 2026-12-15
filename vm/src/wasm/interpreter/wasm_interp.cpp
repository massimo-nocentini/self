/* Copyright 1992-2012 AUTHORS.
   See the LICENSE file for license information. */

# include "_wasm_interp.cpp.incl"
# include "wasm_interp.hh"
# include <new>
# include <emscripten.h>

int32 WasmInterp::c_nesting_depth = 0;
bool  WasmInterp::exited          = false;
int   WasmInterp::exit_code       = 0;

static uint32 wasm_next_frame_gen = 4; // always even (low 2 bits == 00)

// ---------------------------------------------------------------------------
// Phase 3: Epoch-invalidated direct-mapped lookup & primitive caches
// Zero GC roots — O(1) epoch bump on scavenge/GC/switch_pointers/reprogram/snap
// ---------------------------------------------------------------------------

static const uint32 WASM_LOOKUP_CACHE_BITS = 13;
static const uint32 WASM_LOOKUP_CACHE_SIZE = 1u << WASM_LOOKUP_CACHE_BITS; // 8192
static const uint32 WASM_LOOKUP_CACHE_MASK = WASM_LOOKUP_CACHE_SIZE - 1u;

static const uint32 WASM_PRIM_CACHE_BITS = 9;
static const uint32 WASM_PRIM_CACHE_SIZE = 1u << WASM_PRIM_CACHE_BITS; // 512
static const uint32 WASM_PRIM_CACHE_MASK = WASM_PRIM_CACHE_SIZE - 1u;

// Sentinel for holder_oop meaning "slot lives directly on receiver (not a parent)"
// Tag bits == 0b10 (Float_Tag) with payload 0 is never a valid heap object holder.
static const oop WASM_HOLDER_IS_RECEIVER = reinterpret_cast<oop>(0x2u);

enum WasmLookupCacheKind : uint8 {
  WASM_LC_METHOD     = 0,
  WASM_LC_CONST_DATA = 1,
  WASM_LC_OBJ_READ   = 2,
  WASM_LC_OBJ_WRITE  = 3
};

struct WasmLookupCacheEntry {
  uint32    epoch;
  mapOop    rcv_map;
  stringOop sel;
  oop       target_oop; // method oop or constant data oop
  oop       holder_oop; // WASM_HOLDER_IS_RECEIVER or constant parent oop
  slotDesc* desc;       // slotDesc* for WASM_LC_OBJ_READ / WASM_LC_OBJ_WRITE
  uint8     base_type;  // NormalLookupType or ImplicitSelfLookupType
  uint8     kind;       // WasmLookupCacheKind
  int16     expected_nargs;
};

enum WasmPrimFastKind : uint8 {
  WASM_PRIM_GENERIC        = 0,
  WASM_PRIM_PERFORM        = 1,
  WASM_PRIM_UNWIND_PROTECT = 2,
  WASM_PRIM_YIELD          = 3,
  WASM_PRIM_TWAINS         = 4,
  WASM_PRIM_MIRROR_EVAL    = 5,
  WASM_PRIM_INT_ADD        = 6,
  WASM_PRIM_INT_SUB        = 7,
  WASM_PRIM_INT_MUL        = 8,
  WASM_PRIM_INT_EQ         = 9,
  WASM_PRIM_INT_NE         = 10,
  WASM_PRIM_INT_LT         = 11,
  WASM_PRIM_INT_LE         = 12,
  WASM_PRIM_INT_GT         = 13,
  WASM_PRIM_INT_GE         = 14,
  WASM_PRIM_EQ             = 15,
  WASM_PRIM_SIZE           = 16,
  WASM_PRIM_BYTE_SIZE      = 17,
  WASM_PRIM_AT             = 18,
  WASM_PRIM_AT_PUT         = 19,
  WASM_PRIM_BYTE_AT        = 20
};

struct WasmPrimCacheEntry {
  uint32    epoch;
  stringOop raw_sel;
  stringOop base_sel;
  PrimDesc* pd;
  uint8     has_fail;
  uint8     fast_kind;
};

static uint32               wasm_cache_epoch = 1;
static WasmLookupCacheEntry wasm_lookup_cache[WASM_LOOKUP_CACHE_SIZE];
static WasmPrimCacheEntry   wasm_prim_cache[WASM_PRIM_CACHE_SIZE];

void wasm_invalidate_lookup_caches() {
  ++wasm_cache_epoch;
  if (wasm_cache_epoch == 0) {
    memset(wasm_lookup_cache, 0, sizeof(wasm_lookup_cache));
    memset(wasm_prim_cache, 0, sizeof(wasm_prim_cache));
    wasm_cache_epoch = 1;
  }
}

static inline uint32 wasm_lookup_hash(mapOop rcv_map, stringOop sel, uint8 base_type) {
  uint32 h = ((uint32)(uintptr_t)rcv_map >> 2) * 2654435761u
           ^ ((uint32)(uintptr_t)sel >> 2) * 2246822519u
           ^ ((uint32)base_type * 3266489917u);
  return (h ^ (h >> WASM_LOOKUP_CACHE_BITS)) & WASM_LOOKUP_CACHE_MASK;
}

static inline uint32 wasm_prim_hash(stringOop raw_sel) {
  uint32 h = ((uint32)(uintptr_t)raw_sel >> 2) * 2654435761u;
  return (h ^ (h >> WASM_PRIM_CACHE_BITS)) & WASM_PRIM_CACHE_MASK;
}

static WasmPrimFastKind wasm_classify_prim(PrimDesc* pd) {
  if (pd->type() == UnwindProtectPrimitive) return WASM_PRIM_UNWIND_PROTECT;
  const char* pname = pd->name();
  if (!pname) return WASM_PRIM_GENERIC;
  switch (pname[0]) {
    case 'A':
      if (strcmp(pname, "At:") == 0)     return WASM_PRIM_AT;
      if (strcmp(pname, "At:Put:") == 0) return WASM_PRIM_AT_PUT;
      break;
    case 'B':
      if (strcmp(pname, "ByteAt:") == 0)  return WASM_PRIM_BYTE_AT;
      if (strcmp(pname, "ByteSize") == 0) return WASM_PRIM_BYTE_SIZE;
      break;
    case 'E':
      if (strcmp(pname, "Eq:") == 0) return WASM_PRIM_EQ;
      break;
    case 'I':
      if (strncmp(pname, "Int", 3) == 0) {
        const char* s = pname + 3;
        if (strcmp(s, "Add:") == 0) return WASM_PRIM_INT_ADD;
        if (strcmp(s, "Sub:") == 0) return WASM_PRIM_INT_SUB;
        if (strcmp(s, "Mul:") == 0) return WASM_PRIM_INT_MUL;
        if (strcmp(s, "EQ:") == 0)  return WASM_PRIM_INT_EQ;
        if (strcmp(s, "NE:") == 0)  return WASM_PRIM_INT_NE;
        if (strcmp(s, "LT:") == 0)  return WASM_PRIM_INT_LT;
        if (strcmp(s, "LE:") == 0)  return WASM_PRIM_INT_LE;
        if (strcmp(s, "GT:") == 0)  return WASM_PRIM_INT_GT;
        if (strcmp(s, "GE:") == 0)  return WASM_PRIM_INT_GE;
      }
      break;
    case 'M':
      if (strcmp(pname, "MirrorEvaluate:") == 0) return WASM_PRIM_MIRROR_EVAL;
      break;
    case 'S':
      if (strcmp(pname, "Size") == 0) return WASM_PRIM_SIZE;
      break;
    case 'T':
      if (strcmp(pname, "TWAINSResultVector:SingleStep:StopAt:") == 0) return WASM_PRIM_TWAINS;
      break;
    case 'Y':
      if (strcmp(pname, "Yield:") == 0) return WASM_PRIM_YIELD;
      break;
    default:
      break;
  }
  return WASM_PRIM_GENERIC;
}

// ---------------------------------------------------------------------------
// Stack / VMTop anchor management
// ---------------------------------------------------------------------------

WasmFrame* WasmInterp::top_anchor(Process* p) {
  if (!p || !p->lastSP()) return NULL;
  WasmFrame* wf = reinterpret_cast<WasmFrame*>(p->lastSP());
  return (wf && wf->is_valid()) ? wf : NULL;
}

WasmFrame* WasmInterp::top_frame(Process* p) {
  WasmFrame* anchor = top_anchor(p);
  if (!anchor) return NULL;
  if (anchor->kind == WASM_FRAME_VM_TOP) return anchor->sender;
  return anchor;
}

void WasmInterp::set_top_frame(Process* p, WasmFrame* top) {
  assert(p && p->hasStack(), "process must have stack");
  const size_t anchor_sz = wasm_align8(sizeof(WasmFrame));
  char* base_sp = top ? reinterpret_cast<char*>(top) : p->stackEnd();
  char* anchor_addr = base_sp - anchor_sz;
  // Clamp inside stack buffer in extreme overflow cases
  if (anchor_addr < p->stack()->base + StackMarkOffset + 16) {
    anchor_addr = p->stack()->base + StackMarkOffset + 16;
  }
  WasmFrame* anchor = reinterpret_cast<WasmFrame*>(anchor_addr);
  anchor->magic         = WASM_FRAME_MAGIC;
  anchor->kind          = WASM_FRAME_VM_TOP;
  anchor->sender        = top;
  anchor->frame_bytes   = (uint32)anchor_sz;
  anchor->generation_id = 0;
  anchor->_pad          = 0;
  p->wasm_set_suspended_sp(anchor_addr);
}

void WasmInterp::init_process_stack(Process* p) {
  if (!p || !p->hasStack()) return;
  set_top_frame(p, NULL);
  p->resetStackOverflow();
}

WasmFrame* WasmInterp::alloc_frame(Process* p, size_t bytes, WasmFrameKind kind) {
  bytes = wasm_align8(bytes);
  WasmFrame* prev = top_frame(p);
  char* top_sp = prev ? reinterpret_cast<char*>(prev) : p->stackEnd();
  char* new_sp = top_sp - bytes;

  const size_t anchor_sz = wasm_align8(sizeof(WasmFrame));
  if (new_sp - anchor_sz < p->stack()->spLimit()) {
    return NULL; // stack overflow
  }

  memset(new_sp, 0, bytes);
  WasmFrame* wf = reinterpret_cast<WasmFrame*>(new_sp);
  wf->magic         = WASM_FRAME_MAGIC;
  wf->kind          = kind;
  wf->sender        = prev;
  wf->frame_bytes   = (uint32)bytes;
  wasm_next_frame_gen += 4;
  if (wasm_next_frame_gen == 0) wasm_next_frame_gen = 4;
  wf->generation_id = wasm_next_frame_gen;
  wf->_pad          = 0;

  set_top_frame(p, wf);
  return wf;
}

void WasmInterp::pop_frame(Process* p, WasmFrame* expected) {
  assert(top_frame(p) == expected, "popping non-top WasmFrame");
  WasmFrame* prev = expected->sender;
  expected->magic = 0;
  set_top_frame(p, prev);
}

void WasmInterp::zap_self_frame_blocks(WasmSelfFrame* sf) {
  interpreter* interp = wasm_self_frame_interp(sf);
  if (!interp->cloned_blocks) return;
  for (oop* cb = interp->cloned_blocks;
       cb < interp->cloned_blocks + interp->mi.length_literals;
       ++cb) {
    if (*cb != NULL) {
      assert_block(*cb, "must be a block");
      blockOop(*cb)->kill_block();
      *cb = NULL;
    }
  }
}

WasmSelfFrame* WasmInterp::push_self_frame(Process* p,
                                           oop rcv, oop sel, oop del,
                                           oop meth, oop mh,
                                           oop* args, int32 nargs) {
  // Check block liveness BEFORE allocating/constructing frame so non-LIFO
  // block invocations never leave a half-constructed frame on the stack.
  methodMap* mm = (methodMap*)meth->map();
  if (mm->kind() == BlockMethodType) {
    blockOop b = blockOop(rcv);
    if (!b->is_live()) {
      handle_non_lifo();
      return NULL;
    }
  }

  const int32 n_lit    = mm->literals()->length();
  const int32 n_codes  = mm->codes()->length();
  const int32 n_locals = mm->length_obj_slots();

  const size_t hdr_off     = wasm_align8(sizeof(WasmSelfFrame));
  const size_t interp_size = wasm_align8(sizeof(interpreter));
  const size_t array_bytes = (size_t)(n_lit + n_locals + n_codes) * sizeof(oop);
  const size_t total       = hdr_off + interp_size + array_bytes;

  WasmFrame* raw = alloc_frame(p, total, WASM_FRAME_SELF);
  if (!raw) {
    handle_stack_overflow(p);
    return NULL;
  }

  WasmSelfFrame* sf = static_cast<WasmSelfFrame*>(raw);
  sf->pending_res_sp      = 0;
  sf->pending_lookup_type = NormalLookupType;
  sf->pending_flags       = 0;
  sf->pending_delegatee   = NULL;
  sf->interp_offset       = (uint32)hdr_off;

  char* base = reinterpret_cast<char*>(sf);
  interpreter* interp = new (base + hdr_off) interpreter(rcv, sel, del, meth, mh, args, nargs);

  oop* arrays = reinterpret_cast<oop*>(base + hdr_off + interp_size);
  interp->set_cloned_blocks(arrays);
  interp->set_locals(arrays + n_lit);
  interp->set_stack(arrays + n_lit + n_locals);
  interp->sp = 0;
  interp->pc = PrologueBCI;

  return sf;
}

// ---------------------------------------------------------------------------
// Process switching helper (updates currentProcess without SetSPAndCall)
// ---------------------------------------------------------------------------

void WasmInterp::switch_to_process(Process* target, bool initializing) {
  assert(target != NULL, "switch_to_process(NULL)");
  if (currentProcess && currentProcess->state != defunct && currentProcess != target) {
    prevProcess = currentProcess;
  } else {
    prevProcess = target;
  }

  if (initializing) {
    target->state = ready;
    init_process_stack(target);
    target->clearPreemption();
    WasmProcessStartFrame* pf = static_cast<WasmProcessStartFrame*>(
      alloc_frame(target, sizeof(WasmProcessStartFrame), WASM_FRAME_PROCESS_START));
    if (!pf) {
      preemptCause = cCouldntAllocateStack;
      target->state = aborting;
      return;
    }
    pf->proc         = target;
    pf->saved_method = target->wasm_method();
    pf->started      = false;
  } else {
    if (target->nesting > 0) {
      target->killVFrameOopsAndSetWatermark(NULL);
    }
  }

  target->patchForSingleStepping();
  currentProcess = target;
  if (currentProcess->profiler) {
    currentProcess->profiler->resume();
  }
}

void WasmInterp::finish_process_start(Process* p, WasmProcessStartFrame* pf, oop res) {
  pop_frame(p, pf);
  p->nesting = 0;
  p->preservedList.clear();
  p->killVFrameOops(NULL);
  NLRSupport::reset_have_NLR_through_C();
  SignalInterface::unblock_self_signals();

  p->state = aborting;
  processOop cpo = p->processObj();
  if (cpo) cpo->kill();

  Process* ab = p->wasm_aborter();
  if (ab) {
    p->wasm_set_aborter(NULL);
    // Restore aborter directly without switch_to_process side effects on caller
    currentProcess = ab;
  } else if (twainsProcess && twainsProcess != p) {
    if (res == badOop) {
      preemptCause = cAborted;
    } else {
      preemptCause = cTerminated;
      if (cpo) cpo->set_return_oop(res);
    }
    switch_to_process(twainsProcess, false);
  } else if (vmProcess && vmProcess != p) {
    switch_to_process(vmProcess, false);
  }
}

// ---------------------------------------------------------------------------
// Stack overflow & non-LIFO block error handling
// ---------------------------------------------------------------------------

void WasmInterp::handle_stack_overflow(Process* p) {
  p->state = stopped;
  if (twainsProcess && twainsProcess != p && c_nesting_depth == 0) {
    preemptCause = cStackOverflowed;
    switch_to_process(twainsProcess, false);
  } else {
    lprintf("\n*** Stack Overflow!!\n");
    p->stack()->print();
    NLRSupport::save_NLR_results(badOop);
  }
}

void WasmInterp::handle_non_lifo() {
  currentProcess->state = stopped;
  if (twainsProcess && twainsProcess != currentProcess && c_nesting_depth == 0) {
    preemptCause = cNonLIFOBlock;
    switch_to_process(twainsProcess, false);
  } else {
    lprintf("\n*** attempt to invoke non-lifo block (block's enclosing scope has returned)! ***\n");
    currentProcess->stack()->print();
    NLRSupport::save_NLR_results(badOop);
  }
}

// ---------------------------------------------------------------------------
// Delivering a normal return value to the sender frame
// ---------------------------------------------------------------------------

void WasmInterp::deliver_result_to_sender(Process* p, oop res) {
  WasmFrame* sender = top_frame(p);
  if (!sender) return;

  switch (sender->kind) {
    case WASM_FRAME_SELF: {
      WasmSelfFrame* sf = static_cast<WasmSelfFrame*>(sender);
      interpreter* interp = wasm_self_frame_interp(sf);
      int32 resSP = sf->pending_res_sp;
      sf->pending_flags = 0;
      sf->pending_delegatee = NULL;

      // Handle return-patch traps (vframeOop watermark / single-step / stopActivation / killing)
      if (interp->is_return_patched()) {
        ReturnPatchReason reason = interp->get_return_patch_reason();
        interp->patch_return(not_patched);
        if (reason != patched_for_profiling) {
          p->killVFrameOopsAndSetWatermark(sf->as_frame());
          if (p->stopFrame() == sf->as_frame()->vfo_locals_of_home_frame()) {
            p->stopping = true;
          }
          if (p->isSingleStepping() || p->isStopping()) {
            p->setupPreemption();
          }
        }
      }

      interp->stack[resSP] = res;
      interp->sp = resSP + 1;
      break;
    }

    case WASM_FRAME_UNWIND_PROTECT: {
      WasmUnwindProtectFrame* uf = static_cast<WasmUnwindProtectFrame*>(sender);
      if (uf->stage == 0) {
        // doBlock returned normally (no NLR)
        pop_frame(p, uf);
        deliver_result_to_sender(p, res);
      } else {
        // protectBlock returned res2 normally; restore original NLR and unwind
        NLRSupport::set_have_NLR_through_C();
        NLRSupport::set_NLR_home_from_C(uf->orig_nlr_home);
        NLRSupport::set_NLR_home_ID_from_C(uf->orig_nlr_home_id);
        NLRSupport::set_NLR_result_from_C(uf->orig_aborting ? uf->saved_nlr_res : res);
        pop_frame(p, uf);
      }
      break;
    }

    case WASM_FRAME_PROCESS_START: {
      WasmProcessStartFrame* pf = static_cast<WasmProcessStartFrame*>(sender);
      finish_process_start(p, pf, res);
      break;
    }

    case WASM_FRAME_EVAL_BOUNDARY: {
      WasmEvalBoundaryFrame* ef = static_cast<WasmEvalBoundaryFrame*>(sender);
      ef->result = res;
      ef->completed = true;
      break;
    }

    default:
      fatal1("unexpected sender frame kind %u in deliver_result_to_sender", (unsigned)sender->kind);
      break;
  }
}

// ---------------------------------------------------------------------------
// Handling NLR unwinding on a SelfFrame or continuation frame
// ---------------------------------------------------------------------------

void WasmInterp::handle_self_frame_nlr(Process* p, WasmSelfFrame* sf) {
  interpreter* interp = wasm_self_frame_interp(sf);
  oop nlr_res = NLRSupport::NLR_result_from_C();

  if ((int32)interp->block_scope_or_NLR_target() == NLRSupport::NLR_home_from_C()) {
    // Reached the home frame of the non-local return!
    NLRSupport::reset_have_NLR_through_C();
    zap_self_frame_blocks(sf);
    pop_frame(p, sf);
    deliver_result_to_sender(p, nlr_res);
  } else {
    // Keep unwinding past this frame
    zap_self_frame_blocks(sf);
    pop_frame(p, sf);
    // Leave NLRSupport::have_NLR_through_C() set for the sender
  }
}

// ---------------------------------------------------------------------------
// Preemption check at method prologue / safe point
// ---------------------------------------------------------------------------

bool WasmInterp::check_prologue_preemption(Process* p, WasmSelfFrame* sf) {
  bool need_check = fastPreemptionCheck() || Memory->needs_scavenge();
  if (!need_check && twainsProcess && p != twainsProcess &&
      !SignalInterface::are_self_signals_blocked() &&
      PendingSelfSignals::are_any_pending()) {
    preemptCause = cSignal;
    need_check = true;
  }
  if (!need_check) return false;

  if (Memory->needs_scavenge()) Memory->scavenge();

  if (twainsProcess == NULL && Memory->old_gen->needToSignalLowOnSpace) {
    Memory->old_gen->needToSignalLowOnSpace = false;
    Memory->default_low_space_handler();
  }

  frame* last = p->stack()->last_self_frame(true);
  if (last) p->killVFrameOopsAndSetWatermark(last);

  if (PendingSelfSignals::count(sigquit) != 0 || PendingSelfSignals::count(sigint) != 0) {
    if (!twainsProcess) {
      // At VM prompt / script without scheduler: abort current eval
      PendingSelfSignals::reset_keyboard_signals();
      abortSelf();
      return true;
    }
  }

  if (twainsProcess && p != twainsProcess && preemptCause != cNoCause && c_nesting_depth == 0) {
    if (SignalInterface::are_self_signals_blocked() && preemptCause == cSignal) {
      // defer until unblocked
    } else if (preemptCause == cSingleStepped && p->hasEmptyStack()) {
      if (!p->isSingleStepping()) p->setSingleStepping();
      p->patchForSingleStepping();
      // Keep setupPreemption() active so we stop at the first visible frame!
      IntervalTimer::do_all_sync_tasks();
      return false;
    } else {
      if (Memory->old_gen->needToSignalLowOnSpace) {
        preemptCause = cLowOnSpace;
        Memory->old_gen->needToSignalLowOnSpace = false;
      }
      if (p->profiler) p->profiler->suspend();
      // Push PreemptFrame on current process and switch to twainsProcess
      interpreter* sf_interp = sf ? wasm_self_frame_interp(sf) : NULL;
      WasmPreemptFrame* pf = static_cast<WasmPreemptFrame*>(
        alloc_frame(p, sizeof(WasmPreemptFrame), WASM_FRAME_PREEMPT));
      if (pf) pf->flags = (sf_interp && sf_interp->pc == PrologueBCI) ? 1u : 2u;
      p->clearPreemption();
      switch_to_process(twainsProcess, false);
      return true;
    }
  }

  if (!p->isSingleStepping() && !p->isStopping()) {
    p->clearPreemption();
  }
  IntervalTimer::do_all_sync_tasks();
  return false;
}

// ---------------------------------------------------------------------------
// Helper: push SelfFrame or evaluate data slot from a completed simpleLookup
// ---------------------------------------------------------------------------

void WasmInterp::push_or_eval_lookup(Process* p, simpleLookup& L,
                                     oop* argp, int32 nargs) {
  oop arg0 = (nargs > 0 && argp != NULL) ? argp[0] : badOop;
  oop data_res = L.result()->interpretData(L.receiver, L.selector(), arg0);
  if (data_res != badOop) {
    deliver_result_to_sender(p, data_res);
    return;
  }
  oop meth = L.result()->contents();
  oop mh   = L.result()->methodHolder_or_map(L.receiver);
  push_self_frame(p, L.receiver, L.selector(), L.delegatee(), meth, mh, argp, nargs);
}

// ---------------------------------------------------------------------------
// Special flat primitives: _OnNonLocalReturn:, _Yield:, _TWAINS
// ---------------------------------------------------------------------------

void WasmInterp::start_unwind_protect(Process* p, WasmSelfFrame* sf,
                                      oop doBlock, oop protectBlock, int32 resSP) {
  sf->pending_res_sp = resSP;
  WasmUnwindProtectFrame* uf = static_cast<WasmUnwindProtectFrame*>(
    alloc_frame(p, sizeof(WasmUnwindProtectFrame), WASM_FRAME_UNWIND_PROTECT));
  if (!uf) {
    handle_stack_overflow(p);
    return;
  }
  uf->do_block        = doBlock;
  uf->protect_block   = protectBlock;
  uf->saved_nlr_res   = NULL;
  uf->nlr_arg         = NULL;
  uf->orig_nlr_home   = 0;
  uf->orig_nlr_home_id = 0;
  uf->stage           = 0;
  uf->orig_aborting   = false;

  ResourceMark rm;
  simpleLookup L(NormalLookupType, uf->do_block, VMString[VALUE], NULL, MH_NOT_A_RESEND);
  L.perform_full_lookup_n(0);
  if (NLRSupport::have_NLR_through_C()) return;
  push_or_eval_lookup(p, L, NULL, 0);
}

void WasmInterp::start_yield(Process* p, WasmSelfFrame* sf,
                             oop rcvr, oop arg, int32 resSP) {
  sf->pending_res_sp = resSP;
  if (twainsProcess && p != twainsProcess && c_nesting_depth == 0) {
    if (p->isSingleStepping()) {
      assert(preemptCause == cSingleStepped, "wrong preemptCause");
      deliver_result_to_sender(p, rcvr);
      return;
    }
    preemptCause = cYielded;
    yieldRcvr    = rcvr;
    yieldArg     = arg;
    if (p->profiler) p->profiler->suspend();

    WasmYieldFrame* yf = static_cast<WasmYieldFrame*>(
      alloc_frame(p, sizeof(WasmYieldFrame), WASM_FRAME_YIELD));
    if (!yf) {
      handle_stack_overflow(p);
      return;
    }
    yf->saved_rcvr = rcvr;
    switch_to_process(twainsProcess, false);
    return;
  }
  // No scheduler active (or inside nested C eval): no-op
  deliver_result_to_sender(p, rcvr);
}

void WasmInterp::start_twains(Process* p, WasmSelfFrame* sf,
                              oop rcvr, oop* args, int32 nargs,
                              bool hasFailBlock, int32 resSP) {
  sf->pending_res_sp = resSP;
  if (nargs < 3 || !rcvr->is_process() || !args[0]->is_objVector()) {
    fail_primitive(p, sf, ErrorCodes::vmString_prim_error(BADTYPEERROR), hasFailBlock, resSP);
    return;
  }
  if (c_nesting_depth > 0) {
    fail_primitive(p, sf, ErrorCodes::vmString_prim_error(PRIMITIVEFAILEDERROR), hasFailBlock, resSP);
    return;
  }

  processOop procObj = processOop(rcvr);
  objVectorOop resultArg = objVectorOop(args[0]);
  oop steppingOop = args[1];
  oop stopOop = args[2];

  if (steppingOop != Memory->trueObj && steppingOop != Memory->falseObj) {
    fail_primitive(p, sf, ErrorCodes::vmString_prim_error(BADTYPEERROR), hasFailBlock, resSP);
    return;
  }
  bool stepping = (steppingOop == Memory->trueObj);

  // Use Self's own TWAINS validation helpers via a local FailureHandle
  char errBuf[128];
  const char* errMsg = NULL;
  Process* proc = procObj->process();
  if (!proc || !proc->isRunnable()) {
    fail_primitive(p, sf, ErrorCodes::vmString_prim_error(NOPROCESSERROR), hasFailBlock, resSP);
    return;
  }
  if (resultArg->length_obj_array() < PendingSelfSignals::Self_result_size()) {
    fail_primitive(p, sf, ErrorCodes::vmString_prim_error(PRIMITIVEFAILEDERROR), hasFailBlock, resSP);
    return;
  }
  vframeOop stop_vfo = NULL;
  if (stopOop == Memory->nilObj) {
    // ok
  } else if (stopOop->is_mirror() && mirrorOop(stopOop)->reflectee()->is_vframe()) {
    stop_vfo = vframeOop(mirrorOop(stopOop)->reflectee());
    if (!stop_vfo->is_live() || !proc->contains((char*)stop_vfo->locals())) {
      fail_primitive(p, sf, ErrorCodes::vmString_prim_error(NOACTIVATIONERROR), hasFailBlock, resSP);
      return;
    }
  } else {
    fail_primitive(p, sf, ErrorCodes::vmString_prim_error(BADTYPEERROR), hasFailBlock, resSP);
    return;
  }
  if (twainsProcess) {
    fail_primitive(p, sf, ErrorCodes::vmString_prim_error(PARALLELTWAINSERROR), hasFailBlock, resSP);
    return;
  }

  Unused(errBuf); Unused(errMsg);

  preemptCause  = cNoCause;
  twainsProcess = p;

  // Poll virtual timers right before entering TWAINS
  wasm_timers_poll(emscripten_get_now());

  if (PendingSelfSignals::are_any_pending() && !SignalInterface::are_self_signals_blocked()) {
    preemptCause = cSignal;
    twainsProcess = NULL;
    oop res = procObj->get_result(resultArg);
    preemptCause = cNoCause;
    deliver_result_to_sender(p, res);
    return;
  }

  WasmTwainsFrame* tf = static_cast<WasmTwainsFrame*>(
    alloc_frame(p, sizeof(WasmTwainsFrame), WASM_FRAME_TWAINS));
  if (!tf) {
    twainsProcess = NULL;
    handle_stack_overflow(p);
    return;
  }
  tf->receiver_proc_obj = procObj;
  tf->result_arg        = resultArg;
  tf->stop_oop          = stopOop;
  tf->target_proc       = proc;
  tf->stepping          = stepping;
  tf->awaiting_signal   = (proc == p);
  tf->transferred       = false;

  if (!tf->awaiting_signal) {
    if (!proc->hasStack() && !proc->allocate()) {
      preemptCause = cCouldntAllocateStack;
      proc->state = aborting;
      tf->transferred = true; // will immediately finish on next loop tick
      return;
    }
    if (stepping) {
      proc->setSingleStepping();
      preemptCause = cSingleStepped;
    }
    if (stop_vfo) proc->setStopPoint(stop_vfo);
  }
}

void WasmInterp::start_mirror_evaluate(Process* p, WasmSelfFrame* sf,
                                       oop rcvr, oop* args, int32 nargs,
                                       bool hasFailBlock, int32 resSP) {
  if (nargs != 1) {
    fail_primitive(p, sf, ErrorCodes::vmString_prim_error(ARGUMENTCOUNTERROR), hasFailBlock, resSP);
    return;
  }
  if (!rcvr->is_mirror() || !args[0]->is_mirror()) {
    fail_primitive(p, sf, ErrorCodes::vmString_prim_error(BADTYPEERROR), hasFailBlock, resSP);
    return;
  }
  oop target = mirrorOop(rcvr)->reflectee();
  oop method = mirrorOop(args[0])->reflectee();
  if ((!NakedMethods && target->is_method_like()) || target->is_vframe()) {
    fail_primitive(p, sf, ErrorCodes::vmString_prim_error(BADTYPEERROR), hasFailBlock, resSP);
    return;
  }
  if (!method->is_method_like()) {
    interpreter* interp = wasm_self_frame_interp(sf);
    interp->stack[resSP] = method;
    interp->sp = resSP + 1;
    return;
  }
  if (method->map()->kind() != OuterMethodType) {
    fail_primitive(p, sf, ErrorCodes::vmString_prim_error(BADTYPEERROR), hasFailBlock, resSP);
    return;
  }
  if (method->arg_count() != 0) {
    fail_primitive(p, sf, ErrorCodes::vmString_prim_error(ARGUMENTCOUNTERROR), hasFailBlock, resSP);
    return;
  }

  oop prep = p->prepare_to_call_self();
  if (prep->is_mark()) {
    fail_primitive(p, sf, prep, hasFailBlock, resSP);
    return;
  }

  sf->pending_res_sp = resSP;
  size_t bsize = wasm_align8(sizeof(WasmEvalBoundaryFrame));
  WasmEvalBoundaryFrame* ef = static_cast<WasmEvalBoundaryFrame*>(
    alloc_frame(p, bsize, WASM_FRAME_EVAL_BOUNDARY));
  if (!ef) {
    p->cleanup_after_calling_self();
    handle_stack_overflow(p);
    return;
  }
  ef->result         = NULL;
  ef->saved_nesting  = p->nesting;
  ef->nargs          = 0;
  ef->completed      = false;
  ef->is_doit        = true;
  ef->is_mirror_eval = true;

  push_self_frame(p, target, VMString[DO_IT], NULL, method, target, NULL, 0);
}

void WasmInterp::fail_primitive(Process* p, WasmSelfFrame* sf, oop errMark,
                                bool hasFailBlock, int32 resSP) {
  interpreter* interp = wasm_self_frame_interp(sf);
  oop errStr = errMark->memify();
  assert_string(errStr, "prim fail must return string");

  if (hasFailBlock) interp->rcvToSend = interp->stack[interp->sp - 1];
  interp->sp -= interp->arg_count;
  interp->stack[interp->sp++] = errStr;
  interp->stack[interp->sp++] = interp->selToSend;
  interp->arg_count = 2;
  interp->selToSend = VMString[hasFailBlock ? VALUE_WITH_ : PRIMITIVE_FAILED_ERROR_NAME_];

  start_lookup_and_send(p, sf, NormalLookupType, interp->rcvToSend, NULL, resSP);
}

// ---------------------------------------------------------------------------
// Primitive & message send dispatch from a SelfFrame
// ---------------------------------------------------------------------------

void WasmInterp::start_lookup_and_send(Process* p, WasmSelfFrame* sf,
                                       LookupType type, oop mh,
                                       oop delOrNameToSend, int32 resSP) {
  sf->pending_res_sp      = resSP;
  sf->pending_lookup_type = type;
  sf->pending_delegatee   = delOrNameToSend;

  interpreter* interp = wasm_self_frame_interp(sf);
  LookupType baseType = type & LookupTypeMask;
  bool cacheable = UseLocalAccessBytecodes
                && !interp->hasParentLocalSlot
                && (baseType == NormalLookupType || baseType == ImplicitSelfLookupType)
                && delOrNameToSend == NULL
                && interp->selToSend->is_string();

  if (cacheable) {
    oop rcv = interp->rcvToSend;
    mapOop rcvMap = rcv->map()->enclosing_mapOop();
    stringOop sel = stringOop(interp->selToSend);
    int32 argc = interp->arg_count;
    uint32 idx = wasm_lookup_hash(rcvMap, sel, (uint8)baseType);
    WasmLookupCacheEntry& e = wasm_lookup_cache[idx];
    if (e.epoch == wasm_cache_epoch &&
        e.rcv_map == rcvMap &&
        e.sel == sel &&
        e.base_type == (uint8)baseType &&
        e.expected_nargs == argc) {
      switch (e.kind) {
        case WASM_LC_METHOD: {
          oop resolved_mh = (e.holder_oop == WASM_HOLDER_IS_RECEIVER) ? rcv : e.holder_oop;
          oop* argp = &interp->stack[interp->sp - argc];
          push_self_frame(p, rcv, sel, NULL, e.target_oop, resolved_mh, argp, argc);
          return;
        }
        case WASM_LC_CONST_DATA: {
          interp->stack[resSP] = e.target_oop;
          interp->sp = resSP + 1;
          return;
        }
        case WASM_LC_OBJ_READ: {
          oop holderObj = (e.holder_oop == WASM_HOLDER_IS_RECEIVER) ? rcv : e.holder_oop;
          interp->stack[resSP] = holderObj->get_slot(e.desc);
          interp->sp = resSP + 1;
          return;
        }
        case WASM_LC_OBJ_WRITE: {
          oop holderObj = (e.holder_oop == WASM_HOLDER_IS_RECEIVER) ? rcv : e.holder_oop;
          oop val = interp->stack[interp->sp - argc];
          holderObj->set_slot(e.desc, val);
          interp->stack[resSP] = rcv;
          interp->sp = resSP + 1;
          return;
        }
      }
    }

    // Cache miss: run full simpleLookup and populate if safe
    uint32 epoch_before = wasm_cache_epoch;
    ResourceMark rm;
    simpleLookup L(type, rcv, sel, delOrNameToSend, mh);
    L.perform_full_lookup_n(argc);
    if (NLRSupport::have_NLR_through_C()) return;

    if (wasm_cache_epoch == epoch_before &&
        L.status == foundOne &&
        !L.saw_assignable_parent &&
        L.result() != NULL &&
        L.result()->is_real()) {
      realSlotRef* sr = L.result()->as_real();
      if (sr->holder->is_object()) {
        oop holder_enc = sr->holder->is_receiver()
          ? WASM_HOLDER_IS_RECEIVER
          : ((objectLookupTarget*)sr->holder)->obj;
        ResultType rt = sr->resultType(sel);
        if (rt == methodResult && sr->desc->is_map_slot()) {
          e.epoch          = epoch_before;
          e.rcv_map        = rcvMap;
          e.sel            = sel;
          e.target_oop     = sr->desc->data;
          e.holder_oop     = holder_enc;
          e.desc           = NULL;
          e.base_type      = (uint8)baseType;
          e.kind           = WASM_LC_METHOD;
          e.expected_nargs = (int16)argc;
        } else if (rt == constantResult && sr->desc->is_map_slot()) {
          e.epoch          = epoch_before;
          e.rcv_map        = rcvMap;
          e.sel            = sel;
          e.target_oop     = sr->desc->data;
          e.holder_oop     = holder_enc;
          e.desc           = NULL;
          e.base_type      = (uint8)baseType;
          e.kind           = WASM_LC_CONST_DATA;
          e.expected_nargs = (int16)argc;
        } else if (rt == dataResult && sr->desc->is_obj_slot()) {
          e.epoch          = epoch_before;
          e.rcv_map        = rcvMap;
          e.sel            = sel;
          e.target_oop     = NULL;
          e.holder_oop     = holder_enc;
          e.desc           = sr->desc;
          e.base_type      = (uint8)baseType;
          e.kind           = WASM_LC_OBJ_READ;
          e.expected_nargs = (int16)argc;
        } else if (rt == assignmentResult && sr->desc->is_obj_slot() && argc >= 1) {
          e.epoch          = epoch_before;
          e.rcv_map        = rcvMap;
          e.sel            = sel;
          e.target_oop     = NULL;
          e.holder_oop     = holder_enc;
          e.desc           = sr->desc;
          e.base_type      = (uint8)baseType;
          e.kind           = WASM_LC_OBJ_WRITE;
          e.expected_nargs = (int16)argc;
        }
      }
    }

    // Reload interp after potential allocation in lookupErrorCode
    interp = wasm_self_frame_interp(sf);
    oop* argp = &interp->stack[interp->sp - interp->arg_count];
    push_or_eval_lookup(p, L, argp, interp->arg_count);
    return;
  }

  ResourceMark rm;
  if (UseLocalAccessBytecodes && !interp->hasParentLocalSlot) {
    simpleLookup L(type, interp->rcvToSend, interp->selToSend, delOrNameToSend, mh);
    L.perform_full_lookup_n(interp->arg_count);
    if (NLRSupport::have_NLR_through_C()) return;
    interp = wasm_self_frame_interp(sf);
    oop* argp = &interp->stack[interp->sp - interp->arg_count];
    push_or_eval_lookup(p, L, argp, interp->arg_count);
  } else {
    interpreted_vframe ivf(sf->as_frame());
    vframeLookup L(type, interp->rcvToSend, interp->selToSend, delOrNameToSend,
                   mh, &ivf, NULL, NULL);
    L.perform_full_lookup_n(interp->arg_count);
    if (NLRSupport::have_NLR_through_C()) return;
    interp = wasm_self_frame_interp(sf);
    oop* argp = &interp->stack[interp->sp - interp->arg_count];
    push_or_eval_lookup(p, L, argp, interp->arg_count);
  }
}

void WasmInterp::start_prim(Process* p, WasmSelfFrame* sf, int32 resSP) {
  interpreter* interp = wasm_self_frame_interp(sf);
  assert_string(interp->selToSend, "must be a string by now");
  stringOop rawSel = stringOop(interp->selToSend);

  uint32 pidx = wasm_prim_hash(rawSel);
  WasmPrimCacheEntry& pe = wasm_prim_cache[pidx];
  if (pe.epoch != wasm_cache_epoch || pe.raw_sel != rawSel) {
    uint32 epoch_before = wasm_cache_epoch;
    bool hasFail = false;
    stringOop baseSel = rawSel;
    if (rawSel->has_IfFail()) {
      baseSel = rawSel->without_IfFail();
      hasFail = true;
    }
    WasmPrimFastKind fk;
    PrimDesc* pd = NULL;
    if (baseSel->has__Perform__prefix() || baseSel->has__PerformResend__prefix()) {
      fk = WASM_PRIM_PERFORM;
    } else {
      pd = ::getPrimDescOfSelector(baseSel);
      fk = wasm_classify_prim(pd);
    }
    if (wasm_cache_epoch == epoch_before) {
      pe.epoch     = epoch_before;
      pe.raw_sel   = rawSel;
      pe.base_sel  = baseSel;
      pe.pd        = pd;
      pe.has_fail  = hasFail ? 1 : 0;
      pe.fast_kind = (uint8)fk;
    } else {
      // Epoch changed during without_IfFail() allocation; reload interp and run directly
      interp = wasm_self_frame_interp(sf);
      pe.epoch = 0; // force not-cached
      interp->selToSend = baseSel;
      oop* argp  = &interp->stack[interp->sp - interp->arg_count];
      int32 nargs = interp->arg_count - (hasFail ? 1 : 0);
      if (fk == WASM_PRIM_PERFORM) {
        char* sel = baseSel->bytes();
        fint performKeywordLen = baseSel->has__Perform__prefix() ? 9 : 15;
        LookupType t = baseSel->has__Perform__prefix() ? NormalPerformType : ResendPerformType;
        interp->selToSend = interp->stack[interp->sp - interp->arg_count];
        --interp->arg_count;
        oop delToSend = NULL;
        if (strncmp(sel + performKeywordLen, "DelegatingTo:", 13) == 0) {
          t = DelegatedPerformType;
          delToSend = interp->stack[interp->sp - interp->arg_count];
          --interp->arg_count;
        }
        if (hasFail) { --interp->arg_count; --interp->sp; }
        start_lookup_and_send(p, sf, t, interp->rcvToSend, delToSend, resSP);
        return;
      }
      if (fk == WASM_PRIM_UNWIND_PROTECT) {
        if (nargs != 1) { fail_primitive(p, sf, ErrorCodes::vmString_prim_error(ARGUMENTCOUNTERROR), hasFail, resSP); return; }
        start_unwind_protect(p, sf, interp->rcvToSend, argp[0], resSP);
        return;
      }
      if (fk == WASM_PRIM_YIELD) {
        start_yield(p, sf, interp->rcvToSend, nargs >= 1 ? argp[0] : Memory->nilObj, resSP);
        return;
      }
      if (fk == WASM_PRIM_TWAINS) {
        start_twains(p, sf, interp->rcvToSend, argp, nargs, hasFail, resSP);
        return;
      }
      if (fk == WASM_PRIM_MIRROR_EVAL) {
        start_mirror_evaluate(p, sf, interp->rcvToSend, argp, nargs, hasFail, resSP);
        return;
      }
      interp->current_primDesc = pd;
      Process* before_proc = currentProcess;
      oop res = pd->fn()(interp->rcvToSend, argp, nargs);
      if (exited || currentProcess != before_proc) return;
      interp = wasm_self_frame_interp(sf);
      interp->current_primDesc = NULL;
      if (NLRSupport::have_NLR_through_C()) return;
      if (!res->is_mark()) { interp->stack[resSP] = res; interp->sp = resSP + 1; return; }
      fail_primitive(p, sf, res, hasFail, resSP);
      return;
    }
    interp = wasm_self_frame_interp(sf);
  }

  const bool hasFailBlock = (pe.has_fail != 0);
  oop* argp  = &interp->stack[interp->sp - interp->arg_count];
  int32 nargs = interp->arg_count - (hasFailBlock ? 1 : 0);
  oop rcv = interp->rcvToSend;

  // Pure leaf hot primitive fast paths (any mismatch falls through to slow path)
  switch ((WasmPrimFastKind)pe.fast_kind) {
    case WASM_PRIM_INT_ADD:
      if (nargs == 1) {
        int32 a = (int32)(intptr_t)rcv, b = (int32)(intptr_t)argp[0], r;
        if (((a | b) & Tag_Mask) == Int_Tag && !__builtin_add_overflow(a, b, &r)) {
          interp->stack[resSP] = (oop)(intptr_t)r;
          interp->sp = resSP + 1;
          return;
        }
      }
      break;
    case WASM_PRIM_INT_SUB:
      if (nargs == 1) {
        int32 a = (int32)(intptr_t)rcv, b = (int32)(intptr_t)argp[0], r;
        if (((a | b) & Tag_Mask) == Int_Tag && !__builtin_sub_overflow(a, b, &r)) {
          interp->stack[resSP] = (oop)(intptr_t)r;
          interp->sp = resSP + 1;
          return;
        }
      }
      break;
    case WASM_PRIM_INT_MUL:
      if (nargs == 1) {
        int32 a = (int32)(intptr_t)rcv, b = (int32)(intptr_t)argp[0], r;
        if (((a | b) & Tag_Mask) == Int_Tag && !__builtin_mul_overflow(a >> Tag_Size, b, &r)) {
          interp->stack[resSP] = (oop)(intptr_t)r;
          interp->sp = resSP + 1;
          return;
        }
      }
      break;
    case WASM_PRIM_INT_EQ:
      if (nargs == 1) {
        int32 a = (int32)(intptr_t)rcv, b = (int32)(intptr_t)argp[0];
        if (((a | b) & Tag_Mask) == Int_Tag) {
          interp->stack[resSP] = (a == b) ? Memory->trueObj : Memory->falseObj;
          interp->sp = resSP + 1;
          return;
        }
      }
      break;
    case WASM_PRIM_INT_NE:
      if (nargs == 1) {
        int32 a = (int32)(intptr_t)rcv, b = (int32)(intptr_t)argp[0];
        if (((a | b) & Tag_Mask) == Int_Tag) {
          interp->stack[resSP] = (a != b) ? Memory->trueObj : Memory->falseObj;
          interp->sp = resSP + 1;
          return;
        }
      }
      break;
    case WASM_PRIM_INT_LT:
      if (nargs == 1) {
        int32 a = (int32)(intptr_t)rcv, b = (int32)(intptr_t)argp[0];
        if (((a | b) & Tag_Mask) == Int_Tag) {
          interp->stack[resSP] = (a < b) ? Memory->trueObj : Memory->falseObj;
          interp->sp = resSP + 1;
          return;
        }
      }
      break;
    case WASM_PRIM_INT_LE:
      if (nargs == 1) {
        int32 a = (int32)(intptr_t)rcv, b = (int32)(intptr_t)argp[0];
        if (((a | b) & Tag_Mask) == Int_Tag) {
          interp->stack[resSP] = (a <= b) ? Memory->trueObj : Memory->falseObj;
          interp->sp = resSP + 1;
          return;
        }
      }
      break;
    case WASM_PRIM_INT_GT:
      if (nargs == 1) {
        int32 a = (int32)(intptr_t)rcv, b = (int32)(intptr_t)argp[0];
        if (((a | b) & Tag_Mask) == Int_Tag) {
          interp->stack[resSP] = (a > b) ? Memory->trueObj : Memory->falseObj;
          interp->sp = resSP + 1;
          return;
        }
      }
      break;
    case WASM_PRIM_INT_GE:
      if (nargs == 1) {
        int32 a = (int32)(intptr_t)rcv, b = (int32)(intptr_t)argp[0];
        if (((a | b) & Tag_Mask) == Int_Tag) {
          interp->stack[resSP] = (a >= b) ? Memory->trueObj : Memory->falseObj;
          interp->sp = resSP + 1;
          return;
        }
      }
      break;
    case WASM_PRIM_EQ:
      if (nargs == 1) {
        interp->stack[resSP] = (rcv == argp[0]) ? Memory->trueObj : Memory->falseObj;
        interp->sp = resSP + 1;
        return;
      }
      break;
    case WASM_PRIM_SIZE:
      if (nargs == 0 && rcv->is_objVector()) {
        interp->stack[resSP] = as_smiOop(objVectorOop(rcv)->length());
        interp->sp = resSP + 1;
        return;
      }
      break;
    case WASM_PRIM_BYTE_SIZE:
      if (nargs == 0 && rcv->is_byteVector()) {
        interp->stack[resSP] = as_smiOop(byteVectorOop(rcv)->length());
        interp->sp = resSP + 1;
        return;
      }
      break;
    case WASM_PRIM_AT:
      if (nargs == 1 && rcv->is_objVector() && argp[0]->is_smi()) {
        smi idx = smiOop(argp[0])->value();
        objVectorOop ov = objVectorOop(rcv);
        if (unsigned(idx) < unsigned(ov->length())) {
          interp->stack[resSP] = ov->obj_at(idx);
          interp->sp = resSP + 1;
          return;
        }
      }
      break;
    case WASM_PRIM_AT_PUT:
      if (nargs == 2 && rcv->is_objVector() && argp[0]->is_smi()) {
        smi idx = smiOop(argp[0])->value();
        objVectorOop ov = objVectorOop(rcv);
        if (unsigned(idx) < unsigned(ov->length())) {
          ov->obj_at_put(idx, argp[1]);
          interp->stack[resSP] = rcv;
          interp->sp = resSP + 1;
          return;
        }
      }
      break;
    case WASM_PRIM_BYTE_AT:
      if (nargs == 1 && rcv->is_byteVector() && argp[0]->is_smi()) {
        smi idx = smiOop(argp[0])->value();
        byteVectorOop bv = byteVectorOop(rcv);
        if (unsigned(idx) < unsigned(bv->length())) {
          interp->stack[resSP] = as_smiOop(u_char(bv->byte_at(idx)));
          interp->sp = resSP + 1;
          return;
        }
      }
      break;
    case WASM_PRIM_PERFORM: {
      stringOop selStr = pe.base_sel;
      char* sel = selStr->bytes();
      fint performKeywordLen = selStr->has__Perform__prefix() ? 9 : 15;
      LookupType t = selStr->has__Perform__prefix() ? NormalPerformType : ResendPerformType;
      interp->selToSend = interp->stack[interp->sp - interp->arg_count];
      --interp->arg_count;
      oop delToSend = NULL;
      if (strncmp(sel + performKeywordLen, "DelegatingTo:", 13) == 0) {
        t = DelegatedPerformType;
        delToSend = interp->stack[interp->sp - interp->arg_count];
        --interp->arg_count;
      }
      if (hasFailBlock) {
        --interp->arg_count;
        --interp->sp;
      }
      start_lookup_and_send(p, sf, t, interp->rcvToSend, delToSend, resSP);
      return;
    }
    case WASM_PRIM_UNWIND_PROTECT:
      interp->selToSend = pe.base_sel;
      if (nargs != 1) {
        fail_primitive(p, sf, ErrorCodes::vmString_prim_error(ARGUMENTCOUNTERROR), hasFailBlock, resSP);
        return;
      }
      start_unwind_protect(p, sf, rcv, argp[0], resSP);
      return;
    case WASM_PRIM_YIELD:
      interp->selToSend = pe.base_sel;
      start_yield(p, sf, rcv, nargs >= 1 ? argp[0] : Memory->nilObj, resSP);
      return;
    case WASM_PRIM_TWAINS:
      interp->selToSend = pe.base_sel;
      start_twains(p, sf, rcv, argp, nargs, hasFailBlock, resSP);
      return;
    case WASM_PRIM_MIRROR_EVAL:
      interp->selToSend = pe.base_sel;
      start_mirror_evaluate(p, sf, rcv, argp, nargs, hasFailBlock, resSP);
      return;
    case WASM_PRIM_GENERIC:
    default:
      break;
  }

  // Slow path: invoke cached PrimDesc* via uniform C++17 Wasm trampoline
  interp->selToSend = pe.base_sel;
  PrimDesc* pd = pe.pd;
  interp->current_primDesc = pd;

  Process* before_proc = currentProcess;
  oop res = pd->fn()(rcv, argp, nargs);

  // Reload state: primitive may have triggered GC, aborted, or exited
  if (exited) return;
  if (currentProcess != before_proc) return; // process switched

  interp = wasm_self_frame_interp(sf);
  interp->current_primDesc = NULL;

  if (NLRSupport::have_NLR_through_C()) {
    return; // flat loop will unwind this frame
  }

  if (!res->is_mark()) {
    interp->stack[resSP] = res;
    interp->sp = resSP + 1;
    return;
  }

  fail_primitive(p, sf, res, hasFailBlock, resSP);
}

void WasmInterp::start_send(Process* p, WasmSelfFrame* sf, LookupType type,
                            oop delegatee, fint arg_count) {
  interpreter* interp = wasm_self_frame_interp(sf);
  assert_string(interp->selToSend, "better be string");

  if (interp->mi.instruction_set != TWENTIETH_CENTURY_PLUS_ARGUMENT_COUNT_INSTRUCTION_SET) {
    arg_count = stringOop(interp->selToSend)->arg_count();
  }
  interp->arg_count = arg_count;
  interp->rcvToSend = (type == NormalLookupType)
    ? interp->stack[interp->sp - arg_count - 1]
    : interp->self;

  int32 resSP = interp->sp - arg_count - (type == NormalLookupType ? 1 : 0);

  if (stringOop(interp->selToSend)->is_prim_name()) {
    start_prim(p, sf, resSP);
  } else {
    start_lookup_and_send(p, sf, type, interp->methodHolder(), delegatee, resSP);
  }
}

// ---------------------------------------------------------------------------
// Single bytecode step on a SelfFrame (non-recursive!)
// ---------------------------------------------------------------------------

void WasmInterp::step_self_frame_bytecode(Process* p, WasmSelfFrame* sf) {
  interpreter* interp = wasm_self_frame_interp(sf);
  interp->fetch_and_decode_bytecode();

  const fint op = interp->bc.op;
  const fint x  = interp->bc.x;

  // Advance pc before executing (mirrors abstract_interpreter::interpret_method)
  ++interp->pc;

  switch (op) {
    case INDEX_CODE:
      // fetch_and_decode_bytecode() already shifted & OR'd x into is.index
      break;

    case LEXICAL_LEVEL_CODE:
      interp->is.lexical_level = interp->is.index;
      interp->is.reset_index();
      break;

    case ARGUMENT_COUNT_CODE:
      interp->is.argument_count = interp->is.index;
      interp->is.reset_index();
      break;

    case DELEGATEE_CODE: {
      interp->is.delegatee = stringOop(interp->get_literal());
      interp->is.reset_index();
      break;
    }

    case LITERAL_CODE: {
      oop lit = interp->get_literal();
      interp->do_literal_code(lit);
      interp->is.reset_index();
      break;
    }

    case READ_LOCAL_CODE:
      interp->do_read_write_local_code(false);
      interp->is.reset_index();
      interp->is.reset_lexical_level();
      break;

    case WRITE_LOCAL_CODE:
      interp->do_read_write_local_code(true);
      interp->is.reset_index();
      interp->is.reset_lexical_level();
      break;

    case SEND_CODE:
    case IMPLICIT_SEND_CODE: {
      bool isSelfImplicit = (op == IMPLICIT_SEND_CODE);
      stringOop sel = interp->get_selector();
      fint argc = interp->get_argument_count();
      LookupType type;
      if (!isSelfImplicit)                   type = NormalLookupType;
      else if (interp->is.is_undirected_resend) type = ResendLookupType;
      else if (interp->is.delegatee != NULL) type = DirectedResendLookupType;
      else                                   type = ImplicitSelfLookupType;
      oop del = interp->is.delegatee;

      interp->is.reset_index();
      interp->is.reset_send_modifiers();

      if (sel == VMString[_RESTART]) {
        interp->pc = interp->restart_pc() + 1;
      } else {
        interp->selToSend = sel;
        start_send(p, sf, type, del, argc);
      }
      break;
    }

    case BRANCH_CODE: {
      int32 target = interp->get_branch_pc();
      interp->is.reset_index();
      interp->do_branch_code(target);
      break;
    }

    case BRANCH_TRUE_CODE: {
      int32 target = interp->get_branch_pc();
      interp->is.reset_index();
      interp->do_branch_code(target, (oop)Memory->trueObj);
      break;
    }

    case BRANCH_FALSE_CODE: {
      int32 target = interp->get_branch_pc();
      interp->is.reset_index();
      interp->do_branch_code(target, (oop)Memory->falseObj);
      break;
    }

    case BRANCH_INDEXED_CODE: {
      interp->do_BRANCH_INDEXED_CODE();
      interp->is.reset_index();
      break;
    }

    case NO_OPERAND_CODE:
      switch (x) {
        case SELF_CODE:
          interp->do_SELF_CODE();
          break;
        case POP_CODE:
          interp->do_POP_CODE();
          break;
        case NONLOCAL_RETURN_CODE:
          interp->start_NLR(interp->stack[interp->sp - 1]);
          if (NLRSupport::have_NLR_through_C()) {
            // Block NLR: flat loop will unwind immediately
          } else {
            // Outer method ^expr: normal return
            interp->pc = interp->mi.length_codes;
          }
          break;
        case UNDIRECTED_RESEND_CODE:
          interp->is.is_undirected_resend = true;
          break;
        default:
          fatal1("illegal no-operand bytecode %ld", x);
          break;
      }
      break;

    default:
      fatal2("illegal bytecode op=%ld x=%ld", op, x);
      break;
  }
}

// ---------------------------------------------------------------------------
// Main flat dispatch loop
// ---------------------------------------------------------------------------

WasmRunStatus WasmInterp::step_slice(double deadline_ms,
                                     WasmEvalBoundaryFrame* stop_boundary,
                                     Process* restrict_proc) {
  uint32 ticks = 0;

  for (;;) {
    if (exited) return WASM_RUN_EXITED;
    if (restrict_proc != NULL && currentProcess != restrict_proc) {
      return WASM_RUN_BOUNDARY_DONE;
    }

    // Cooperative heartbeat every 1024 steps
    if ((++ticks & 1023u) == 0u) {
      double now = emscripten_get_now();
      wasm_timers_poll(now);
      if (restrict_proc != NULL && now >= deadline_ms) {
        return WASM_RUN_BUSY;
      }
      if (stop_boundary == NULL && c_nesting_depth == 0 &&
          !NLRSupport::have_NLR_through_C() && !processSemaphore &&
          now >= deadline_ms) {
        return WASM_RUN_BUSY;
      }
    }

    Process* p = currentProcess;
    WasmFrame* top = top_frame(p);
    if (!top) {
      return WASM_RUN_IDLE;
    }

    switch (top->kind) {
      case WASM_FRAME_EVAL_BOUNDARY: {
        WasmEvalBoundaryFrame* ef = static_cast<WasmEvalBoundaryFrame*>(top);
        if (ef->is_mirror_eval) {
          p->cleanup_after_calling_self();
          if (NLRSupport::have_NLR_through_C()) {
            // Propagate NLR / abort straight into the calling Self frame
            pop_frame(p, ef);
            continue;
          }
          if (ef->completed) {
            oop res = ef->result;
            pop_frame(p, ef);
            if (res && res->is_mark()) {
              if (res == badOop) {
                p->abort();
              } else {
                if (res == ErrorCodes::vmString_prim_error(STACKOVERFLOWERROR)) {
                  p->stack()->mark();
                }
                deliver_result_to_sender(p, res);
              }
            } else {
              deliver_result_to_sender(p, res);
            }
            continue;
          }
          fatal("MirrorEvaluate EvalBoundaryFrame on top but not completed");
          return WASM_RUN_IDLE;
        }
        if (NLRSupport::have_NLR_through_C()) {
          // NLR/abort reached C++ boundary: capture result and stop boundary
          ef->result = NLRSupport::NLR_result_from_C();
          ef->completed = true;
        }
        if (ef->completed) {
          if (ef == stop_boundary) {
            return WASM_RUN_BOUNDARY_DONE;
          }
          // Top-level async boundary finished
          return WASM_RUN_BOUNDARY_DONE;
        }
        fatal("EvalBoundaryFrame on top but not completed");
        return WASM_RUN_IDLE;
      }

      case WASM_FRAME_PROCESS_START: {
        WasmProcessStartFrame* pf = static_cast<WasmProcessStartFrame*>(top);
        if (NLRSupport::have_NLR_through_C()) {
          oop res = NLRSupport::NLR_result_from_C();
          finish_process_start(p, pf, res);
          continue;
        }
        if (!pf->started) {
          pf->started = true;
          p->nesting = 1;
          push_self_frame(p, Memory->lobbyObj, VMString[DO_IT], NULL,
                          pf->saved_method, Memory->lobbyObj, NULL, 0);
        } else {
          // Should have been handled in deliver_result_to_sender
          finish_process_start(p, pf, Memory->nilObj);
        }
        continue;
      }

      case WASM_FRAME_TWAINS: {
        WasmTwainsFrame* tf = static_cast<WasmTwainsFrame*>(top);
        if (NLRSupport::have_NLR_through_C()) {
          twainsProcess = NULL;
          pop_frame(p, tf);
          continue;
        }
        if (tf->awaiting_signal) {
          wasm_timers_poll(emscripten_get_now());
          if (PendingSelfSignals::are_any_pending() && !SignalInterface::are_self_signals_blocked()) {
            preemptCause = cSignal;
          }
          if (preemptCause == cNoCause) {
            processes->idle = true;
            if (stop_boundary == NULL && c_nesting_depth == 0) {
              return WASM_RUN_SLEEPING;
            }
            // Cannot sleep inside nested C evaluation
            preemptCause = cSignal;
          }
          processes->idle = false;
          twainsProcess = NULL;
          oop res = tf->receiver_proc_obj->get_result(tf->result_arg);
          preemptCause = cNoCause;
          pop_frame(p, tf);
          deliver_result_to_sender(p, res);
          continue;
        }
        if (!tf->transferred) {
          tf->transferred = true;
          Process* target = tf->target_proc;
          bool init = (target->state == initialized);
          switch_to_process(target, init);
          continue;
        }
        // Returned from target_proc back to twainsProcess
        Process* target = tf->target_proc;
        if (tf->stepping) {
          target->resetSingleStepping();
        }
        if (target->isStopping()) {
          target->resetStopping();
          if (!isFatalCause(preemptCause)) preemptCause = cFinishedActivation;
        }
        target->setStopPoint(NULL);
        twainsProcess = NULL;
        oop res = tf->receiver_proc_obj->get_result(tf->result_arg);
        preemptCause = cNoCause;
        pop_frame(p, tf);
        deliver_result_to_sender(p, res);
        continue;
      }

      case WASM_FRAME_YIELD: {
        WasmYieldFrame* yf = static_cast<WasmYieldFrame*>(top);
        if (NLRSupport::have_NLR_through_C()) {
          pop_frame(p, yf);
          continue;
        }
        oop rcvr = yf->saved_rcvr;
        pop_frame(p, yf);
        deliver_result_to_sender(p, rcvr);
        continue;
      }

      case WASM_FRAME_PREEMPT: {
        WasmPreemptFrame* pf = static_cast<WasmPreemptFrame*>(top);
        uint32 pflags = pf->flags;
        pop_frame(p, pf);
        // If resuming from a prologue preemption (and not unwinding via NLR),
        // advance past PrologueBCI so we don't re-preempt at the exact same prologue.
        if (pflags == 1u && !NLRSupport::have_NLR_through_C()) {
          WasmFrame* below = top_frame(p);
          if (below && below->kind == WASM_FRAME_SELF) {
            interpreter* bi = wasm_self_frame_interp(static_cast<WasmSelfFrame*>(below));
            if (bi->pc == PrologueBCI) {
              bi->pc = bi->mi.firstBCI();
            }
          }
        }
        continue;
      }

      case WASM_FRAME_UNWIND_PROTECT: {
        WasmUnwindProtectFrame* uf = static_cast<WasmUnwindProtectFrame*>(top);
        if (NLRSupport::have_NLR_through_C()) {
          oop nlr_res = NLRSupport::NLR_result_from_C();
          if (uf->stage == 0) {
            // doBlock exited via NLR/abort: run protectBlock value: arg
            uf->orig_nlr_home    = NLRSupport::NLR_home_from_C();
            uf->orig_nlr_home_id = NLRSupport::NLR_home_ID_from_C();
            uf->orig_aborting    = nlr_res->is_mark();
            uf->saved_nlr_res    = nlr_res;
            uf->nlr_arg          = uf->orig_aborting ? Memory->nilObj : nlr_res;
            uf->stage            = 1;
            NLRSupport::reset_have_NLR_through_C();

            ResourceMark rm;
            simpleLookup L2(NormalLookupType, uf->protect_block, VMString[VALUE_], NULL, MH_NOT_A_RESEND);
            L2.perform_full_lookup_n(1);
            if (!NLRSupport::have_NLR_through_C()) {
              push_or_eval_lookup(p, L2, &uf->nlr_arg, 1);
            }
            continue;
          } else {
            // protectBlock itself exited via NLR/abort
            if (NLRSupport::NLR_home_from_C() == 0) {
              // protectBlock aborted: keep that abort target
            } else {
              // Restore original NLR target (per oop.cpp:440)
              NLRSupport::set_NLR_home_from_C(uf->orig_nlr_home);
              NLRSupport::set_NLR_home_ID_from_C(uf->orig_nlr_home_id);
            }
            NLRSupport::set_NLR_result_from_C(uf->orig_aborting ? uf->saved_nlr_res : nlr_res);
            pop_frame(p, uf);
            continue;
          }
        }
        // Shouldn't reach here without NLR (normal returns go through deliver_result_to_sender)
        pop_frame(p, uf);
        continue;
      }

      case WASM_FRAME_SELF: {
        WasmSelfFrame* sf = static_cast<WasmSelfFrame*>(top);
        if (NLRSupport::have_NLR_through_C()) {
          handle_self_frame_nlr(p, sf);
          continue;
        }
        interpreter* interp = wasm_self_frame_interp(sf);
        if (interp->pc == PrologueBCI) {
          if (check_prologue_preemption(p, sf)) {
            continue;
          }
          interp = wasm_self_frame_interp(sf);
          interp->pc = interp->mi.firstBCI();
        } else if ((p->isSingleStepping() || p->isStopping()) && fastPreemptionCheck()) {
          // Catch return-patch traps immediately upon returning into this frame
          if (check_prologue_preemption(p, sf)) {
            continue;
          }
          interp = wasm_self_frame_interp(sf);
        }
        // Tight inner bytecode batch loop for the active SelfFrame
        for (uint32 batch = 0; batch < 128u; ++batch) {
          if (interp->pc >= interp->mi.length_codes) {
            if (interp->pc == interp->restart_pc() + 1) {
              // _Restart: re-execute method from prologue (polls preemption & timers)
              interp->sp = 0;
              interp->pc = PrologueBCI;
              break;
            }
            oop res = interp->top();
            zap_self_frame_blocks(sf);
            pop_frame(p, sf);
            deliver_result_to_sender(p, res);
            break;
          }
          int32 prev_pc = interp->pc;
          step_self_frame_bytecode(p, sf);
          if (exited || currentProcess != p || top_frame(p) != sf ||
              NLRSupport::have_NLR_through_C()) {
            break;
          }
          interp = wasm_self_frame_interp(sf);
          // Poll preemption/timers on backward branches (e.g., __BranchTo: loops)
          if (interp->pc <= prev_pc) {
            if (p->preemptionPending() && check_prologue_preemption(p, sf)) {
              break;
            }
            break;
          }
        }
        continue;
      }

      case WASM_FRAME_VM_TOP:
      default:
        fatal1("invalid top WasmFrame kind %u", (unsigned)top->kind);
        return WASM_RUN_IDLE;
    }
  }
}

// ---------------------------------------------------------------------------
// Synchronous C++ -> Self evaluation (interpret() / Parser / _Eval)
// ---------------------------------------------------------------------------

oop WasmInterp::eval_sync(oop rcv, oop sel, oop del, oop meth, oop mh,
                          oop* args, int32 nargs) {
  Process* p = currentProcess;
  size_t bsize = wasm_align8(sizeof(WasmEvalBoundaryFrame) + (size_t)nargs * sizeof(oop));
  WasmEvalBoundaryFrame* ef = static_cast<WasmEvalBoundaryFrame*>(
    alloc_frame(p, bsize, WASM_FRAME_EVAL_BOUNDARY));
  if (!ef) {
    handle_stack_overflow(p);
    return badOop;
  }
  ef->result        = NULL;
  ef->saved_nesting = p->nesting;
  ef->nargs         = nargs;
  ef->completed      = false;
  ef->is_doit        = false;
  ef->is_mirror_eval = false;
  oop* dst_args = ef->incoming_args();
  for (int32 i = 0; i < nargs; ++i) dst_args[i] = args[i];

  ++c_nesting_depth;
  WasmSelfFrame* sf = push_self_frame(p, rcv, sel, del, meth, mh, dst_args, nargs);
  if (sf) {
    step_slice(1e30, ef);
  }
  --c_nesting_depth;

  oop res = ef->result;
  if (top_frame(p) == ef) {
    pop_frame(p, ef);
  }
  return res;
}

WasmEvalBoundaryFrame* WasmInterp::push_top_level_doit(oop rcv, oop meth,
                                                       oop* args, int32 nargs) {
  Process* p = currentProcess;
  p->prepare_to_call_self();
  size_t bsize = wasm_align8(sizeof(WasmEvalBoundaryFrame) + (size_t)nargs * sizeof(oop));
  WasmEvalBoundaryFrame* ef = static_cast<WasmEvalBoundaryFrame*>(
    alloc_frame(p, bsize, WASM_FRAME_EVAL_BOUNDARY));
  if (!ef) return NULL;
  ef->result        = NULL;
  ef->saved_nesting = p->nesting;
  ef->nargs         = nargs;
  ef->completed      = false;
  ef->is_doit        = true;
  ef->is_mirror_eval = false;
  oop* dst_args = ef->incoming_args();
  for (int32 i = 0; i < nargs; ++i) dst_args[i] = args[i];

  push_self_frame(p, rcv, VMString[DO_IT], NULL, meth, rcv, dst_args, nargs);
  return ef;
}

// ---------------------------------------------------------------------------
// Process kill / killFrames / gotoByteCode / startVMProcess
// ---------------------------------------------------------------------------

static bool process_has_unwind_protect(Process* proc) {
  for (WasmFrame* f = WasmInterp::top_frame(proc); f != NULL; f = f->sender) {
    if (f->kind == WASM_FRAME_UNWIND_PROTECT) return true;
  }
  return false;
}

void WasmInterp::kill_process(Process* proc, bool is_abort) {
  oop kill_res = is_abort ? (oop)badOop : (oop)smiOop_zero;
  if (proc->state == initialized) {
    proc->state = aborting;
    if (proc->processObj()) proc->processObj()->kill();
    return;
  }

  proc->resetSingleStepping();
  proc->resetStopping();
  proc->killVFrameOops(NULL);
  proc->stack()->remove_patches();

  if (proc == currentProcess) {
    NLRSupport::save_NLR_results(kill_res);
    return;
  }

  // Killing another suspended process
  if (process_has_unwind_protect(proc)) {
    Process* caller = currentProcess;
    Process* saved_prev = prevProcess;
    bool saved_signals_blocked = SignalInterface::are_self_signals_blocked();
    char* saved_sp_limit = currentSPLimit();

    proc->state = ready;
    proc->wasm_set_aborter(caller);
    currentProcess = proc;
    NLRSupport::save_NLR_results(kill_res);
    ++c_nesting_depth;

    // Unwind synchronously with a 2s safety budget so a misbehaving protect block
    // cannot permanently freeze the browser tab.
    double unwind_deadline = emscripten_get_now() + 2000.0;
    WasmRunStatus st = WASM_RUN_BOUNDARY_DONE;
    while (currentProcess == proc && !exited && top_frame(proc) != NULL) {
      st = step_slice(unwind_deadline, NULL, proc);
      if (st == WASM_RUN_BUSY || st == WASM_RUN_EXITED || st == WASM_RUN_IDLE) {
        break;
      }
      if (st == WASM_RUN_BOUNDARY_DONE && currentProcess == proc) {
        // Guard against unexpected non-mirror EvalBoundaryFrame stalling the loop
        break;
      }
    }

    --c_nesting_depth;
    proc->wasm_set_aborter(NULL);
    currentProcess = caller;
    prevProcess = saved_prev;
    setSPLimit(saved_sp_limit);
    if (saved_signals_blocked) {
      SignalInterface::block_self_signals();
    } else {
      SignalInterface::unblock_self_signals();
    }
    NLRSupport::reset_have_NLR_through_C();

    // If unwind timed out or aborted early, force-pop remaining frames
    if (top_frame(proc) != NULL || proc->state != aborting) {
      if (st == WASM_RUN_BUSY) {
        warning("WasmInterp::kill_process unwind timed out; forcing frame teardown");
      }
      while (WasmFrame* f = top_frame(proc)) {
        if (f->kind == WASM_FRAME_SELF) {
          zap_self_frame_blocks(static_cast<WasmSelfFrame*>(f));
        }
        pop_frame(proc, f);
      }
      proc->nesting = 0;
      proc->preservedList.clear();
      proc->state = aborting;
      if (proc->processObj()) proc->processObj()->kill();
    }
  } else {
    // Fast path: no _OnNonLocalReturn: blocks on proc's stack
    while (WasmFrame* f = top_frame(proc)) {
      if (f->kind == WASM_FRAME_SELF) {
        zap_self_frame_blocks(static_cast<WasmSelfFrame*>(f));
      }
      pop_frame(proc, f);
    }
    proc->nesting = 0;
    proc->preservedList.clear();
    proc->state = aborting;
    if (proc->processObj()) proc->processObj()->kill();
  }
}

void WasmInterp::kill_frames_up_to(Process* proc, abstract_vframe* vf) {
  assert(proc != currentProcess, "killFrames on currentProcess");
  proc->resetSingleStepping();
  proc->resetStopping();
  proc->killVFrameOops(vf);

  WasmFrame* target = vf->fr->as_wasm_frame();
  while (WasmFrame* f = top_frame(proc)) {
    if (f == target) break;
    if (f->kind == WASM_FRAME_SELF) {
      zap_self_frame_blocks(static_cast<WasmSelfFrame*>(f));
    }
    pop_frame(proc, f);
  }
}

void WasmInterp::goto_bytecode(Process* proc, abstract_vframe* vf, smi newBCI,
                               objVectorOop exprStack, void* FH) {
  Unused(proc);
  methodMap* mm = (methodMap*)vf->method()->map();
  fint maxBCI = mm->length_codes() - 1;
  if (newBCI < 0 || newBCI > maxBCI) {
    failure(FH, "invalid byte code index");
    return;
  }
  interpreter* interp = vf->fr->get_interpreter();
  if (!interp) {
    failure(FH, "not an interpreted frame");
    return;
  }
  fint len = exprStack->length();
  if (len > interp->length_stack()) {
    failure(FH, "expression stack too large");
    return;
  }
  for (fint i = 0; i < len; ++i) {
    interp->stack[i] = exprStack->obj_at(i);
  }
  interp->sp = len;
  interp->pc = newBCI;
  interp->is.reset_index();
  interp->is.reset_lexical_level();
  interp->is.reset_send_modifiers();
}

void WasmInterp::start_vm_process() {
  (void)vmProcess->allocate();
  vmProcess->state = ready;
  init_process_stack(vmProcess);
  currentProcess = vmProcess;
  prevProcess = vmProcess;
  vmProcess->clearPreemption();
}

// ---------------------------------------------------------------------------
// Global C entry point called by slotRef::interpret() / runDoItMethod()
// ---------------------------------------------------------------------------

extern "C" oop interpret(oop rcv, oop sel, oop del, oop meth, oop mh,
                         oop* args, int32 nargs) {
  return WasmInterp::eval_sync(rcv, sel, del, meth, mh, args, nargs);
}
