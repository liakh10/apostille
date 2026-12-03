// A tiny lab for the reserve flow, shared by the sdk, cli and mcp tests: a stand-in gateway (402 tab_reserve until the notary's
// reservation "lands", GET /reserve signs the offer) and a stand-in chain RPC that takes a real wire transaction, checks it the way the
// program's `reserve` does (payer signature, the Ed25519 instruction right before `reserve`, the 131-byte message) and reports it.
import http from "node:http";
import * as sdk from "../dist/index.js";

export const PID = sdk.PROGRAM_ID;
export const DOMAIN = sdk.encodeBase58(new Uint8Array(32).fill(0xd0));
export const key = async (b) => {
  const seed = new Uint8Array(32).fill(b);
  return { seed, address: sdk.encodeBase58(await sdk.ed25519PublicKey(seed)) };
};

/** A stand-in gateway: 402 tab_reserve until `reserved` covers a call, GET /reserve signs the notary's cumulative reservation. */
export async function fakeGateway({ notary, tab, generation = 77n, step = 10_000_000n, lie = null }) {
  const state = { reserved: 0n, calls: 0, refused: 0, offers: 0, bodies: [], script: [], forced: 0 };
  const server = http.createServer(async (req, res) => {
    let body = "";
    for await (const c of req) body += c;
    const json = (status, o, h = {}) => { res.writeHead(status, { "content-type": "application/json", ...h }); res.end(JSON.stringify(o)); };
    if (req.url === "/reserve") {
      if (!req.headers["apostille-tab"]) return json(401, { error: { message: "apostille: GET /reserve needs the tab token", code: "tab_required" } }, { "apostille-error": "tab_required" });
      state.offers++;
      if (state.reserved > 0n) return json(200, { tab, notary: notary.address, needed: false, held: String(state.reserved), free: "0" });
      const reserved = state.reserved + step;
      const msg = sdk.reserveMessage(PID, DOMAIN, tab, generation, reserved);
      const o = { tab, notary: notary.address, needed: true, held: "0", free: "90000000", generation: String(generation), reserved: String(reserved), added: String(step), reserve_msg: sdk.toHex(msg), reserve_sig: sdk.toHex(await sdk.ed25519Sign(notary.seed, msg)) };
      return json(200, lie ? lie(o) : o);
    }
    state.bodies.push(body);
    // scripted refusals first: [{ status, code, retryAfter? }], one per request
    const forced = state.script.shift();
    if (forced) {
      state.forced++;
      return json(forced.status, { error: { message: `apostille: ${forced.code}`, type: "apostille_error", code: forced.code } }, { "apostille-error": forced.code, "apostille-sealed": "no", ...(forced.retryAfter ? { "retry-after": String(forced.retryAfter) } : {}) });
    }
    if (state.reserved === 0n) {
      state.refused++;
      return json(402, { type: "error", error: { type: "api_error", message: "apostille: this notary holds no unspent reservation on the tab" } }, { "apostille-error": "tab_reserve", "apostille-sealed": "no" });
    }
    state.calls++;
    json(200, { content: [{ type: "text", text: "ok" }] }, { "apostille-id": `id${state.calls}` });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${server.address().port}`, state, close: () => new Promise((r) => server.close(r)) };
}


const RESERVE_DISC = sdk.APOSTILLE_IDL.instructions.find((x) => x.name === "reserve").discriminator;

/** Parse a legacy wire transaction: { signatures, message, keys, instructions[{ programId, keys, data }] }. */
export function parseTransaction(wire) {
  let o = 0;
  const shortvec = () => {
    let n = 0, shift = 0;
    for (;;) {
      const b = wire[o++];
      n |= (b & 0x7f) << shift;
      if (!(b & 0x80)) return n;
      shift += 7;
    }
  };
  const nsig = shortvec();
  const signatures = Array.from({ length: nsig }, () => wire.subarray(o, (o += 64)));
  const message = wire.subarray(o);
  const header = [wire[o++], wire[o++], wire[o++]];
  const nkeys = shortvec();
  const keys = Array.from({ length: nkeys }, () => sdk.encodeBase58(wire.subarray(o, (o += 32))));
  const blockhash = sdk.encodeBase58(wire.subarray(o, (o += 32)));
  const nix = shortvec();
  const instructions = Array.from({ length: nix }, () => {
    const programId = keys[wire[o++]];
    const nk = shortvec();
    const ik = Array.from({ length: nk }, () => keys[wire[o++]]);
    const len = shortvec();
    return { programId, keys: ik, data: wire.subarray(o, (o += len)) };
  });
  if (o !== wire.length) throw new Error("trailing bytes in the transaction");
  return { signatures, message, header, keys, blockhash, instructions };
}

/** JSON-RPC stand-in: getLatestBlockhash, sendTransaction (checked, then onReserve), getSignatureStatuses, getAccountInfo (null). */
export async function fakeChainRpc({ onReserve = () => {}, programId = PID, domain = DOMAIN } = {}) {
  const state = { reserves: [], sent: 0 };
  const blockhash = sdk.encodeBase58(new Uint8Array(32).fill(3));
  const server = http.createServer(async (req, res) => {
    let body = "";
    for await (const c of req) body += c;
    const j = JSON.parse(body);
    const reply = (result, error) => { res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ jsonrpc: "2.0", id: j.id, ...(error ? { error } : { result }) })); };
    try {
      if (j.method === "getLatestBlockhash") return reply({ context: { slot: 1 }, value: { blockhash, lastValidBlockHeight: 100 } });
      if (j.method === "getSignatureStatuses") return reply({ context: { slot: 1 }, value: j.params[0].map(() => ({ confirmationStatus: "confirmed", err: null })) });
      if (j.method === "getAccountInfo") return reply({ context: { slot: 1 }, value: null });
      if (j.method === "sendTransaction") {
        const tx = parseTransaction(sdk.fromBase64(j.params[0]));
        const payer = tx.keys[0];
        if (tx.blockhash !== blockhash) throw new Error("blockhash not found");
        if (!(await sdk.ed25519Verify(sdk.decodeBase58(payer), tx.message, tx.signatures[0]))) throw new Error("payer signature invalid");
        const i = tx.instructions.findIndex((x) => x.programId === programId && RESERVE_DISC.every((b, k) => x.data[k] === b));
        if (i < 1) throw new Error("no reserve instruction after an Ed25519 instruction");
        const ed = tx.instructions[i - 1], rs = tx.instructions[i];
        // the program's ext::signed: exact layout, one signature, this-instruction indexes, the message it expects
        const head = [1, 0, 48, 0, 0xff, 0xff, 16, 0, 0xff, 0xff, 112, 0, 131, 0, 0xff, 0xff];
        if (ed.programId !== sdk.ED25519_PROGRAM_ID || ed.data.length !== 243 || !head.every((b, k) => ed.data[k] === b)) throw new Error("Ed25519 instruction layout refused");
        const notary = sdk.encodeBase58(ed.data.subarray(16, 48));
        const msg = ed.data.subarray(112);
        if (!(await sdk.ed25519Verify(ed.data.subarray(16, 48), msg, ed.data.subarray(48, 112)))) throw new Error("precompile: signature invalid");
        const reserved = new DataView(rs.data.buffer, rs.data.byteOffset).getBigUint64(8, true);
        const tab = rs.keys[2];
        const [notaryPda] = await sdk.notaryAddress(notary, programId);
        if (rs.keys[1] !== notaryPda || rs.keys[3] !== sdk.INSTRUCTIONS_SYSVAR_ID) throw new Error("reserve accounts refused");
        const generation = new DataView(msg.buffer, msg.byteOffset).getBigUint64(19 + 96, true);
        if (sdk.toHex(msg) !== sdk.toHex(sdk.reserveMessage(programId, domain, tab, generation, reserved))) throw new Error("BadSignedMessage");
        state.sent++;
        state.reserves.push({ payer, notary, tab, reserved, generation });
        await onReserve({ payer, notary, tab, reserved, generation });
        return reply(sdk.encodeBase58(tx.signatures[0]));
      }
      reply(null, { code: -32601, message: `method ${j.method} not in the lab chain` });
    } catch (e) {
      reply(null, { code: -32002, message: e.message });
    }
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${server.address().port}`, state, close: () => new Promise((r) => server.close(r)) };
}
