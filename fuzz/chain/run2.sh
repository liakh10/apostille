#!/bin/zsh
# Round 2 on fresh validators (fuzz lock, ports 48899…): two long walks each ending in the wind-down, five random mid-states each wound
# down, the hostile-owner wind-down, and round 1's driver again on the same build; the validator is stopped at the end.
#   zsh fuzz/chain/run2.sh [steps] [seed1 seed2]      (defaults 260, seeds 1 2); SKIP_WALKS=1 skips the two long walks
here=${0:A:h}; steps=${1:-260}; s1=${2:-1}; s2=${3:-2}
rc=0
fresh() { zsh $here/chain.sh | tail -1 || exit 1; }
[[ -z $SKIP_WALKS ]] && for s in $s1 $s2; do fresh; MODE=walk SEED=$s STEPS=$steps node $here/drive2.mjs | tail -5 || rc=1; done
fresh; MODE=mid SEED=3 WORLDS=5 node $here/drive2.mjs | tail -5 || rc=1
fresh; MODE=econ SEED=1 node $here/drive2.mjs | tail -5 || rc=1
fresh; MODE=revouch SEED=1 node $here/drive2.mjs | tail -5 || rc=1
fresh; MODE=hostile SEED=1 node $here/drive2.mjs | tail -4 || rc=1
for s in $s1 $s2; do fresh; SEED=$s STEPS=250 node $here/drive.mjs | tail -6 || rc=1; done
zsh $here/chain.sh stop
exit $rc
