#!/bin/zsh
# Audit 2's own local chain: the quick build of `apostille` (program/target/quick) as an upgradeable program with a throwaway authority,
# plus the example consumer (bounty) of the same build and the resolver example (examples/target/deploy),
# on ports of its own: RPC 50899 (ws 50900), faucet 51900, gossip 50000, dynamic 50100-50300. A lock directory makes one runner at a
# time, and it waits while 3 validators already run on the machine. Only the validator whose PID this script wrote is ever stopped.
#   zsh audit2/test/chain.sh start | stop | run      (run = start, node audit2/test/chain.mjs, stop)
set -e
here=${0:A:h}
prog=$here/../../program
work=/Users/artem/Desktop/sol/scratchpad/apostille-audit2
LOCK=$work/validator.lock
base=50899; faucet=51900; gossip=50000
mkdir -p $work
pidfile=$work/validator.pid
busy() { { lsof -nP -iTCP:$base -iTCP:$((base+1)) -iTCP:$faucet -sTCP:LISTEN || lsof -nP -iUDP:$gossip; } >/dev/null 2>&1; }
take_lock() {
  until mkdir $LOCK 2>/dev/null; do echo "audit2 validator lock held by $(cat $LOCK/owner 2>/dev/null || echo '?'): waiting"; sleep 10; done
  echo audit2 > $LOCK/owner
  while (( $(pgrep -x solana-test-validator | wc -l) >= 3 )); do echo "3 validators run on this machine: waiting"; sleep 5; done
}
drop_lock() { rm -rf $LOCK; }
halt() {
  [[ -f $pidfile ]] || return 0
  local pid=$(cat $pidfile)
  if ps -o args= -p $pid 2>/dev/null | grep -q -- "--ledger $work/ledger "; then
    kill $pid 2>/dev/null || true
    for i in {1..40}; do kill -0 $pid 2>/dev/null || break; sleep 0.5; done
    kill -0 $pid 2>/dev/null && kill -9 $pid 2>/dev/null || true
  fi
  rm -f $pidfile
}
start() {
  take_lock
  halt
  if busy; then echo "ports $base/$faucet/$gossip in use by something else: not starting"; drop_lock; exit 1; fi
  [[ -f $work/authority.json ]] || solana-keygen new --no-bip39-passphrase -s -o $work/authority.json >/dev/null
  so=$prog/target/quick/apostille.so
  [[ -f $so ]] || { echo "no $so (zsh program/test/build.sh)"; drop_lock; exit 1; }
  nohup solana-test-validator --reset --quiet --ledger $work/ledger --limit-ledger-size 20000000 --rpc-port $base --faucet-port $faucet \
    --gossip-port $gossip --dynamic-port-range 50100-50300 \
    --upgradeable-program 3JxefZgJaz6XTuzcZ9qvBQbBnBDTVWsebvtgANr9cuym $so $work/authority.json \
    --bpf-program HEP4psQTmkaLoG4DRwcnFAGHET5y4Teeni21u2FoWxYz $prog/target/quick/consumer.so \
    --bpf-program 6QiJVHFmW7pUwc7Bqv4h8Fe9ZYTCGXcnHmxH1WgtLCfN $here/../../examples/target/deploy/resolver.so > $work/validator.log 2>&1 &
  echo $! > $pidfile
  for i in {1..240}; do
    if solana -u http://127.0.0.1:$base cluster-version >/dev/null 2>&1; then echo "audit2 validator up on http://127.0.0.1:$base (pid $(cat $pidfile))"; return 0; fi
    kill -0 $(cat $pidfile) 2>/dev/null || break
    sleep 1
  done
  echo "validator did not start"; tail -20 $work/validator.log; halt; drop_lock; exit 1
}
stop() { halt; drop_lock; echo "audit2 validator stopped"; }
case $1 in
  start) start ;;
  stop) stop ;;
  run) start; set +e; AP2_WORK=$work node $here/chain.mjs; s=$?; stop; exit $s ;;
  *) echo "usage: chain.sh start|stop|run"; exit 2 ;;
esac
