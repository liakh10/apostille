#!/bin/zsh
# Two builds: target/quick/apostille.so (window floors of 2 slots, a 16-batch ring, epochs of 2+ batches: the suite runs every window in
# seconds; test/all.sh loads it) and the launch build target/deploy/apostille.so (floors of 150 / 9,000 slots, a 1,024-batch ring), made
# last so target/deploy and idl/ always hold the launch build. The consumer example builds with both. AP_BENCH=1 also makes
# target/bench (quick floors, launch ring: test/fold.sh measures fold_epoch at the launch epoch size).
set -e
cd ${0:A:h}/..
free=$(df -k / | awk 'NR==2{print $4}')
(( free >= 20000000 )) || { echo "under 20 GB free on the disk: not building"; exit 1; }
anchor build -- --features quick
mkdir -p target/quick
cp target/deploy/apostille.so target/deploy/consumer.so target/quick/
if [[ -n $AP_BENCH ]]; then
  anchor build -- --features "quick bench"
  mkdir -p target/bench
  cp target/deploy/apostille.so target/deploy/consumer.so target/bench/
fi
anchor build
cmp -s target/quick/apostille.so target/deploy/apostille.so && { echo "the two builds are identical: the quick feature did not apply"; exit 1; }
mkdir -p idl/types
cp target/idl/apostille.json target/idl/consumer.json idl/
cp target/types/apostille.ts target/types/consumer.ts idl/types/
echo "built: target/quick (suite) and target/deploy (launch, $(stat -f %z target/deploy/apostille.so) bytes); idl/ refreshed"
