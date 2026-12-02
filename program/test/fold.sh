#!/bin/zsh
# fold_epoch measured at the launch epoch size on a fresh local chain with the bench build (AP_BENCH=1 zsh test/build.sh first).
set -e
here=${0:A:h}
cd $here/..
source $here/lock.sh
[[ -f /Users/artem/Desktop/sol/_x/flagship3/STOP ]] && { echo "STOP file present: not running"; exit 1; }
take_lock
stopchain() { zsh test/chain.sh stop; rm -rf ${AP_LEDGERS:-$here/.run}/ledger; drop_lock; }
trap stopchain EXIT
AP_SO=bench AP_TICKS=16 zsh test/chain.sh
node test/fold.mjs 2>&1 | tee $here/.run/fold.log || true
r=$(cat $here/.run/fold.txt 2>/dev/null || echo 0/1)
echo "$(date '+%Y-%m-%d %H:%M:%S') fold=$r cu=$(cat $here/.run/fold-cu.txt 2>/dev/null)" >> $here/.run/runs.txt
[[ ${r%/*} -eq ${r#*/} ]]
