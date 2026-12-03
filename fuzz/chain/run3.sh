#!/bin/zsh
# Round 3 on fresh validators (fuzz lock, ports 48899…): two long walks each ending in the wind-down, five random mid-states each wound
# down, econ, revouch (FZ-14 regression), hostile recipients (FZ-11 refusals + recipients made hostile after registering); the validator
# is stopped at the end. Full logs in $FUZZ_SCRATCH/run3-<mode>-<seed>.log.
#   zsh fuzz/chain/run3.sh [steps] [seed1 seed2]      (defaults 260, seeds 1 2); ONLY="walk mid" runs a subset
here=${0:A:h}; steps=${1:-260}; s1=${2:-1}; s2=${3:-2}
S=${FUZZ_SCRATCH:-/Users/artem/Desktop/sol/scratchpad/apostille-fuzz}
want() { [[ -z $ONLY || " $ONLY " == *" $1 "* ]]; }
rc=0
fresh() { zsh $here/chain.sh | tail -1 || exit 1; }
one() { local mode=$1 seed=$2; shift 2; fresh; env MODE=$mode SEED=$seed "$@" node $here/drive2.mjs > $S/run3-$mode-$seed.log 2>&1 || rc=1; tail -4 $S/run3-$mode-$seed.log; }
want walk && for s in $s1 $s2; do one walk $s STEPS=$steps; done
want mid && one mid 3 WORLDS=5
want econ && one econ 1
want revouch && one revouch 1
want hostile && one hostile 1
zsh $here/chain.sh stop
exit $rc
