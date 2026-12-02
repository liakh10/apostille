#!/bin/zsh
# Fuzz snapshot build: the program agent keeps editing program/, so the fuzzer never builds in its tree. It copies the program sources
# (working tree, or a commit with SNAP_REF=<commit>) into the scratch dir, builds the `quick` feature (short windows, small ring) with
# its own target/, builds that snapshot's IDL, and records the sha256 of every source in fuzz/results/snapshot.json, so every drive
# report names the exact code it ran against.
#   zsh fuzz/chain/build.sh                 snapshot the working tree of program/
#   SNAP_REF=<commit> zsh fuzz/chain/build.sh
set -e
here=${0:A:h}; fuzz=${here:h}; prog=${fuzz:h}/program
S=${FUZZ_SCRATCH:-/Users/artem/Desktop/sol/scratchpad/apostille-fuzz}
ws=$S/ws
mkdir -p $S
free=$(df -k / | awk 'NR==2{print $4}')
(( free >= 20000000 )) || { echo "under 20 GB free on the disk: not building"; exit 1; }
mkdir -p $ws && rm -rf $ws/programs
if [[ -n $SNAP_REF ]]; then
  ( cd $prog/.. && git archive $SNAP_REF program/Cargo.toml program/Cargo.lock program/rust-toolchain.toml program/Anchor.toml program/programs ) | tar -x -C $ws --strip-components 1
else
  cp $prog/Cargo.toml $prog/Anchor.toml $ws/; [[ -f $prog/Cargo.lock ]] && cp $prog/Cargo.lock $ws/; [[ -f $prog/rust-toolchain.toml ]] && cp $prog/rust-toolchain.toml $ws/
  cp -R $prog/programs $ws/
fi
out=$S/so; rm -rf $out && mkdir -p $out
cd $ws
# the same toolchain path the program agent uses (anchor build picks the platform tools); its own target dir inside the scratch copy
anchor build -- --features quick > $S/sbf.log 2>&1 || anchor build -- --features quick > $S/sbf.log 2>&1 || { tail -30 $S/sbf.log; exit 1; }
cp target/deploy/apostille.so $out/; [[ -f target/deploy/consumer.so ]] && cp target/deploy/consumer.so $out/
# the product's wind-down script and its IDL at the same ref (drive2 runs it against this build; the program part's working tree moves)
rm -rf $S/script && mkdir -p $S/script
if [[ -n $SNAP_REF ]]; then ( cd $prog/.. && git archive $SNAP_REF program/wind-down.mjs program/ops.mjs program/idl program/package.json ) | tar -x -C $S/script
else mkdir -p $S/script/program && cp -R $prog/wind-down.mjs $prog/ops.mjs $prog/idl $prog/package.json $S/script/program/; fi
ln -s $prog/node_modules $S/script/program/node_modules
mkdir -p $S/idl && cp target/idl/apostille.json $S/idl/; [[ -f target/idl/consumer.json ]] && cp target/idl/consumer.json $S/idl/
node -e '
const fs=require("fs"),c=require("crypto"),p=require("path");
const [ws,out,ref,dir]=process.argv.slice(1);
const h=f=>c.createHash("sha256").update(fs.readFileSync(f)).digest("hex");
const src=p.join(ws,"programs/apostille/src");
const files=fs.readdirSync(src).map(f=>"programs/apostille/src/"+f).concat(fs.existsSync(p.join(ws,"Cargo.lock"))?["Cargo.lock"]:[]);
const snap={built:new Date().toISOString(),ref:ref||"working tree",feature:"quick",sources:Object.fromEntries(files.map(f=>[f,h(p.join(ws,f))])),binary:{sha256:h(p.join(out,"apostille.so")),bytes:fs.statSync(p.join(out,"apostille.so")).size}};
fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(p.join(dir,"snapshot.json"),JSON.stringify(snap,null,1));console.log("snapshot",snap.ref,snap.binary);
' $ws $out "$SNAP_REF" $fuzz/results
