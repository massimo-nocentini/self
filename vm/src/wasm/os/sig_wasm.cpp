/* Copyright 1992-2012 AUTHORS.
   See the LICENSE file for license information. */

# include "_sig_unix.cpp.incl"

int SignalInterface::currentNonTimerSignal = 0;
int SignalInterface::currentTimerSignal = 0;

sigset_t SignalInterface::old_mask;
sigset_t SignalInterface::sig_mask;
char*    SignalInterface::signal_stack = NULL;
int32    SignalInterface::signal_stack_size = 0;

void OSToSelfSignalMapper::init_platform() {
  _map[ SIGINT    ] = sigint;
  _map[ SIGQUIT   ] = sigquit;
  _map[ SIGIO     ] = sigio;
  _map[ SIGUSR1   ] = siguser1;
  _map[ SIGUSR2   ] = siguser2;
  _map[ SIGPIPE   ] = sigpipe;
  _map[ SIGTERM   ] = sigterm;
  _map[ SIGURG    ] = sigurg;
  _map[ SIGCHLD   ] = sigchild;
  _map[ SIGHUP    ] = sighup;
  _map[ SIGWINCH  ] = sigwinch;
  _map[ SIGALRM   ] = sigrealtimer;
  _map[ SIGVTALRM ] = sigcputimer;
}

bool SignalInterface::is_on_signal_stack(char*)  { return false; }
bool SignalInterface::is_off_signal_stack(char*) { return true; }

void SignalInterface::init_sig_mask() {
  sigemptyset(&sig_mask);
  sigemptyset(&old_mask);
}

void SignalInterface::init_signal_stack() {}

void SignalInterface::install_signal(int, Signal_Handler_t) {}

void SignalInterface::initialize_platform(bool) {
  init_sig_mask();
}

bool SignalInterface::is_map_load_signal(int sig) {
  return sig == SIGSEGV || sig == SIGBUS;
}

bool SignalInterface::is_uplevel_trap(int) {
  return false;
}

void SignalInterface::wait_for_any() {
  // On Emscripten, idle waiting is handled cooperatively by TwainsFrame
  // returning VM_SLEEPING to the host event loop.
  IntervalTimer::do_all_sync_tasks();
}

// Cooperative signal injection from JS host (vm_signal(int ossig)) or virtual timers.
void wasm_deliver_signal(int ossig) {
  if (ossig == SIGINT || ossig == SIGQUIT) {
    // Allow interrupting non-scheduler (VM prompt / -f script) runs too.
  }
  SignalInterface::handle_signal(ossig, NULL, 0);
}
