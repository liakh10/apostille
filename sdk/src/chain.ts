/**
 * On-chain half (CONTRACT §1–§2): PDAs, tab instructions built from the program's IDL, and chain checks of a receipt (registered grade,
 * notary status, batch root in the BatchLog ring, witness count). Reads use getAccountInfo only (no account scans, Agave 5.0 safe).
 * Instructions come back as plain `{ programId, keys, data }`; wrap them with web3.js `new TransactionInstruction(...)` or kit.
 */
import { APOSTILLE_IDL } from "./idl/index.js";
import { decodeAccount, encodeInstruction, type Idl } from "./borsh.js";
import * as BorshNS from "./borsh.js";
import { findProgramAddress } from "./pda.js";
import { encodeBase58, toAddress, toAddressBytes, type AddressLike } from "./base58.js";
import { fromBase64, toHex, u64le } from "./bytes.js";
import { GRADES, type Grade } from "./receipt.js";
import { verifyBundle, type Bundle, type VerifyResult, type Reveal } from "./verify.js";

const IDL = APOSTILLE_IDL as unknown as Idl;
export const PROGRAM_ID: string = IDL.address;
export const SYSTEM_PROGRAM_ID = "11111111111111111111111111111111";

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

const enc = new TextEncoder();
export const configAddress = (programId: AddressLike = PROGRAM_ID) => findProgramAddress([enc.encode("config")], programId);
export const tabAddress = (owner: AddressLike, id: bigint | number, programId: AddressLike = PROGRAM_ID) => findProgramAddress([enc.encode("tab"), toAddressBytes(owner), u64le(BigInt(id))], programId);
export const holderAddress = (owner: AddressLike, programId: AddressLike = PROGRAM_ID) => findProgramAddress([enc.encode("holder"), toAddressBytes(owner)], programId);
export const notaryAddress = (notaryKey: AddressLike, programId: AddressLike = PROGRAM_ID) => findProgramAddress([enc.encode("notary"), toAddressBytes(notaryKey)], programId);
export const epochAddress = (notaryKey: AddressLike, n: bigint | number, programId: AddressLike = PROGRAM_ID) => findProgramAddress([enc.encode("epoch"), toAddressBytes(notaryKey), u64le(BigInt(n))], programId);

function ix(name: string, accounts: Record<string, AddressLike>, args: Record<string, unknown>, programId: string): Instruction {
  const def = IDL.instructions.find((x) => x.name === name);
  if (!def) throw new Error(`IDL has no instruction ${name}`);
  const keys = def.accounts.map((a: any) => {
    const v = accounts[a.name] ?? a.address;
    if (!v) throw new Error(`${name}: missing account ${a.name}`);
    return { pubkey: toAddress(v), isSigner: !!a.signer, isWritable: !!a.writable };
  });
  return { programId, keys, data: encodeInstruction(IDL, name, args) };
}

const hash32 = (h: string | Uint8Array) => (typeof h === "string" ? Uint8Array.from(h.match(/../g)!.map((x) => parseInt(x, 16))) : h);

/** Open a tab: deposit lamports, register sha256(session pubkey) (see token.ts sessionKeyHash), a daily cap and the least notary grade. */
export async function openTabIx(a: { owner: AddressLike; id: bigint | number; depositLamports: bigint | number; sessionKeyHash: string | Uint8Array; dailyCapLamports: bigint | number; minGrade?: Grade; programId?: string }) {
  const programId = a.programId ?? PROGRAM_ID;
  const [config] = await configAddress(programId);
  const [tab] = await tabAddress(a.owner, a.id, programId);
  const minGrade = GRADES.indexOf(a.minGrade ?? "B");
  return { tab, ix: ix("open_tab", { owner: a.owner, config, tab, system_program: SYSTEM_PROGRAM_ID }, { id: BigInt(a.id), deposit: BigInt(a.depositLamports), session_key_hash: hash32(a.sessionKeyHash), daily_cap: BigInt(a.dailyCapLamports), min_grade: minGrade }, programId) };
}

export async function topUpIx(a: { owner: AddressLike; id: bigint | number; lamports: bigint | number; programId?: string }) {
  const programId = a.programId ?? PROGRAM_ID;
  const [config] = await configAddress(programId);
  const [tab] = await tabAddress(a.owner, a.id, programId);
  return ix("top_up", { owner: a.owner, config, tab, system_program: SYSTEM_PROGRAM_ID }, { amount: BigInt(a.lamports) }, programId);
}

/** Rotate the session key (new tokens; old ones stop working) or change the daily cap. */
export async function setTabIx(a: { owner: AddressLike; id: bigint | number; sessionKeyHash: string | Uint8Array; dailyCapLamports: bigint | number; programId?: string }) {
  const programId = a.programId ?? PROGRAM_ID;
  const [config] = await configAddress(programId);
  const [tab] = await tabAddress(a.owner, a.id, programId);
  return ix("set_tab", { owner: a.owner, config, tab }, { session_key_hash: hash32(a.sessionKeyHash), daily_cap: BigInt(a.dailyCapLamports) }, programId);
}

