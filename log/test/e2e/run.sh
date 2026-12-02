#!/bin/zsh
# One full e2e + fault drill run on a fresh local chain, then the validator is stopped (even on failure).
#   zsh log/test/e2e/run.sh          the program's committed quick build
#   APOSTILLE_PROGRAM_SO_DIR=<dir> APOSTILLE_PROGRAM_IDL=<idl.json> zsh log/test/e2e/run.sh    another build
here=${0:A:h}
zsh $here/chain.sh start || exit 1
trap "zsh $here/chain.sh stop" EXIT
node $here/drill.mjs || exit 1
# the settler and the batcher against the live gateway (gateway/src at HEAD) on the same chain
node $here/gateway-settle.mjs || exit 1
# the lab hook on the same chain: all three drills again through log/bin/drill.mjs, one JSON line
node ${here:h:h}/bin/drill.mjs --kind all --json | tail -1 | tee ${APOSTILLE_VERIFIER_RUN:-/Users/artem/Desktop/sol/scratchpad/apostille-verifier/run}/lab-drill.json | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const j=JSON.parse(s);console.log('lab hook:',j.ok?'ok':'FAILED',j.drills.map(d=>d.drill+' '+d.bounty_lamports).join(', '),j.error||'');process.exit(j.ok&&j.drills.length===3?0:1)})"
