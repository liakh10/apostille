/**
 * A minimal legacy-transaction builder and sender (no web3.js): enough to pay for small permissionless instructions such as
 * `reserve` with a fee-payer key. One signer (the payer). For anything a wallet must sign, hand the instructions to the wallet instead.
 */
import { concat, ed25519PublicKey, ed25519Sign, toBase64 } from "./bytes.js";
import { decodeBase58, encodeBase58 } from "./base58.js";
import type { Instruction, Rpc } from "./chain.js";

function shortvec(n: number): Uint8Array {
  const out: number[] = [];
  for (;;) {
    const b = n & 0x7f;
    n >>= 7;
    if (n === 0) {
      out.push(b);
      break;
    }
    out.push(b | 0x80);
  }
  return Uint8Array.from(out);
}

/**
 * The legacy message for `instructions` paid and signed by `payer` alone. Account order: the payer, then the other writable accounts,
 * then the read-only ones (programs included), each group sorted by address so the same input always gives the same bytes.
 */
export function compileMessage(payer: string, instructions: Instruction[], recentBlockhash: string): Uint8Array {
  const meta = new Map<string, { signer: boolean; writable: boolean }>();
  const touch = (k: string, signer: boolean, writable: boolean) => {
    const m = meta.get(k) ?? { signer: false, writable: false };
    m.signer ||= signer;
    m.writable ||= writable;
    meta.set(k, m);
  };
  for (const ix of instructions) {
    touch(ix.programId, false, false);
    for (const k of ix.keys) touch(k.pubkey, k.isSigner, k.isWritable);
  }
  meta.delete(payer);
  for (const [k, m] of meta) if (m.signer) throw new Error(`instruction needs a signature from ${k}: this sender signs with the payer only`);
  const byAddress = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  const writable = [...meta].filter(([, m]) => m.writable).map(([k]) => k).sort(byAddress);
  const readonly = [...meta].filter(([, m]) => !m.writable).map(([k]) => k).sort(byAddress);
  const keys = [payer, ...writable, ...readonly];
  if (keys.length > 256) throw new Error("too many accounts");
  const index = new Map(keys.map((k, i) => [k, i]));
  const header = Uint8Array.of(1, 0, readonly.length);
  const ixs = instructions.map((ix) =>
    concat(Uint8Array.of(index.get(ix.programId)!), shortvec(ix.keys.length), Uint8Array.from(ix.keys.map((k) => index.get(k.pubkey)!)), shortvec(ix.data.length), ix.data),
  );
  return concat(header, shortvec(keys.length), ...keys.map(decodeBase58), decodeBase58(recentBlockhash), shortvec(ixs.length), ...ixs);
}

/** Sign a compiled message with the payer's key (32-byte seed or 64-byte Solana secret key) → the wire transaction. */
export async function signTransaction(message: Uint8Array, payerSecretKey: Uint8Array): Promise<{ transaction: Uint8Array; signature: string }> {
  const sig = await ed25519Sign(payerSecretKey, message);
  return { transaction: concat(shortvec(1), sig, message), signature: encodeBase58(sig) };
}

export type SendInstructions = (instructions: Instruction[]) => Promise<string | void>;

/**
 * A `send` function over an RPC and a fee-payer key: builds, signs, sends and waits for confirmation. The key pays fees only; use a
 * small dedicated key, never a wallet that holds funds you care about. The key is used in memory and sent nowhere.
 */
export function payerSender(opts: { rpc: Rpc; payerSecretKey: Uint8Array; commitment?: "confirmed" | "finalized"; timeoutMs?: number }): SendInstructions {
  const commitment = opts.commitment ?? "confirmed";
  return async (instructions) => {
    const payer = encodeBase58(await ed25519PublicKey(opts.payerSecretKey));
    const bh = await opts.rpc("getLatestBlockhash", [{ commitment }]);
    const { transaction, signature } = await signTransaction(compileMessage(payer, instructions, bh.value.blockhash), opts.payerSecretKey);
    await opts.rpc("sendTransaction", [toBase64(transaction), { encoding: "base64", preflightCommitment: commitment }]);
    const until = Date.now() + (opts.timeoutMs ?? 60_000);
    for (;;) {
      const st = await opts.rpc("getSignatureStatuses", [[signature]]);
      const s = st?.value?.[0];
      if (s?.err) throw new Error(`transaction ${signature} failed: ${JSON.stringify(s.err)}`);
      if (s && (s.confirmationStatus === commitment || s.confirmationStatus === "finalized")) return signature;
      if (Date.now() > until) throw new Error(`transaction ${signature} not confirmed in time`);
      await new Promise((r) => setTimeout(r, 400));
    }
  };
}
