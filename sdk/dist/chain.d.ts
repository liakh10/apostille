import { type AddressLike } from "./base58.js";
import { type Grade } from "./receipt.js";
import { type Bundle, type VerifyResult, type Reveal } from "./verify.js";
export declare const PROGRAM_ID: string;
export declare const SYSTEM_PROGRAM_ID = "11111111111111111111111111111111";
export interface AccountMeta {
    pubkey: string;
    isSigner: boolean;
    isWritable: boolean;
}
export interface Instruction {
    programId: string;
    keys: AccountMeta[];
    data: Uint8Array;
}
export declare const configAddress: (programId?: AddressLike) => Promise<[string, number]>;
export declare const tabAddress: (owner: AddressLike, id: bigint | number, programId?: AddressLike) => Promise<[string, number]>;
export declare const holderAddress: (owner: AddressLike, programId?: AddressLike) => Promise<[string, number]>;
export declare const notaryAddress: (notaryKey: AddressLike, programId?: AddressLike) => Promise<[string, number]>;
export declare const epochAddress: (notaryKey: AddressLike, n: bigint | number, programId?: AddressLike) => Promise<[string, number]>;
/** Open a tab: deposit lamports, register sha256(session pubkey) (see token.ts sessionKeyHash), a daily cap and the least notary grade. */
export declare function openTabIx(a: {
    owner: AddressLike;
    id: bigint | number;
    depositLamports: bigint | number;
    sessionKeyHash: string | Uint8Array;
    dailyCapLamports: bigint | number;
    minGrade?: Grade;
    programId?: string;
}): Promise<{
    tab: string;
    ix: Instruction;
}>;
export declare function topUpIx(a: {
    owner: AddressLike;
    id: bigint | number;
    lamports: bigint | number;
    programId?: string;
}): Promise<Instruction>;
/** Rotate the session key (new tokens; old ones stop working) or change the daily cap. */
export declare function setTabIx(a: {
    owner: AddressLike;
    id: bigint | number;
    sessionKeyHash: string | Uint8Array;
    dailyCapLamports: bigint | number;
    programId?: string;
}): Promise<Instruction>;
/**
 * Holder exemption: pass the owner's $APOSTILLE token account explicitly (no scans). The program requires the tab owner to sign
 * (audit2 A2-03): the IDL's `payer` account IS the owner, so `payer` defaults to `owner` and any other payer is refused here.
 */
export declare function refreshExemptIx(a: {
    owner: AddressLike;
    id: bigint | number;
    tokenAccount: AddressLike;
    payer?: AddressLike;
    programId?: string;
}): Promise<Instruction>;
export declare function requestCloseIx(a: {
    owner: AddressLike;
    id: bigint | number;
    programId?: string;
}): Promise<Instruction>;
/** After close_delay: anyone may close; the remainder goes to the owner. */
export declare function closeTabIx(a: {
    owner: AddressLike;
    id: bigint | number;
    programId?: string;
}): Promise<Instruction>;
/** The accounts and data for `verify` (to simulate, or to see what a CPI consumer passes). */
export declare function verifyIx(a: {
    notary: AddressLike;
    batchLog: AddressLike;
    receipt: Uint8Array;
    proof: (string | Uint8Array)[];
    epoch?: AddressLike;
    epochProof?: unknown;
    programId?: string;
}): Promise<Instruction>;
export type Rpc = (method: string, params: unknown[]) => Promise<any>;
export declare function httpRpc(url: string, f?: typeof fetch): Rpc;
export declare const NOTARY_STATUS: readonly ["proposed", "active", "retired", "faulted"];
export declare function readNotary(rpc: Rpc, notaryKey: AddressLike, programId?: string): Promise<any>;
export declare function readConfig(rpc: Rpc, programId?: string): Promise<any>;
export declare function readTab(rpc: Rpc, tab: AddressLike, programId?: string): Promise<any>;
/** BatchLog ring entry size (program 67c97ae: 96 B with bond_sum @88). */
export declare const RING_ENTRY_LEN = 96;
/** A batch entry of a BatchLog ring (program log.rs): null when the ring no longer (or never) held `seq`. */
export declare function ringEntry(data: Uint8Array, seq: bigint | number): {
    seq: bigint;
    root: string;
    size: number;
    cosigns: number;
    posted: boolean;
    posted_slot: string;
    signers_hash: string;
    bond_sum: string;
} | null;
/** Decode `verify`'s return data (VerifyResult, borsh) — e.g. from simulateTransaction's returnData. */
export declare function decodeVerifyResult(data: Uint8Array): Record<string, any>;
export interface ChainResult extends VerifyResult {
    chain: {
        notary_status: string | null;
        registered_grade: Grade | "unknown" | null;
        batch_on_chain: boolean;
        root_matches: boolean | null;
        posted_slot: string | null;
        cosigns: number | null;
        witnessed: boolean | null;
        /** the cosigners' bonds (lamports) when they cosigned (FZ-08) */
        signers_bond: string | null;
        faulted_for_this_batch: boolean;
    };
}
/**
 * Offline checks plus the chain: the notary's registered grade (wins over the claimed one), its status and fault seq, and the batch
 * root in its BatchLog ring (pinned, so "included" means the root that is on chain), or, for a batch that left the ring, the bundle's
 * epoch proof against the Epoch account's root. Neither on chain: the result is a valid promise at most (audit AP-32).
 */
export declare function verifyOnChain(bundle: Bundle, opts: {
    rpc: Rpc;
    programId?: string;
    domain?: string;
    reveal?: Reveal;
}): Promise<ChainResult>;
