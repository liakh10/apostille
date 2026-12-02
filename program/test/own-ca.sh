#!/bin/zsh
# Launch day and closing rehearsed on a fresh local chain with pump.fun cloned and no `apostille` loaded (see test/rehearse.mjs), in
# the own-CA path: the CA is in config.js, launch.mjs waits for the create from the dev wallet. Takes the validator lock (this part's
# ports), runs the "site" chain, releases the lock. Needs `node test/prep.mjs` once and `zsh test/build.sh`.
set -e
here=${0:A:h}
cd $here/..
source $here/lock.sh
mkdir -p $here/.run
[[ -f /Users/artem/Desktop/sol/_x/flagship3/STOP ]] && { echo "STOP file present: not running"; exit 1; }
take_lock
cleanup() { AP_CHAIN=site zsh test/chain.sh stop; rm -rf ${AP_LEDGERS:-$here/.run}/ledger-site; drop_lock; }
trap cleanup EXIT
rm -f $here/.run/own-ca.txt
up=0
for i in 1 2 3; do AP_TICKS=16 AP_CHAIN=site zsh test/chain.sh && { up=1; break; }; AP_CHAIN=site zsh test/chain.sh stop; sleep 10; done
(( up )) || { echo "the local chain did not start"; exit 1; }
AP_OWN_CA=1 node test/rehearse.mjs 2>&1 | tee $here/.run/own-ca.log || true
r=$(cat $here/.run/own-ca.txt 2>/dev/null || echo 0/1)
echo "apostille own-ca $r"
echo "$(date '+%Y-%m-%d %H:%M:%S') own-ca=$r" >> $here/.run/runs.txt
[[ ${r%/*} -eq ${r#*/} ]]
