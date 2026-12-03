import type { Instruction, Rpc } from "./chain.js";
/**
 * The legacy message for `instructions` paid and signed by `payer` alone. Account order: the payer, then the other writable accounts,
 * then the read-only ones (programs included), each group sorted by address so the same input always gives the same bytes.
 */
export declare function compileMessage(payer: string, instructions: Instruction[], recentBlockhash: string): Uint8Array;
/** Sign a compiled message with the payer's key (32-byte seed or 64-byte Solana secret key) → the wire transaction. */
export declare function signTransaction(message: Uint8Array, payerSecretKey: Uint8Array): Promise<{
    transaction: Uint8Array;
    signature: string;
}>;
export type SendInstructions = (instructions: Instruction[]) => Promise<string | void>;
/**
 * A `send` function over an RPC and a fee-payer key: builds, signs, sends and waits for confirmation. The key pays fees only; use a
 * small dedicated key, never a wallet that holds funds you care about. The key is used in memory and sent nowhere.
 */
export declare function payerSender(opts: {
    rpc: Rpc;
    payerSecretKey: Uint8Array;
    commitment?: "confirmed" | "finalized";
    timeoutMs?: number;
}): SendInstructions;
