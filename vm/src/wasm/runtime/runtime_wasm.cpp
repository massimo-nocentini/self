/* Copyright 1992-2012 AUTHORS.
   See the LICENSE file for license information. */

# include "_runtime_wasm.cpp.incl"

char* byte_map_base = NULL;
char* SPLimit = NULL;

char* ReturnTrap_returnPC = NULL;
char* ReturnTrapNLR_returnPC = NULL;
char* Recompile_stub_returnPC = NULL;
char* DIRecompile_stub_returnPC = NULL;
char* MakeOld_stub_returnPC = NULL;
char* SendMessage_stub_returnPC = NULL;
char* SendDIMessage_stub_returnPC = NULL;

void  setSPLimit(char* m) { SPLimit = m; }
char* currentSPLimit()    { return SPLimit; }

bool check_saved_byte_map_base() { return true; }

char* adjust_initial_SP(char* initial_SP) {
  return (char*)((uintptr_t)initial_SP & ~uintptr_t(7));
}

oop failure_oop_for_restarting_uncommon_prim() { return badOop; }
void fillRegisterValue(Location, oop) {}

void set_flags_for_platform() {
  Interpret = true;
  SaveOutgoingArgumentsOfPatchedFrames = false;
  UseLocalAccessBytecodes = true;
}

extern "C" {

oop breakpoint_prim(oop rcvr) { return rcvr; }

// On WASM_ARCH, currentFrame() returns the active process's VMTop anchor
// (stored in currentProcess->suspendedSP).
frame* currentFrame() {
  if (currentProcess && currentProcess->lastSP()) {
    return reinterpret_cast<frame*>(currentProcess->lastSP());
  }
  return NULL;
}

char* currentReturnAddr() { return NULL; }

// Stack switching helpers: on WASM_ARCH we stay on the C stack (no separate
// machine VM stack), so SwitchStack* simply calls the function directly.
char* SwitchStack0(char* fn_start, char*) {
  typedef char* (*fn0_t)();
  return reinterpret_cast<fn0_t>(fn_start)();
}

char* SwitchStack1(char* fn_start, char*, void* a1) {
  typedef char* (*fn1_t)(void*);
  return reinterpret_cast<fn1_t>(fn_start)(a1);
}

char* SwitchStack2(char* fn_start, char*, void* a1, void* a2) {
  typedef char* (*fn2_t)(void*, void*);
  return reinterpret_cast<fn2_t>(fn_start)(a1, a2);
}

char* SwitchStack3(char* fn_start, char*, void* a1, void* a2, void* a3) {
  typedef char* (*fn3_t)(void*, void*, void*);
  return reinterpret_cast<fn3_t>(fn_start)(a1, a2, a3);
}

char* SwitchStack4(char* fn_start, char*, void* a1, void* a2, void* a3, void* a4) {
  typedef char* (*fn4_t)(void*, void*, void*, void*);
  return reinterpret_cast<fn4_t>(fn_start)(a1, a2, a3, a4);
}

void SetSPAndCall(char**, char**, bool, bool8*, bool8) {
  fatal("SetSPAndCall must not be called on WASM_ARCH");
}

oop EnterSelf(oop, char*, oop) {
  fatal("EnterSelf (JIT) must not be called on WASM_ARCH");
  return badOop;
}

oop volatile ContinueNLRFromC(char*, bool, bool) {
  fatal("ContinueNLRFromC must not be called on WASM_ARCH");
  return badOop;
}

void volatile ContinueNLRAfterReturnTrap(char*, char*, oop, frame*, int32) {
  fatal("ContinueNLRAfterReturnTrap must not be called on WASM_ARCH");
}

void volatile ContinueAfterReturnTrap(oop, char*, char*) {
  fatal("ContinueAfterReturnTrap must not be called on WASM_ARCH");
}

void volatile DiscardStack() {
  fatal("DiscardStack must not be called on WASM_ARCH");
}

// Stubs referenced by isPatchedReturnAddress() and runtime.hh
void ReturnTrap() {}
void ReturnTrap2() {}
void PrimCallReturnTrap() {}
void ProfilerTrap() {}
void firstSelfFrame_returnPC(...) {}
void firstSelfFrameSendDescEnd(...) {}

oop SendMessage_stub(...)   { fatal("JIT stub on WASM_ARCH"); return badOop; }
oop SendDIMessage_stub(...) { fatal("JIT stub on WASM_ARCH"); return badOop; }
oop ReturnResult_stub(...)  { fatal("JIT stub on WASM_ARCH"); return badOop; }
oop ReturnResult_stub_result = NULL;
oop UncommonBranch(...)     { fatal("JIT stub on WASM_ARCH"); return badOop; }
oop Recompile_stub(...)     { fatal("JIT stub on WASM_ARCH"); return badOop; }
oop DIRecompile_stub(...)   { fatal("JIT stub on WASM_ARCH"); return badOop; }
oop MakeOld_stub(...)       { fatal("JIT stub on WASM_ARCH"); return badOop; }

oop CallPrimitiveFromInterpreter(...) {
  fatal("CallPrimitiveFromInterpreter variadic stub should not be called directly on WASM_ARCH");
  return badOop;
}

} // extern "C"
