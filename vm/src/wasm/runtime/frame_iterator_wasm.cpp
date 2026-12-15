/* Copyright 1992-2012 AUTHORS.
   See the LICENSE file for license information. */

# include "_frame_iterator_wasm.cpp.incl"

static inline void visit_if_nonnull(OopClosure* oc, oop* p) {
  if (*p != NULL && !(*p)->is_mark()) oc->do_oop(p);
}

void FrameIterator::do_vm_frame() {
  do_wasm_continuation_frame();
}

void FrameIterator::do_wasm_continuation_frame() {
  WasmFrame* wf = f->as_wasm_frame();
  if (!wf || !wf->is_valid()) return;

  switch (wf->kind) {
    case WASM_FRAME_VM_TOP:
    case WASM_FRAME_PREEMPT:
      break;

    case WASM_FRAME_PROCESS_START: {
      WasmProcessStartFrame* pf = static_cast<WasmProcessStartFrame*>(wf);
      visit_if_nonnull(oop_closure, &pf->saved_method);
      break;
    }

    case WASM_FRAME_TWAINS: {
      WasmTwainsFrame* tf = static_cast<WasmTwainsFrame*>(wf);
      visit_if_nonnull(oop_closure, (oop*)&tf->receiver_proc_obj);
      visit_if_nonnull(oop_closure, (oop*)&tf->result_arg);
      visit_if_nonnull(oop_closure, &tf->stop_oop);
      break;
    }

    case WASM_FRAME_YIELD: {
      WasmYieldFrame* yf = static_cast<WasmYieldFrame*>(wf);
      visit_if_nonnull(oop_closure, &yf->saved_rcvr);
      break;
    }

    case WASM_FRAME_UNWIND_PROTECT: {
      WasmUnwindProtectFrame* uf = static_cast<WasmUnwindProtectFrame*>(wf);
      visit_if_nonnull(oop_closure, &uf->do_block);
      visit_if_nonnull(oop_closure, &uf->protect_block);
      visit_if_nonnull(oop_closure, &uf->saved_nlr_res);
      visit_if_nonnull(oop_closure, &uf->nlr_arg);
      break;
    }

    case WASM_FRAME_EVAL_BOUNDARY: {
      WasmEvalBoundaryFrame* ef = static_cast<WasmEvalBoundaryFrame*>(wf);
      visit_if_nonnull(oop_closure, &ef->result);
      oop* args = ef->incoming_args();
      for (int32 i = 0; i < ef->nargs; ++i) {
        visit_if_nonnull(oop_closure, &args[i]);
      }
      break;
    }

    case WASM_FRAME_SELF:
      // Handled by FrameIterator::do_interpreted()
      break;
  }
}
