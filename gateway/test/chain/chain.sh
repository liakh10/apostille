#!/bin/zsh
# The gateway part's local chain (BUILD ports: RPC 42899, ws 42900, faucet 43900, gossip 42000, dynamic 42100-42300) with the program's
# quick build loaded (program/target/quick/apostille.so at its program id). One runner at a time (lock dir); at most 3 validators on the
# machine; only the validator whose PID this script wrote is ever stopped.
#   zsh chain.sh start | stop
set -e
here=${0:A:h}
run=/Users/artem/Desktop/sol/scratchpad/apostille-gateway/chain
LOCK=/Users/artem/Desktop/sol/scratchpad/apostille-gateway/validator.lock   # shared with audit/chain/chain.sh (BUILD: audit and site reuse these ports)
pidfile=$run/validator.pid
base=42899; faucet=43900; gossip=42000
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
if [[ $1 == stop ]]; then halt; [[ "$(cat $LOCK/owner 2>/dev/null)" == gateway ]] && rm -rf $LOCK; exit 0; fi
wait=8
until mkdir $LOCK 2>/dev/null; do
  if [[ -f $LOCK/pid ]] && ! kill -0 $(cat $LOCK/pid) 2>/dev/null; then rm -rf $LOCK; continue; fi
  echo "gateway validator lock held by $(cat $LOCK/owner 2>/dev/null || echo '?'): waiting $wait s"; sleep $wait; (( wait < 60 )) && wait=$((wait*2>60?60:wait*2)); done
echo gateway > $LOCK/owner; echo $PPID > $LOCK/pid
n=0
while (( $(pgrep -x solana-test-validator | wc -l) >= 3 )); do (( n++ % 12 == 0 )) && echo "3 validators run on this machine: waiting"; sleep 5; done
halt
if busy; then echo "ports $base/$faucet/$gossip in use by something else: not starting"; rm -rf $LOCK; exit 1; fi
so=$here/../../../program/target/quick/apostille.so
id=$(solana-keygen pubkey $here/../../../program/target/deploy/apostille-keypair.json)
args=(--reset --quiet --ledger $run/ledger --limit-ledger-size 5000000 --rpc-port $base --faucet-port $faucet --gossip-port $gossip --dynamic-port-range 42100-42300)
# upgradeable, with a throwaway authority in the scratch dir, so init_config's ProgramData check runs as on mainnet (tabs.chain.mjs)
[[ -f $run/authority.json ]] || solana-keygen new --no-bip39-passphrase -s -o $run/authority.json >/dev/null
[[ -f $so ]] && args+=(--upgradeable-program $id $so $run/authority.json)
nohup solana-test-validator $args > $run/validator.log 2>&1 &
echo $! > $pidfile
for i in {1..240}; do
  if solana -u http://127.0.0.1:$base cluster-version >/dev/null 2>&1; then echo "validator up on http://127.0.0.1:$base (pid $(cat $pidfile)), program $id loaded: $([[ -f $so ]] && echo yes || echo no)"; exit 0; fi
  kill -0 $(cat $pidfile) 2>/dev/null || break
  sleep 1
done
rm -f $pidfile; rm -rf $LOCK
echo "validator did not start"; tail -20 $run/validator.log; exit 1
