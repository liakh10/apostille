// Apostille audit, round 0: proof tests that need the program (local validator) or the gateway. They are `todo` until the part
// lands; each then becomes a real test that states the secure behaviour and fails while its finding is open.
import test from 'node:test';

const todo = (id, what) => test(`${id}: ${what}`, { todo: 'waiting for the part to land' }, () => {});

todo('AP-02', 'a call whose promise is signed 700 slots after after_slot, batched 10 slots later, is not provably late');
todo('AP-03', 'post_batch refuses last_after_slot > clock.slot; a promise over a future slot is a provable fault');
todo('AP-04', 'verify of a Grade B notary leaf with grade bits = A returns the registered grade B (or fails)');
todo('AP-05', 'after prove_omission at seq 3, verify of the substituted leaf in seq 3 fails');
todo('AP-07', 'post_batch refuses to overwrite an unfolded ring entry');
todo('AP-10', 'two streams differing only in a trailing error event do not share a response commit');
todo('AP-11', 'a Grade B notary cannot settle a tab whose min_grade is A');
todo('AP-12', 'a reopened tab with the same id refuses the old cumulative; two notaries do not share one cumulative');
todo('AP-13', 'one 1M token account refreshes one tab per window; a fake account with the token layout is refused');
todo('AP-14', 'a self-faulted operator notary pays at most its own bond');
todo('AP-15', 'seven witnesses of one owner do not meet vouch_quorum');
todo('AP-16', 'the cosign sample is not computable before the batch lands');
todo('AP-20', 'fee split conserves lamports for every settle delta; sum of witness earnings never exceeds the pool');
todo('AP-21', 'two heads with one root and different sizes are equivocation');
todo('P1', 'an Ed25519 precompile instruction whose offsets point into another instruction is refused by every prove_* and cosign');
todo('P2', 'prove_omission with a valid proof of the promised leaf at another index does not fault');
todo('C1-C2', 'the example consumer refuses return data set by a program other than apostille');
todo('AP-24', 'after a self-proven late fault at seq 10, the omission at seq 3 is still provable and verify of the substituted leaf at seq 3 fails');
todo('AP-25', 'program, gateway, SDK and verifier produce the same head, promise, batch leaf and epoch root for program/test/vectors.json');
todo('AP-26', 'one owner posting 1-leaf batches every slot and cosigning with its own witnesses cannot take more than its leaves\' share of the pool');
todo('AP-27', 'an SNP report whose reported TCB is below the pinned minimum is refused');
todo('AP-28', 'passthrough without a tab token or payment is refused (or rate limited)');
todo('AP-29', 'a streamed answer carries apostille-sealed: pending until the trailer says sealed');
todo('AP-30', 'init_config succeeds on the launch and quick builds (covered by audit/chain setup once the program fix lands)');
todo('AP-31', 'the example bounty refuses a claim whose claimer does not sign and is not bound to the receipt');
todo('AP-32', 'verifyOnChain does not report ok/included for a receipt whose batch is absent from the ring and has no epoch proof');
todo('AP-33', 'the example treasury refuses execute when the proposal has no request_commit');
