/**
 * On-chain half (CONTRACT §1–§2): PDAs, tab instructions built from the program's IDL, and chain checks of a receipt (registered grade,
 * notary status, batch root in the BatchLog ring, witness count). Reads use getAccountInfo only (no account scans, Agave 5.0 safe).
 * Instructions come back as plain `{ programId, keys, data }`; wrap them with web3.js `new TransactionInstruction(...)` or kit.
 */
import { APOSTILLE_IDL } from "./idl/index.js";
import { decodeAccount, encodeInstruction, type Idl } from "./borsh.js";
import { findProgramAddress } from "./pda.js";
import { encodeBase58, toAddress, toAddressBytes, type AddressLike } from "./base58.js";
import { fromBase64, toHex, u64le } from "./bytes.js";
import { GRADES, decodeSig, reserveMessage, type DomainLike, type Grade } from "./receipt.js";
import type { PqVerify } from "./pq.js";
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

export const VERIFY_RESULT_VERSION = 2;
export const VERIFY_RESULT_LEN = 401;
export const NOTARY_STATUS_VERSION = 1;
export const NOTARY_STATUS_LEN = 79;
const U64_MAX = (1n << 64n) - 1n;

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
export function decodeVerifyResult(data: Uint8Array): VerifyResultV2 {
  if (data.length < 1) throw new Error("verify result: empty return data");
  if (data[0] !== VERIFY_RESULT_VERSION) throw new Error(`verify result: version ${data[0]}, this SDK reads ${VERIFY_RESULT_VERSION}`);
  if (data.length < VERIFY_RESULT_LEN) throw new Error(`verify result: ${data.length} bytes, version 2 is ${VERIFY_RESULT_LEN}`);
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const h = (o: number) => toHex(data.subarray(o, o + 32));
  const k = (o: number) => encodeBase58(data.subarray(o, o + 32));
  const u64 = (o: number) => dv.getBigUint64(o, true);
  const n = data[162];
  if (n > 16) throw new Error("verify result: signers_n above 16");
  const fault = u64(70);
  return {
    version: 2,
    leaf: h(1),
    grade: (GRADES[data[33]] as Grade | undefined) ?? "unknown",
    notary: k(34),
    notary_index: dv.getUint16(66, true),
    notary_status: NOTARY_STATUS[data[68]] ?? "unknown",
    notary_faulted: data[69] !== 0,
    notary_fault_seq: fault === U64_MAX ? null : fault.toString(),
    batch_seq: u64(78).toString(),
    leaf_index: dv.getUint32(86, true),
    batch_size: dv.getUint32(90, true),
    after_slot: u64(94).toString(),
    before_slot: u64(102).toString(),
    via_epoch: data[110] !== 0,
    witnesses: data[111],
    witnessed: data[112] !== 0,
    witness_budget: u64(113).toString(),
    signers_hash: h(121),
    signers_bond: u64(153).toString(),
    signers_known: data[161] !== 0,
    signers: Array.from({ length: n }, (_, i) => dv.getUint32(163 + 4 * i, true)),
    provider_id: dv.getUint16(227, true),
    endpoint_id: dv.getUint16(229, true),
    model_requested_hash: h(231),
    model_reported_hash: h(263),
    request_commit: h(295),
    response_commit: h(327),
    usage_in: dv.getUint32(359, true),
    usage_out: dv.getUint32(363, true),
    tab: k(367),
    flags: dv.getUint16(399, true),
  };
}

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
const FAULT_KINDS = ["none", "omission", "late", "equivocation"] as const;

export function decodeNotaryStatus(data: Uint8Array): NotaryStatusV1 {
  if (data.length < 1) throw new Error("notary status: empty return data");
  if (data[0] !== NOTARY_STATUS_VERSION) throw new Error(`notary status: version ${data[0]}, this SDK reads ${NOTARY_STATUS_VERSION}`);
  if (data.length < NOTARY_STATUS_LEN) throw new Error(`notary status: ${data.length} bytes, version 1 is ${NOTARY_STATUS_LEN}`);
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const u64 = (o: number) => dv.getBigUint64(o, true);
  const fault = u64(38);
  return {
    version: 1,
    notary: encodeBase58(data.subarray(1, 33)),
    index: dv.getUint16(33, true),
    grade: (GRADES[data[35]] as Grade | undefined) ?? "unknown",
    status: NOTARY_STATUS[data[36]] ?? "unknown",
    faulted: data[37] !== 0,
    fault_seq: fault === U64_MAX ? null : fault.toString(),
    fault_slot: u64(46).toString(),
    fault_kind: FAULT_KINDS[data[54]] ?? "unknown",
    next_seq: u64(55).toString(),
    activated_slot: u64(63).toString(),
    retired_slot: u64(71).toString(),
  };
}

/** The read-only `notary_status` instruction (one account: the Notary PDA). Simulate it, or CPI it and read the return data. */
export async function notaryStatusIx(a: { notary: AddressLike; programId?: string }) {
  const programId = a.programId ?? PROGRAM_ID;
  const [notary] = await notaryAddress(a.notary, programId);
  return ix("notary_status", { notary }, {}, programId);
}

/**
 * Read a simulated instruction's return data: `simulateTransaction` result → bytes, only when the program that set it is Apostille
 * (the same rule a CPI consumer follows with get_return_data).
 */
