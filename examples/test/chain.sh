#!/bin/zsh
# devx's local chain for the CPI examples: the program's quick build of `apostille` (upgradeable, this run's own upgrade authority so
# init_config passes its ProgramData check), the consumer, and examples/treasury + examples/resolver.
# Ports (BUILD.md, devx row): RPC 46899 (ws 46900), faucet 47900, gossip 46000, dynamic 46100-46300. At most 3 validators machine-wide.
#   zsh examples/test/chain.sh start | stop
set -e
here=${0:A:h}
ex=${here:h}
repo=${ex:h}
run=${APOSTILLE_DEVX_RUN:-/Users/artem/Desktop/sol/scratchpad/apostille-devx/run}
lock=${run:h}/validator.lock
base=46899; faucet=47900; gossip=46000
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
until mkdir $lock 2>/dev/null; do
  if [[ -f $lock/pid ]] && ! kill -0 $(cat $lock/pid) 2>/dev/null; then rm -rf $lock; continue; fi
  echo "devx validator lock held by pid $(cat $lock/pid 2>/dev/null): waiting"; sleep 5
done
echo $PPID > $lock/pid
halt
n=0
while (( $(pgrep -x solana-test-validator | wc -l) >= 3 )); do (( n++ % 12 == 0 )) && echo "3 validators run on this machine: waiting"; sleep 5; done
if busy; then echo "ports $base/$((base+1))/$faucet/$gossip in use: not starting"; rm -rf $lock; exit 1; fi
free=$(df -k / | awk 'NR==2{print $4}')
(( free >= 20000000 )) || { echo "under 20 GB free: not starting"; rm -rf $lock; exit 1; }
so=${APOSTILLE_PROGRAM_SO_DIR:-$repo/program/target/quick}
cp $so/apostille.so $so/consumer.so $run/
cp $ex/target/deploy/treasury.so $ex/target/deploy/resolver.so $run/
cp ${APOSTILLE_PROGRAM_IDL:-$repo/program/idl/apostille.json} $run/apostille.json
[[ -f $run/authority.json ]] || solana-keygen new --no-bip39-passphrase -s -o $run/authority.json >/dev/null
pid=$(solana-keygen pubkey $repo/program/target/deploy/apostille-keypair.json)
cid=$(solana-keygen pubkey $repo/program/target/deploy/consumer-keypair.json)
tid=$(solana-keygen pubkey $ex/target/deploy/treasury-keypair.json)
rid=$(solana-keygen pubkey $ex/target/deploy/resolver-keypair.json)
nohup solana-test-validator --reset --quiet --ledger $run/ledger --limit-ledger-size 5000000 --rpc-port $base --faucet-port $faucet \
  --gossip-port $gossip --dynamic-port-range 46100-46300 --ticks-per-slot 16 \
  --upgradeable-program $pid $run/apostille.so $run/authority.json --upgradeable-program $cid $run/consumer.so $run/authority.json \
  --bpf-program $tid $run/treasury.so --bpf-program $rid $run/resolver.so > $run/validator.log 2>&1 &
echo $! > $pidfile
for i in {1..90}; do
  curl -s -X POST -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"getHealth"}' http://127.0.0.1:$base | grep -q ok && { echo "devx chain up on $base"; exit 0; }
  sleep 1
done
echo "validator did not come up: see $run/validator.log"; exit 1
