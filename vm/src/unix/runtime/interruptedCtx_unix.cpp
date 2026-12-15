/* Sun-$Revision: 30.9 $ */

/* Copyright 1992-2012 AUTHORS.
   See the LICENSE file for license information. */

# pragma implementation "interruptedCtx_unix.hh"
# include "_interruptedCtx_unix.cpp.incl"


self_sig_context_t InterruptedContext::dummy_scp;


void InterruptedContext::set_the_self_thread() { 
  the_self_thread = pthread_self(); }

bool InterruptedContext::is_in_self_thread() {
  return pthread_self() == the_self_thread;
}

void InterruptedContext::must_be_in_self_thread() {
  if (CheckAssertions && !is_in_self_thread())
    fatal("must_be_in_self_thread");
}



bool InterruptedContext::forwarded_to_self_thread(int sig) {
#if TARGET_OS_VERSION == NETBSD_VERSION || TARGET_OS_VERSION == EMSCRIPTEN_VERSION
  // This branch is really "if not linked with pthreads".
  // NetBSD libc provides a stub for pthread_self().
  Unused(sig);
  must_be_in_self_thread();
  return false;
#else
  if (is_in_self_thread()) return false;
  if (pthread_kill(the_self_thread, sig)) {
    perror("pthread_kill");
    fatal("forwarded_to_self_thread failed");
  }
  return true;
#endif
}


bool InterruptedContext::in_read_trap()  {
#if TARGET_OS_VERSION == EMSCRIPTEN_VERSION
  return false;
#else
  return in_system_trap() && system_trap() == SYS_read;
#endif
}
bool InterruptedContext::in_write_trap() {
#if TARGET_OS_VERSION == EMSCRIPTEN_VERSION
  return false;
#else
  return in_system_trap() && system_trap() == SYS_write;
#endif
}