/**
 * Holder exemption: pass the owner's $APOSTILLE token account explicitly (no scans). The program requires the tab owner to sign
 * (audit2 A2-03): the IDL's `payer` account IS the owner, so `payer` defaults to `owner` and any other payer is refused here.
 */
export async function refreshExemptIx(a: { owner: AddressLike; id: bigint | number; tokenAccount: AddressLike; payer?: AddressLike; programId?: string }) {
  if (a.payer !== undefined && toAddress(a.payer) !== toAddress(a.owner)) throw new Error("refresh_exempt: the tab owner signs and pays (A2-03); a separate payer always fails on chain");
  const programId = a.programId ?? PROGRAM_ID;
  const [config] = await configAddress(programId);
  const [tab] = await tabAddress(a.owner, a.id, programId);
  const [holder] = await holderAddress(a.owner, programId);
  return ix("refresh_exempt", { payer: a.owner, config, tab, holder, token_account: a.tokenAccount, system_program: SYSTEM_PROGRAM_ID }, {}, programId);
}

export async function requestCloseIx(a: { owner: AddressLike; id: bigint | number; programId?: string }) {
  const programId = a.programId ?? PROGRAM_ID;
  const [config] = await configAddress(programId);
  const [tab] = await tabAddress(a.owner, a.id, programId);
  return ix("request_close", { owner: a.owner, config, tab }, {}, programId);
}

/** After close_delay: anyone may close; the remainder goes to the owner. */
export async function closeTabIx(a: { owner: AddressLike; id: bigint | number; programId?: string }) {
  const programId = a.programId ?? PROGRAM_ID;
  const [config] = await configAddress(programId);
  const [tab] = await tabAddress(a.owner, a.id, programId);
  return ix("close_tab", { config, tab, owner: a.owner }, {}, programId);
}

/** The accounts and data for `verify` (to simulate, or to see what a CPI consumer passes). */
export async function verifyIx(a: { notary: AddressLike; batchLog: AddressLike; receipt: Uint8Array; proof: (string | Uint8Array)[]; epoch?: AddressLike; epochProof?: unknown; programId?: string }) {
  const programId = a.programId ?? PROGRAM_ID;
  const [config] = await configAddress(programId);
  const [notary] = await notaryAddress(a.notary, programId);
  const acc: Record<string, AddressLike> = { config, notary, batch_log: a.batchLog };
  const i = ix("verify", { ...acc, epoch: a.epoch ?? programId }, { receipt: a.receipt, proof: a.proof.map(hash32), epoch_proof: a.epochProof ?? null }, programId);
  return i; // an absent optional account is passed as the program id (Anchor convention)
}

// ---- reads
export type Rpc = (method: string, params: unknown[]) => Promise<any>;
export function httpRpc(url: string, f: typeof fetch = fetch): Rpc {
  let id = 0;
  return async (method, params) => {
    const res = await f(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }) });
    const j: any = await res.json();
    if (j.error) throw new Error(`${method}: ${j.error.message}`);
    return j.result;
  };
}

async function account(rpc: Rpc, address: string): Promise<{ data: Uint8Array; owner: string; slot: number } | null> {
  const r = await rpc("getAccountInfo", [address, { encoding: "base64", commitment: "confirmed" }]);
  if (!r?.value) return null;
  return { data: fromBase64(r.value.data[0]), owner: r.value.owner, slot: r.context?.slot ?? 0 };
}

export const NOTARY_STATUS = ["proposed", "active", "retired", "faulted"] as const;

export async function readNotary(rpc: Rpc, notaryKey: AddressLike, programId: string = PROGRAM_ID) {
  const [addr] = await notaryAddress(notaryKey, programId);
  const a = await account(rpc, addr);
  if (!a || a.owner !== programId) return null;
  const n = decodeAccount(IDL, "Notary", a.data) as any;
  return { address: addr, ...n, grade_name: GRADES[n.grade] ?? "unknown", status_name: NOTARY_STATUS[n.status] ?? "unknown" };
}

export async function readConfig(rpc: Rpc, programId: string = PROGRAM_ID) {
  const [addr] = await configAddress(programId);
  const a = await account(rpc, addr);
  if (!a || a.owner !== programId) return null;
  return decodeAccount(IDL, "Config", a.data) as any;
}

export async function readTab(rpc: Rpc, tab: AddressLike, programId: string = PROGRAM_ID) {
  const a = await account(rpc, toAddress(tab));
  if (!a || a.owner !== programId) return null;
  return decodeAccount(IDL, "Tab", a.data) as any;
}

/** BatchLog ring entry size (program 67c97ae: 96 B with bond_sum @88). */
export const RING_ENTRY_LEN = 96;

