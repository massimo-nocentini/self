/* Copyright 1992-2012 AUTHORS.
   See the LICENSE file for license information. */

# include "_interruptedCtx_wasm.cpp.incl"

static char* dummy_wasm_pc = NULL;
static int   dummy_wasm_sp = 0;

char* InterruptedContext::next_pc() { return NULL; }
void InterruptedContext::set_next_pc(void*) {}

void InterruptedContext::set_continuation_address(char*, bool, bool setSema) {
  if (setSema) processSemaphore = true;
}

bool InterruptedContext::in_system_trap() { return false; }
int  InterruptedContext::system_trap() { return 0; }

void InterruptedContext::setupPreemptionFromSignal() {
  if (currentProcess) currentProcess->setupPreemption();
}

char** InterruptedContext::pc_addr() { return &dummy_wasm_pc; }
int*   InterruptedContext::sp_addr() { return &dummy_wasm_sp; }

void InterruptedContext::print_registers() {
  lprintf("(WebAssembly VM — no hardware register context)\n");
}