export function returnDataOf(simulation: any, programId: string = PROGRAM_ID): Uint8Array {
  const rd = simulation?.value?.returnData ?? simulation?.returnData;
  if (!rd) throw new Error("no return data in the simulation result");
  if (rd.programId !== programId) throw new Error(`return data is from ${rd.programId}, not the Apostille program`);
  return fromBase64(Array.isArray(rd.data) ? rd.data[0] : rd.data);
}

// ---- reservations (audit2 A2-04/A2-16): each notary admits calls only up to what it reserved of the tab's deposit
export const ED25519_PROGRAM_ID = "Ed25519SigVerify111111111111111111111111111";
export const INSTRUCTIONS_SYSVAR_ID = "Sysvar1nstructions1111111111111111111111111";

/**
 * The Ed25519 precompile instruction in the one layout the program accepts (the layout of web3.js
 * `Ed25519Program.createInstructionWithPublicKey`): one signature, every instruction index 0xFFFF, key at 16, signature at 48,
 * message at 112, nothing after the message. It goes right before the instruction that checks it.
 */
export function ed25519Ix(publicKey: AddressLike, message: Uint8Array, signature: Uint8Array | string): Instruction {
  const sig = typeof signature === "string" ? decodeSig(signature) : signature;
  if (sig.length !== 64) throw new Error("a signature is 64 bytes");
  if (message.length > 0xffff) throw new Error("message too long");
  const data = new Uint8Array(112 + message.length);
  const dv = new DataView(data.buffer);
  data[0] = 1; // one signature; data[1] = padding 0
  dv.setUint16(2, 48, true); // signature offset
  dv.setUint16(4, 0xffff, true);
  dv.setUint16(6, 16, true); // public key offset
  dv.setUint16(8, 0xffff, true);
  dv.setUint16(10, 112, true); // message offset
  dv.setUint16(12, message.length, true);
  dv.setUint16(14, 0xffff, true);
  data.set(toAddressBytes(publicKey), 16);
  data.set(sig, 48);
  data.set(message, 112);
  return { programId: ED25519_PROGRAM_ID, keys: [], data };
}

/**
 * `reserve`: any payer submits the notary's signed cumulative reservation of a tab's deposit. Returns the two instructions in order
 * (the Ed25519 check, then `reserve`); keep them adjacent. `generation` is Tab.opened_slot, `reserved` is cumulative lamports.
 * The gateway hands out the signature with its meter; this builder never signs.
 */
export async function reserveIxs(a: { notary: AddressLike; tab: AddressLike; generation: bigint | number | string; reserved: bigint | number | string; signature: Uint8Array | string; domain: DomainLike; programId?: string }): Promise<Instruction[]> {
  const programId = a.programId ?? PROGRAM_ID;
  const [config] = await configAddress(programId);
  const [notary] = await notaryAddress(a.notary, programId);
  const msg = reserveMessage(programId, a.domain, a.tab, a.generation, a.reserved);
  return [ed25519Ix(a.notary, msg, a.signature), ix("reserve", { config, notary, tab: a.tab, instructions: INSTRUCTIONS_SYSVAR_ID }, { reserved: BigInt(a.reserved) }, programId)];
}

/** `free_meter` (permissionless, A2-05): frees a tab's meter slot held by a faulted notary, or a retired one after its settle window. */
export async function freeMeterIx(a: { notary: AddressLike; tab: AddressLike; programId?: string }) {
  const programId = a.programId ?? PROGRAM_ID;
  const [config] = await configAddress(programId);
  const [notary] = await notaryAddress(a.notary, programId);
  return ix("free_meter", { config, notary, tab: a.tab }, {}, programId);
}

/**
 * A tab's money at a glance, from a decoded Tab account (readTab): what is left, what each notary holds reserved, and what no
 * notary holds yet (the most a new reservation can take). Meter.notary is the notary's index + 1; 0 marks a free slot.
 */
export function tabReserves(tab: Record<string, any>) {
  const left = BigInt(tab.deposit) - BigInt(tab.settled);
  const meters = (tab.meters as any[])
    .filter((m) => Number(m.notary) !== 0)
    .map((m) => {
      const reserved = BigInt(m.reserved), charged = BigInt(m.charged);
      return { notary_index: Number(m.notary) - 1, reserved: reserved.toString(), charged: charged.toString(), unspent: (reserved > charged ? reserved - charged : 0n).toString(), paid_calls: BigInt(m.paid).toString(), exempt_calls: BigInt(m.exempt).toString() };
    });
  const held = meters.reduce((a, m) => a + BigInt(m.unspent), 0n);
  return { remaining: left.toString(), held: held.toString(), unreserved: (left > held ? left - held : 0n).toString(), free_slots: (tab.meters as any[]).length - meters.length, meters };
}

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
export async function verifyOnChain(bundle: Bundle, opts: { rpc: Rpc; programId?: string; domain?: string; reveal?: Reveal; pqKey?: Uint8Array | string; pqVerify?: PqVerify }): Promise<ChainResult> {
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
  const offline = await verifyBundle(bundle, { programId, domain: chainDomain ?? opts.domain, reveal: opts.reveal, pqKey: opts.pqKey, pqVerify: opts.pqVerify, expectRoot: entry?.root, ...(registered && registered !== ("unknown" as string) ? { registeredGrade: registered as Grade } : {}) });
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
      notary_index: notary ? Number(notary.index) : null,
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
