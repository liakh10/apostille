#!/bin/zsh
# Two seeded on-chain runs on fresh validators (the fuzz lock is held only while a run lasts), then the validator is stopped.
#   zsh fuzz/chain/run.sh [steps] [seeds...]
here=${0:A:h}; steps=${1:-250}; shift 2>/dev/null; seeds=(${@:-1 2})
rc=0
for s in $seeds; do
  zsh $here/chain.sh | tail -1 || exit 1
  SEED=$s STEPS=$steps node $here/drive.mjs | tail -6 || rc=1
done
zsh $here/chain.sh stop
exit $rc
