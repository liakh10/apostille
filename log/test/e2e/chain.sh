#!/bin/zsh
# The verifier part's local chain: the program's quick build (target/quick: 2-slot window floors, a 16-batch ring) loaded as an
# upgradeable program whose upgrade authority is this run's own key (init_config checks it), plus the consumer example.
# Ports (BUILD.md, verifier row): RPC 44899 (ws 44900), faucet 45900, gossip 44000, dynamic 44100-44300.
# Machine rule: at most 3 validators; the lock directory serialises this part's runs.
#   zsh log/test/e2e/chain.sh start     snapshot the .so + IDL into the run dir, start fresh
#   zsh log/test/e2e/chain.sh stop      stop only the validator this script started, drop the lock
set -e
here=${0:A:h}
repo=${here:h:h:h}
run=${APOSTILLE_VERIFIER_RUN:-/Users/artem/Desktop/sol/scratchpad/apostille-verifier/run}
lock=${run:h}/validator.lock
base=44899; faucet=45900; gossip=44000
pidfile=$run/validator.pid
mkdir -p $run
busy() { { lsof -nP -iTCP:$base -iTCP:$((base+1)) -iTCP:$faucet -sTCP:LISTEN || lsof -nP -iUDP:$gossip; } >/dev/null 2>&1; }
halt() {
  [[ -f $pidfile ]] || return 0
  local pid=$(cat $pidfile)
  if ps -o args= -p $pid 2>/dev/null | grep -q -- "--ledger $run/ledger "; then
    kill $pid 2>/dev/null || true
    for i in {1..40}; do kill -0 $pid 2>/dev/null || break; sleep 0.5; done
    kill -0 $pid 2>/dev/null && kill -9 $pid 2>/dev/null || true
  fi
  rm -f $pidfile
  for i in {1..60}; do busy || break; sleep 1; done
}
if [[ $1 == stop ]]; then halt; rm -rf $lock; exit 0; fi
# the lock (this part's ports), then the machine-wide limit
wait=5
until mkdir $lock 2>/dev/null; do
  if [[ -f $lock/pid ]] && ! kill -0 $(cat $lock/pid) 2>/dev/null; then rm -rf $lock; continue; fi
  echo "verifier validator lock held by pid $(cat $lock/pid 2>/dev/null): waiting ${wait}s"; sleep $wait
done
echo $$ > $lock/pid
halt
n=0
while (( $(pgrep -x solana-test-validator | wc -l) >= 3 )); do (( n++ % 12 == 0 )) && echo "3 validators run on this machine: waiting"; sleep 5; done
if busy; then echo "ports $base/$((base+1))/$faucet/$gossip in use by something else: not starting"; rm -rf $lock; exit 1; fi
so=${APOSTILLE_PROGRAM_SO_DIR:-$repo/program/target/quick}
[[ -f $so/apostille.so ]] || { echo "no $so/apostille.so: the program part builds it (program/test/build.sh)"; rm -rf $lock; exit 1; }
cp $so/apostille.so $so/consumer.so $run/
idl=${APOSTILLE_PROGRAM_IDL:-$repo/program/idl/apostille.json}; [[ -f $idl ]] || idl=$repo/program/target/idl/apostille.json
cp $idl $run/apostille.json
[[ -f $run/authority.json ]] || solana-keygen new --no-bip39-passphrase -s -o $run/authority.json >/dev/null
pid=$(solana-keygen pubkey $repo/program/target/deploy/apostille-keypair.json)
cid=$(solana-keygen pubkey $repo/program/target/deploy/consumer-keypair.json)
nohup solana-test-validator --reset --quiet --ledger $run/ledger --limit-ledger-size 5000000 --rpc-port $base --faucet-port $faucet \
  --gossip-port $gossip --dynamic-port-range 44100-44300 --ticks-per-slot 16 \
  --upgradeable-program $pid $run/apostille.so $run/authority.json --upgradeable-program $cid $run/consumer.so $run/authority.json \
  > $run/validator.log 2>&1 &
echo $! > $pidfile
echo $(cat $pidfile) > $lock/pid
for i in {1..240}; do
  if solana -u http://127.0.0.1:$base cluster-version >/dev/null 2>&1; then echo "validator up on http://127.0.0.1:$base (pid $(cat $pidfile)), program $pid"; exit 0; fi
  kill -0 $(cat $pidfile) 2>/dev/null || break
  sleep 1
done
rm -f $pidfile; rm -rf $lock
echo "validator did not start"; tail -20 $run/validator.log; exit 1
