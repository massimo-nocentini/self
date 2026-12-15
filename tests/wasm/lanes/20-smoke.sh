#!/bin/sh
# Lane 20: Full scheduler smoke test (blocks, NLR, unwind-protect, concurrency, timers, caches).
set -eu

SNAP="$WASM_DIR/Self-core.snap"
[ -f "$SNAP" ] || { echo "Missing $SNAP" >&2; exit 1; }

OUT="$(timeout 30 "$WASM_DIR/node/Self" -s "$SNAP" 2>&1 <<'EOF'
[ | ok. s. r. p1. p2. proto. a. b. cproto. ca. cb. nlRes. upLog |
  ok: true.
  "1. Blocks & NLR (NLR returns from enclosing method)"
  nlRes: (| m = ( [ ^ 77 ] value. 0 ) |) m.
  ok: ok && [nlRes = 77].

  "2. _OnNonLocalReturn:"
  upLog: 0.
  nlRes: (| m: logBlk = ( [ ^ 88 ] _OnNonLocalReturn: [ | :v | logBlk value: v. v + 1 ] ) |) m: [ | :v | upLog: v ].
  ok: ok && [upLog = 88] && [nlRes = 89].

  "3. Concurrent process + semaphore"
  s: semaphore copyCount: 0 Capacity: 1.
  r: 0.
  (process copySend: (message copy receiver: [ r: 42. s signal ] Selector: 'value')) resume.
  s wait.
  ok: ok && [r = 42].

  "4. Cooperative timer delay"
  times delay: 80.

  "5. Assignable parent + clone + resend + scavenge + reprogram + GC"
  p1: (| x = 10 |).
  p2: (| x = 20 |).
  proto: (| p* <- nil. val <- 0. f = ( resend.x + val ) |).
  a: proto _Clone. a p: p1. a val: 1.
  b: proto _Clone. b p: p2. b val: 2.
  ok: ok && [a x = 10] && [b x = 20] && [a f = 11] && [b f = 22].
  a p: p2.
  ok: ok && [a x = 20] && [a f = 21].
  cproto: (| cp* = (| tag = 5 |). mv <- 0. gt = ( resend.tag + mv ) |).
  ca: cproto _Clone. ca mv: 10.
  cb: cproto _Clone. cb mv: 20.
  ok: ok && [ca gt = 15] && [cb gt = 25].
  _Scavenge.
  p2 _AddSlots: (| x = 99 |).
  ok: ok && [a x = 99] && [b f = 101].
  _GarbageCollect.
  ok: ok && [a f = 100] && [cb gt = 25].

  "6. Debugger single-stepping (p step must stop before running to death)"
  [ | dp. dt. d1. d2 |
    dt: (| parent* = lobby. a = ( b ). b = ( c ). c = ( 42 ) |).
    dp: process copySend: (message copy receiver: dt Selector: 'a').
    dp step.
    d1: dp stack size.
    ok: ok && [dp status = processStatus suspended] && [d1 >= 1].
    dp step.
    d2: dp stack size.
    ok: ok && [dp status = processStatus suspended] && [d2 >= d1].
    dp continue.
    times delay: 100.
    ok: ok && [dp status = processStatus dead] && [dp returnValue = 42].
  ] value.

  "7. Debugger killActivationsUpTo: & _GotoByteCode:ExpressionStack:"
  [ | gp. gt. st. idx |
    gt: (| parent* = lobby. counter <- 0. work = ( counter: counter + 1. counter < 2 ifTrue: [ times delay: 2000 ]. counter ) |).
    gp: process copySend: (message copy receiver: gt Selector: 'work').
    gp resume.
    times delay: 80.
    gp suspend.
    st: gp stack.
    idx: -1.
    st do: [ | :act. :i | (act selector = 'work') ifTrue: [ idx: i ] ].
    ok: ok && [idx >= 0].
    gp killActivationsUpTo: idx.
    gp _GotoByteCode: 0 ExpressionStack: vector copy.
    gp resume.
    times delay: 100.
    ok: ok && [gt counter = 2] && [gp returnValue = 2] && [gp status = processStatus dead].
  ] value.

  "8. Aborting a suspended process with _OnNonLocalReturn: (must run cleanup & keep scheduler alive)"
  [ | ap. box. rec |
    box: (| ran <- false |).
    rec: (| parent* = lobby. b <- nil. run = ( [ times delay: 5000 ] _OnNonLocalReturn: [ | :v | b ran: true. v ] ) |).
    rec b: box.
    ap: process copySend: (message copy receiver: rec Selector: 'run').
    ap resume.
    times delay: 80.
    ap abort.
    times delay: 80.
    ok: ok && [box ran] && [ap status = processStatus dead].
  ] value.

  ('SMOKE_RESULT=' , ok printString) printLine
] value.
_Verify.
_Quit.
EOF
)"

echo "$OUT" | grep -q 'SMOKE_RESULT=true' || { echo "$OUT" >&2; exit 1; }
echo "SMOKE_RESULT=true"
