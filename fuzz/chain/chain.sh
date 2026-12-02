#!/bin/zsh
# The fuzz validator (BUILD.md ports for part fuzz): RPC 48899 (ws 48900), faucet 49900, gossip 48000, dynamic 48100-48300, loading the
# snapshot build (fuzz/chain/build.sh) as an upgradeable program. Machine rule: at most 3 solana-test-validator processes; this script
# takes the fuzz lock (a directory made atomically) and waits while 3 run. Only the validator whose PID it wrote is ever stopped.
#   zsh fuzz/chain/chain.sh          start fresh
#   zsh fuzz/chain/chain.sh stop     stop it and drop the lock
set -e
here=${0:A:h}
S=${FUZZ_SCRATCH:-/Users/artem/Desktop/sol/scratchpad/apostille-fuzz}
base=48899; faucet=49900; gossip=48000
LOCK=$S/validator.lock
mkdir -p $S
pidfile=$S/validator.pid
busy() { { lsof -nP -iTCP:$base -iTCP:$((base+1)) -iTCP:$faucet -sTCP:LISTEN || lsof -nP -iUDP:$gossip; } >/dev/null 2>&1; }
halt() {
  if [[ -f $pidfile ]]; then
    local pid=$(cat $pidfile)
    if ps -o args= -p $pid 2>/dev/null | grep -q -- "--ledger $S/ledger "; then
      kill $pid 2>/dev/null || true
      for i in {1..40}; do kill -0 $pid 2>/dev/null || break; sleep 0.5; done
      kill -0 $pid 2>/dev/null && kill -9 $pid 2>/dev/null || true
    fi
    rm -f $pidfile; rm -rf $S/ledger
    for i in {1..60}; do busy || break; sleep 1; done
  fi
  rm -rf $LOCK
}
halt
[[ $1 == stop ]] && exit 0
[[ -f /Users/artem/Desktop/sol/_x/flagship3/STOP ]] && { echo "STOP file present: not starting"; exit 1; }
wait=8; until mkdir $LOCK 2>/dev/null; do echo "fuzz validator lock held: waiting $wait s"; sleep $wait; (( wait < 60 )) && wait=$((wait*2)); done
echo fuzz > $LOCK/owner
n=0; while (( $(pgrep -x solana-test-validator | wc -l) >= 3 )); do (( n++ % 12 == 0 )) && echo "3 validators run: waiting"; sleep 5; done
if busy; then echo "fuzz ports in use by something else: not starting"; rm -rf $LOCK; exit 1; fi
[[ -f $S/authority.json ]] || solana-keygen new --no-bip39-passphrase -s -o $S/authority.json >/dev/null
[[ -f $S/so/apostille.so ]] || { echo "no snapshot build: zsh fuzz/chain/build.sh"; rm -rf $LOCK; exit 1; }
addr() { node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1])).address)' $1; }
id=$(addr $S/idl/apostille.json)
# round 2: the example consumer (snapshot build) and devx's CPI examples (examples/target, built against the same program) as plain programs
extra=()
[[ -f $S/so/consumer.so && -f $S/idl/consumer.json ]] && extra+=(--bpf-program $(addr $S/idl/consumer.json) $S/so/consumer.so)
ex=${here:h:h}/examples/target
for n in treasury resolver; do [[ -f $ex/deploy/$n.so && -f $ex/idl/$n.json ]] && extra+=(--bpf-program $(addr $ex/idl/$n.json) $ex/deploy/$n.so); done
nohup solana-test-validator --reset --quiet --ledger $S/ledger --limit-ledger-size 20000000 --rpc-port $base --faucet-port $faucet \
  --gossip-port $gossip --dynamic-port-range 48100-48300 --upgradeable-program $id $S/so/apostille.so $S/authority.json $extra > $S/validator.log 2>&1 &
echo $! > $pidfile
for i in {1..240}; do
  if solana -u http://127.0.0.1:$base cluster-version >/dev/null 2>&1; then echo "fuzz validator up on http://127.0.0.1:$base (pid $(cat $pidfile))"; exit 0; fi
  kill -0 $(cat $pidfile) 2>/dev/null || break
  sleep 1
done
rm -f $pidfile; rm -rf $LOCK; echo "validator did not start"; tail -20 $S/validator.log; exit 1
