/* Copyright 1992-2012 AUTHORS.
   See the LICENSE file for license information. */

# include "_signalBlocker_unix.cpp.incl"

// On WebAssembly signals are delivered cooperatively, so SignalBlocker
// only needs to track nesting depth (no sigprocmask syscall).

static int wasm_signal_block_depth = 0;

SignalBlocker::SignalBlocker(SignalBlockerType sbt) {
  Unused(sbt);
  ++wasm_signal_block_depth;
}

SignalBlocker::~SignalBlocker() {
  if (wasm_signal_block_depth > 0) --wasm_signal_block_depth;
}
