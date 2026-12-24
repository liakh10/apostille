import { type AddressLike } from "./base58.js";
import { type DomainLike, type Grade } from "./receipt.js";
import type { PqVerify } from "./pq.js";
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
export declare const VERIFY_RESULT_VERSION = 2;
export declare const VERIFY_RESULT_LEN = 401;
export declare const NOTARY_STATUS_VERSION = 1;
export declare const NOTARY_STATUS_LEN = 79;
/** What `verify` returns (the stable external interface, CONTRACT §3; VerifyResult version 2, 401 bytes, fixed offsets). */
export interface VerifyResultV2 {
    version: 2;
    leaf: string;
    grade: Grade | "unknown";
    notary: string;
    notary_index: number;
    notary_status: (typeof NOTARY_STATUS)[number] | "unknown";
    notary_faulted: boolean;
    /** null when the notary is not faulted (u64::MAX on the wire) */
    notary_fault_seq: string | null;
    batch_seq: string;
    leaf_index: number;
    batch_size: number;
    after_slot: string;
    before_slot: string;
    via_epoch: boolean;
    witnesses: number;
    witnessed: boolean;
    witness_budget: string;
    signers_hash: string;
    signers_bond: string;
    signers_known: boolean;
    /** witness indexes of the cosigners (signers[..signers_n] on the wire) */
    signers: number[];
    provider_id: number;
    endpoint_id: number;
    model_requested_hash: string;
    model_reported_hash: string;
    request_commit: string;
    response_commit: string;
    usage_in: number;
    usage_out: number;
    tab: string;
    flags: number;
}
/**
 * Decode `verify`'s return data (e.g. simulateTransaction's returnData, after checking its programId is Apostille's).
 * Fixed offsets as in program/test/vectors.json `interface.verify_result`: version must be 2, at least 401 bytes; bytes after
 * 401 are fields of a later version and are ignored (new fields only ever come at the end).
 */
export declare function decodeVerifyResult(data: Uint8Array): VerifyResultV2;
/** What the read-only `notary_status` instruction returns (NotaryStatus version 1, 79 bytes, fixed offsets). */
export interface NotaryStatusV1 {
    version: 1;
    notary: string;
    index: number;
    grade: Grade | "unknown";
    status: (typeof NOTARY_STATUS)[number] | "unknown";
    faulted: boolean;
    /** null when not faulted (u64::MAX on the wire) */
    fault_seq: string | null;
    fault_slot: string;
    fault_kind: "none" | "omission" | "late" | "equivocation" | "unknown";
    next_seq: string;
    activated_slot: string;
    retired_slot: string;
}
export declare function decodeNotaryStatus(data: Uint8Array): NotaryStatusV1;
/** The read-only `notary_status` instruction (one account: the Notary PDA). Simulate it, or CPI it and read the return data. */
export declare function notaryStatusIx(a: {
    notary: AddressLike;
    programId?: string;
}): Promise<Instruction>;
/**
 * Read a simulated instruction's return data: `simulateTransaction` result → bytes, only when the program that set it is Apostille
 * (the same rule a CPI consumer follows with get_return_data).
 */
export declare function returnDataOf(simulation: any, programId?: string): Uint8Array;
export declare const ED25519_PROGRAM_ID = "Ed25519SigVerify111111111111111111111111111";
export declare const INSTRUCTIONS_SYSVAR_ID = "Sysvar1nstructions1111111111111111111111111";
/**
 * The Ed25519 precompile instruction in the one layout the program accepts (the layout of web3.js
 * `Ed25519Program.createInstructionWithPublicKey`): one signature, every instruction index 0xFFFF, key at 16, signature at 48,
 * message at 112, nothing after the message. It goes right before the instruction that checks it.
 */
export declare function ed25519Ix(publicKey: AddressLike, message: Uint8Array, signature: Uint8Array | string): Instruction;
/**
 * `reserve`: any payer submits the notary's signed cumulative reservation of a tab's deposit. Returns the two instructions in order
 * (the Ed25519 check, then `reserve`); keep them adjacent. `generation` is Tab.opened_slot, `reserved` is cumulative lamports.
 * The gateway hands out the signature with its meter; this builder never signs.
 */
export declare function reserveIxs(a: {
    notary: AddressLike;
    tab: AddressLike;
    generation: bigint | number | string;
    reserved: bigint | number | string;
    signature: Uint8Array | string;
    domain: DomainLike;
    programId?: string;
}): Promise<Instruction[]>;
/** `free_meter` (permissionless, A2-05): frees a tab's meter slot held by a faulted notary, or a retired one after its settle window. */
export declare function freeMeterIx(a: {
    notary: AddressLike;
    tab: AddressLike;
    programId?: string;
}): Promise<Instruction>;
/**
 * A tab's money at a glance, from a decoded Tab account (readTab): what is left, what each notary holds reserved, and what no
 * notary holds yet (the most a new reservation can take). Meter.notary is the notary's index + 1; 0 marks a free slot.
 */
export declare function tabReserves(tab: Record<string, any>): {
    remaining: string;
    held: string;
    unreserved: string;
    free_slots: number;
    meters: {
        notary_index: number;
        reserved: string;
        charged: string;
        unspent: string;
        paid_calls: string;
        exempt_calls: string;
    }[];
};
export interface ChainResult extends VerifyResult {
    chain: {
        notary_status: string | null;
        notary_index: number | null;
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
    pqKey?: Uint8Array | string;
    pqVerify?: PqVerify;
}): Promise<ChainResult>;
