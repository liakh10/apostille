// One throwaway post-quantum key per test process, never written anywhere. Verifiers in the same process pin its public half.
import { pqGenerate, pqSigner } from '../../src/pq.mjs';
let one = null;
export const testPq = () => (one ??= (async () => { const s = await pqSigner(await pqGenerate()); process.env.APOSTILLE_PQ_PUB = s.pub.toString('hex'); return s; })());
/** the same kind of key as PEM text, for a gateway started from its environment (APOSTILLE_PQ_KEY) */
export const testPqPem = () => pqGenerate();
