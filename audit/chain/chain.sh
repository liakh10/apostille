#!/bin/zsh
# The audit's local chain (BUILD.md: audit reuses the gateway part's validator ports through a lock; the gateway suite itself runs on
# mocks): RPC 42899 (ws 42900), faucet 43900, gossip 42000, dynamic 42100-42300. The program's quick build (target/quick) is
# snapshotted into the run dir and loaded as an upgradeable program whose upgrade authority is this run's own key.
#   zsh audit/chain/chain.sh start | stop
set -e
here=${0:A:h}
repo=${here:h:h}
run=${APOSTILLE_AUDIT_RUN:-/Users/artem/Desktop/sol/scratchpad/apostille-audit/run}
lock=/Users/artem/Desktop/sol/scratchpad/apostille-gateway/validator.lock
base=42899; faucet=43900; gossip=42000
pidfile=$run/validator.pid
mkdir -p $run ${lock:h}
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
if [[ $1 == stop ]]; then halt; [[ "$(cat $lock/owner 2>/dev/null)" == audit ]] && rm -rf $lock; exit 0; fi
wait=5
until mkdir $lock 2>/dev/null; do
  if [[ -f $lock/pid ]] && ! kill -0 $(cat $lock/pid) 2>/dev/null; then rm -rf $lock; continue; fi
  echo "gateway-port validator lock held by $(cat $lock/owner 2>/dev/null) pid $(cat $lock/pid 2>/dev/null): waiting ${wait}s"; sleep $wait
done
echo audit > $lock/owner; echo $$ > $lock/pid
halt
n=0
while (( $(pgrep -x solana-test-validator | wc -l) >= 3 )); do (( n++ % 12 == 0 )) && echo "3 validators run on this machine: waiting"; sleep 5; done
if busy; then echo "ports $base/$((base+1))/$faucet/$gossip in use: not starting"; rm -rf $lock; exit 1; fi
so=${APOSTILLE_AUDIT_SO:-$repo/program/target/quick}  # APOSTILLE_AUDIT_SO: a patched scratch build, said so in the findings
[[ -f $so/apostille.so ]] || { echo "no $so/apostille.so (program/test/build.sh makes it)"; rm -rf $lock; exit 1; }
cp $so/apostille.so $so/consumer.so $run/
src=${APOSTILLE_AUDIT_SRC:-$repo/program}  # the source tree the .so was built from (a git archive of a commit, or the working tree)
cp $src/idl/apostille.json $run/apostille.json
cp $src/idl/consumer.json $run/consumer.json
cp $src/programs/apostille/src/state.rs $run/state.rs  # layout constants of the snapshotted build
[[ -f $run/authority.json ]] || solana-keygen new --no-bip39-passphrase -s -o $run/authority.json >/dev/null
pid=$(solana-keygen pubkey $repo/program/target/deploy/apostille-keypair.json)
cid=$(solana-keygen pubkey $repo/program/target/deploy/consumer-keypair.json)
nohup solana-test-validator --reset --quiet --ledger $run/ledger --limit-ledger-size 5000000 --rpc-port $base --faucet-port $faucet \
  --gossip-port $gossip --dynamic-port-range 42100-42300 --ticks-per-slot 16 \
  --upgradeable-program $pid $run/apostille.so $run/authority.json --upgradeable-program $cid $run/consumer.so $run/authority.json \
  > $run/validator.log 2>&1 &
echo $! > $pidfile
echo $(cat $pidfile) > $lock/pid
for i in {1..240}; do
  if solana -u http://127.0.0.1:$base cluster-version >/dev/null 2>&1; then echo "validator up on http://127.0.0.1:$base, program $pid"; exit 0; fi
  kill -0 $(cat $pidfile) 2>/dev/null || break
  sleep 1
done
rm -f $pidfile; rm -rf $lock
echo "validator did not start"; tail -20 $run/validator.log; exit 1
