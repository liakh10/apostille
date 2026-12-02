// Apostille audit, round 0: proof tests that need the program (local validator) or the gateway. They are `todo` until the part
// lands; each then becomes a real test that states the secure behaviour and fails while its finding is open.
import test from 'node:test';

const todo = (id, what) => test(`${id}: ${what}`, { todo: 'waiting for the part to land' }, () => {});

todo('AP-07', 'post_batch refuses to overwrite an unfolded ring entry');
todo('AP-10', 'two streams differing only in a trailing error event do not share a response commit');
todo('AP-20', 'fee split conserves lamports for every settle delta; sum of witness earnings never exceeds the pool');
todo('C1-C2', 'the example consumer refuses return data set by a program other than apostille');
todo('AP-25', 'program, gateway, SDK and verifier produce the same head, promise, batch leaf and epoch root for program/test/vectors.json');
todo('AP-27', 'an SNP report whose reported TCB is below the pinned minimum is refused');
todo('AP-32', 'verifyOnChain does not report ok/included for a receipt whose batch is absent from the ring and has no epoch proof');
todo('AP-33', 'the example treasury refuses execute when the proposal has no request_commit');
todo('AP-34', 'the example bounty refuses an answer whose staged response lacks the expected verdict');
