/* Copyright 1992-2012 AUTHORS.
   See the LICENSE file for license information. */

# include "_itimer_unix.cpp.incl"
# include <emscripten.h>

// Cooperative virtual interval timers for WebAssembly.
// Driven by wasm_timers_poll(now_ms) from the flat interpreter heartbeat
// and emscriptenMain's vm_resume() / vm_wakeup_ms().

class TimerEntry: public AbstractTimerEntry {
 private:
  int32 divisor;
  int32 count;

 public:
  void initialize(doFn sp, doFn ap, int32 factor) {
    AbstractTimerEntry::initialize(sp, ap);
    factor   *= IntervalTimer::oversample_rate;
    divisor   = factor > 0 ? factor : 1;
    count     = 0;
  }

  void do_procs_if_needed() {
    if (is_ready_to_do_sync_fn || is_doing_sync_fn)
      return;
    if (++count >= divisor) {
      count = 0;
      if (async_fn != (doFn)-1 && async_fn != NULL) async_fn();
      if ( sync_fn != (doFn)-1 &&  sync_fn != NULL) is_ready_to_do_sync_fn = true;
    }
  }
};

static double wasm_last_real_tick_ms = 0.0;
static double wasm_last_cpu_tick_ms  = 0.0;
static bool   wasm_real_enabled      = false;
static bool   wasm_cpu_enabled       = false;

void IntervalTimer::init() {
  assert(Real_timer() == NULL, "must only init itimers once");
  _Real_timer = new IntervalTimer(SIGALRM,   ITIMER_REAL);
  _CPU_timer  = new IntervalTimer(SIGVTALRM, ITIMER_VIRTUAL);
  Real_timer()->enroll_sync(check_events_freq, OS::check_events);
}

int32 IntervalTimer::ticks_per_second() { return 100; }

IntervalTimer::IntervalTimer(int s, int t) {
  common_initialization();
  _t    = new TimerEntry[number_of_entries];
  sig   = s;
  timer = t;
}

IntervalTimer::~IntervalTimer() {}

void IntervalTimer::enable() {
  if (dont_use_any_timer) return;
  if (dont_use_real_timer && sig == SIGALRM) return;
  if (!check_and_pre_enable()) return;
  double now = emscripten_get_now();
  if (sig == SIGALRM) {
    wasm_real_enabled = true;
    wasm_last_real_tick_ms = now;
  } else {
    wasm_cpu_enabled = true;
    wasm_last_cpu_tick_ms = now;
  }
}

void IntervalTimer::disable(bool) {
  pre_disable();
  if (sig == SIGALRM) wasm_real_enabled = false;
  else                wasm_cpu_enabled  = false;
  post_disable();
}

void IntervalTimer::enroll_async(float freq, doFn fn) {
  TimerEntry* e = alloc_entry();
  int32 factor = freq > 0.0f ? (int32)(ticks_per_second() / freq) : 1;
  if (factor < 1) factor = 1;
  e->initialize((doFn)-1, fn, factor);
}

void IntervalTimer::enroll_sync(float freq, doFn fn) {
  TimerEntry* e = alloc_entry();
  int32 factor = freq > 0.0f ? (int32)(ticks_per_second() / freq) : 1;
  if (factor < 1) factor = 1;
  e->initialize(fn, (doFn)-1, factor);
}

void IntervalTimer::enroll_async_if_safe(float freq, doFn fn) {
  enroll_async(freq, fn);
}

void IntervalTimer::withdraw_entry(TimerEntry*) {}
void IntervalTimer::move_entry(TimerEntry* from, TimerEntry* to) { *to = *from; }

void IntervalTimer::do_async_tasks() {
  for (fint i = 0; i < registered; ++i) {
    entry_at(i)->do_procs_if_needed();
  }
}

TimerEntry* IntervalTimer::entry_at(int i) { return &entries()[i]; }

// Called cooperatively from the flat interpreter heartbeat and vm_resume().
void wasm_timers_poll(double now_ms) {
  if (IntervalTimer::dont_use_any_timer) return;
  const double period_ms = 1000.0 / (double)(100 * IntervalTimer::oversample_rate);

  if (wasm_real_enabled && IntervalTimer::Real_timer()) {
    if (now_ms - wasm_last_real_tick_ms >= period_ms) {
      int ticks = (int)((now_ms - wasm_last_real_tick_ms) / period_ms);
      if (ticks > 10) ticks = 10; // cap catch-up burst after sleep
      wasm_last_real_tick_ms = now_ms;
      for (int i = 0; i < ticks; ++i) {
        IntervalTimer::Real_timer()->do_async_tasks();
      }
      if (!processSemaphore) {
        SignalInterface::handle_signal(SIGALRM, NULL, 0);
      }
    }
  }

  if (wasm_cpu_enabled && IntervalTimer::CPU_timer()) {
    if (now_ms - wasm_last_cpu_tick_ms >= period_ms) {
      int ticks = (int)((now_ms - wasm_last_cpu_tick_ms) / period_ms);
      if (ticks > 10) ticks = 10;
      wasm_last_cpu_tick_ms = now_ms;
      for (int i = 0; i < ticks; ++i) {
        IntervalTimer::CPU_timer()->do_async_tasks();
      }
      if (!processSemaphore) {
        SignalInterface::handle_signal(SIGVTALRM, NULL, 0);
      }
    }
  }

  IntervalTimer::do_all_sync_tasks();
}

double wasm_timers_next_wakeup_ms(double now_ms) {
  if (IntervalTimer::dont_use_any_timer) return -1.0;
  const double period_ms = 1000.0 / (double)(100 * IntervalTimer::oversample_rate);
  double next = -1.0;
  if (wasm_real_enabled) {
    double rem = (wasm_last_real_tick_ms + period_ms) - now_ms;
    if (rem < 0.0) rem = 0.0;
    next = rem;
  }
  if (wasm_cpu_enabled) {
    double rem = (wasm_last_cpu_tick_ms + period_ms) - now_ms;
    if (rem < 0.0) rem = 0.0;
    if (next < 0.0 || rem < next) next = rem;
  }
  return next;
}
