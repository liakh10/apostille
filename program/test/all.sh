#!/bin/zsh
# One full run: the Rust unit tests (bytes: RFC 6962 streaming roots and proofs, receipt bounds), the vectors check (lib/bytes.mjs still
# writes test/vectors.json byte for byte), then the lock, a fresh local chain with the quick build, the suite (test.mjs: every
# instruction, every refusal, the vectors' bytes replayed on chain, the consumer's CPI), the chain stopped by its PID, its ledger deleted,
# the lock released. Needs `zsh test/build.sh` first. Each run appends a line to .run/runs.txt.
set -e
here=${0:A:h}
cd $here/..
source $here/lock.sh
mkdir -p $here/.run
[[ -f /Users/artem/Desktop/sol/_x/flagship3/STOP ]] && { echo "STOP file present: not running"; exit 1; }
take_lock
stopchain() { zsh test/chain.sh stop; rm -rf ${AP_LEDGERS:-$here/.run}/ledger; drop_lock; }
trap stopchain EXIT
rm -f $here/.run/result-*.txt(N)
out=$(cargo test --lib -p apostille 2>&1 | grep -E 'test result' | awk '{p+=$4; f+=$6} END {print p" "f}')
echo "${out% *}/$(( ${out% *} + ${out#* } ))" > $here/.run/result-unit.txt
node test/vectors.mjs --check > /dev/null && echo 1/1 > $here/.run/result-vectors.txt || echo 0/1 > $here/.run/result-vectors.txt
zsh test/chain.sh
node test/test.mjs 2>&1 | tee $here/.run/test.log || true
for s in unit vectors suite; do
  r=$(cat $here/.run/result-$s.txt 2>/dev/null || echo 0/1)
  echo "apostille $s $r"
  all="$all $s=$r"
  [[ ${r%/*} -eq ${r#*/} ]] || bad=1
done
echo "$(date '+%Y-%m-%d %H:%M:%S')$all" >> $here/.run/runs.txt
[[ -z $bad ]]
