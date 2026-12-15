/* Copyright 1992-2012 AUTHORS.
   See the LICENSE file for license information. */

# include "_frame_wasm.cpp.incl"

interpreter* wasm_self_frame_interp(WasmSelfFrame* sf) {
  return reinterpret_cast<interpreter*>(reinterpret_cast<char*>(sf) + sf->interp_offset);
}

frame* frame::sender() {
  WasmFrame* wf = as_wasm_frame();
  if (!wf || !wf->is_valid()) return NULL;
  return wf->sender ? wf->sender->as_frame() : NULL;
}

static char* dummy_wasm_return_addr = NULL;
static char* dummy_wasm_current_pc  = NULL;

char** frame::real_return_addr_addr() { return &dummy_wasm_return_addr; }
char** frame::currentPC_addr()        { return &dummy_wasm_current_pc; }

char* frame::return_addr() { return NULL; }

void frame::fix_current_return_address(char*) {}

void** frame::location_addr(Location, RegisterLocator*) {
  ShouldNotReachHere();
  return NULL;
}

oop* frame::location_addr_of_incoming_argument(Location, RegisterLocator*) {
  ShouldNotReachHere();
  return NULL;
}

void frame::copy_to(char*, char*, char*, bool) { ShouldNotReachHere(); }
void frame::fix_frame(char*, char*) {}

frame* frame::home_frame_of_block_scope(frame*) { return this; }
frame* frame::block_scope_of_home_frame()       { return this; }
frame* frame::home_frame_of_vfo_locals(frame*)  { return this; }
frame* frame::vfo_locals_of_home_frame()        { return this; }

int32 frame::frame_size_of_uncopied_frame() {
  WasmFrame* wf = as_wasm_frame();
  return wf && wf->is_valid() ? (int32)(wf->frame_bytes / oopSize) : 0;
}

char* frame::c_entry_point() { return NULL; }
char* frame::c_return_pc()   { return NULL; }

frame* frame::make_full_frame(char*)            { return this; }
frame* frame::make_full_frame_after_trap(char*) { return this; }
frame* frame::make_full_frame_on_user_stack()   { return this; }

sendDesc* frame::send_desc() { return NULL; }

Location frame::location_of_interpreter_of_block_scope(void*) {
  return IllegalLocation;
}

frame* frame::get_patched_self_frame(char* sp_of_patched_frame) {
  return reinterpret_cast<frame*>(sp_of_patched_frame);
}

void frame::print_compiled() {
  WasmFrame* wf = as_wasm_frame();
  if (wf && wf->is_valid()) {
    lprintf(" wasm_kind=%u bytes=%u\n", (unsigned)wf->kind, (unsigned)wf->frame_bytes);
  } else {
    lprintf(" (non-wasm frame)\n");
  }
}

void frame::printVerbose_on_this_platform() { print(); }
void frame::printRegs() {}
oop  frame::get_lookup_arg(fint) { ShouldNotReachHere(); return badOop; }

frame** frame::nmethod_frame_chain_addr(nmethod*) {
  ShouldNotReachHere();
  return NULL;
}

objVectorOop* frame::patched_frame_saved_outgoing_args_addr(nmethod*) {
  static objVectorOop dummy_args = NULL;
  return &dummy_args;
}

oop frame::perform_selector_of_SendMessage_stub_frame() {
  ShouldNotReachHere();
  return badOop;
}