/** A batch entry of a BatchLog ring (program log.rs): null when the ring no longer (or never) held `seq`. */
export function ringEntry(data: Uint8Array, seq: bigint | number) {
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const ring = dv.getUint32(40, true);
  if (!ring) return null;
  const at = 8 + 64 + Number(BigInt(seq) % BigInt(ring)) * RING_ENTRY_LEN;
  if (at + RING_ENTRY_LEN > data.length) return null;
  const e = {
    seq: dv.getBigUint64(at, true),
    root: toHex(data.subarray(at + 8, at + 40)),
    size: dv.getUint32(at + 40, true),
    cosigns: data[at + 44],
    posted: data[at + 45] === 1,
    posted_slot: dv.getBigUint64(at + 48, true).toString(),
    signers_hash: toHex(data.subarray(at + 56, at + 88)),
    bond_sum: dv.getBigUint64(at + 88, true).toString(),
  };
  return e.posted && e.seq === BigInt(seq) ? e : null;
}

/** Decode `verify`'s return data (VerifyResult, borsh) — e.g. from simulateTransaction's returnData. */
export function decodeVerifyResult(data: Uint8Array): Record<string, any> {
  const { Reader } = BorshNS;
  return new Reader(data).read(IDL, { defined: { name: "VerifyResult" } });
}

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
export async function verifyOnChain(bundle: Bundle, opts: { rpc: Rpc; programId?: string; domain?: string; reveal?: Reveal }): Promise<ChainResult> {
  const programId = opts.programId ?? bundle.program_id ?? PROGRAM_ID;
  const r = bundle.receipt;
  const notary = await readNotary(opts.rpc, r.notary, programId);
  let entry: ReturnType<typeof ringEntry> = null;
  if (notary) {
    const bl = await account(opts.rpc, encodeBase58(toAddressBytes(notary.batch_log)));
    if (bl && bl.owner === programId) entry = ringEntry(bl.data, BigInt(r.batch_seq));
  }
  // a batch that left the ring is anchored by its Epoch account's root
  let epochRoot: string | null = null;
  if (notary && !entry && bundle.epoch) {
    const [ea] = await epochAddress(r.notary, BigInt(bundle.epoch.n), programId);
    const e = await account(opts.rpc, ea);
    if (e && e.owner === programId) epochRoot = toHex(decodeAccount(IDL, "Epoch", e.data).root as Uint8Array);
  }
  const config = await readConfig(opts.rpc, programId);
  // the chain's own domain (Config.domain, A2-09) pins which cluster the promise and head must be bound to
  const chainDomain = config?.domain ? toHex(config.domain as Uint8Array) : undefined;
  const quorum = config?.params?.witness_quorum ?? null;
  const registered: Grade | "unknown" | null = notary ? ((GRADES[notary.grade] as Grade | undefined) ?? "unknown") : null;
  const offline = await verifyBundle(bundle, { programId, domain: chainDomain ?? opts.domain, reveal: opts.reveal, expectRoot: entry?.root, ...(registered && registered !== ("unknown" as string) ? { registeredGrade: registered as Grade } : {}) });
  const faulted = !!notary && notary.status === 3 && BigInt(r.batch_seq) >= BigInt(notary.fault_seq);
  const checks = [...offline.checks];
  checks.push({ name: "notary registered on chain", ok: !!notary && notary.status !== 0, detail: notary ? notary.status_name : "no Notary account" });
  if (faulted) checks.push({ name: "notary not faulted for this batch", ok: false, detail: `faulted from seq ${notary.fault_seq}` });
  // audit AP-32: "included" on chain means the root is on chain (ring entry or Epoch root); a signed head alone is only a promise
  let level = offline.level;
  if (entry) checks.push({ name: "batch root on chain", ok: entry.root === bundle.batch?.root, detail: `BatchLog ring, posted at slot ${entry.posted_slot}` });
  else if (epochRoot !== null) {
    const match = epochRoot === bundle.epoch?.root?.toLowerCase();
    checks.push({ name: "epoch root on chain", ok: match, detail: `Epoch ${bundle.epoch!.n}` });
    if (match && offline.level !== "epoch") level = "promised";
  } else {
    checks.push({ name: "batch root on chain", ok: true, detail: "not on chain (not posted yet, or left the ring without an epoch proof): valid as a promise only" });
    if (level === "included" || level === "epoch") level = "promised";
  }
  const ok = checks.every((c) => c.ok);
  return {
    ...offline,
    ok,
    level: ok ? level : "invalid",
    checks,
    chain: {
      notary_status: notary?.status_name ?? null,
      registered_grade: registered,
      batch_on_chain: !!entry,
      root_matches: entry ? entry.root === bundle.batch?.root : null,
      posted_slot: entry?.posted_slot ?? null,
      cosigns: entry?.cosigns ?? null,
      witnessed: entry && quorum !== null ? entry.cosigns >= quorum : null,
      signers_bond: entry?.bond_sum ?? null,
      faulted_for_this_batch: faulted,
    },
  };
}
