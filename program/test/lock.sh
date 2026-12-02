#!/bin/zsh
# The program part's validator ports (RPC 40899, websocket 40900, faucet 41900, gossip 40000, dynamic 40100-40300) are held by one runner
# at a time: a lock directory made atomically. Machine rule: at most 3 validators on the machine, so take_lock also waits while 3 run.
LOCK=${AP_LOCK:-/Users/artem/Desktop/sol/scratchpad/apostille-program/validator.lock}
export AP_LEDGERS=${AP_LEDGERS:-${LOCK:h}}
take_lock() {
  local wait=8
  mkdir -p ${LOCK:h}
  until mkdir $LOCK 2>/dev/null; do
    echo "validator ports held by $(cat $LOCK/owner 2>/dev/null || echo '?'): waiting $wait s"
    sleep $wait
    (( wait < 60 )) && wait=$((wait * 2 > 60 ? 60 : wait * 2))
  done
  echo apostille-program > $LOCK/owner
  local n=0
  while (( $(pgrep -x solana-test-validator | wc -l) >= 3 )); do
    (( n++ % 12 == 0 )) && echo "3 validators already run on this machine: waiting (checks every 5 s)"
    sleep 5
  done
}
drop_lock() { rm -rf $LOCK; }
