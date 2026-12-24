// Node http adapter for the /v1 router: used by the Vercel function (index.js) and the local server (serve.mjs).
import fs from "node:fs";
import { handleV1 } from "./_core.js";

const OPENAPI = JSON.parse(fs.readFileSync(new URL("./openapi.json", import.meta.url), "utf8"));
const MAX_BODY = 16 * 1024; // a post-quantum signature alone is 10.5 KB of base64

async function readBody(req) {
  if (req.body !== undefined && req.body !== null) return typeof req.body === "string" ? JSON.parse(req.body) : Buffer.isBuffer(req.body) ? JSON.parse(req.body.toString("utf8")) : req.body;
  const chunks = [];
  let n = 0;
  for await (const c of req) {
    n += c.length;
    if (n > MAX_BODY) throw Object.assign(new Error("too large"), { tooLarge: true });
    chunks.push(c);
  }
  const s = Buffer.concat(chunks).toString("utf8");
  return s ? JSON.parse(s) : {};
}

/** Serve one request. `pathOverride` lets a rewrite pass the /v1 path in a query param. */
export async function serveV1(req, res, source, pathOverride) {
  const url = new URL(req.url, "http://local");
  const query = Object.fromEntries(url.searchParams);
  let path = pathOverride ?? url.pathname;
  if (pathOverride !== undefined) delete query.p;
  let body;
  if (req.method === "POST") {
    try {
      body = await readBody(req);
    } catch (e) {
      res.statusCode = e?.tooLarge ? 413 : 400;
      res.setHeader("content-type", "application/json");
      return res.end(JSON.stringify({ error: { code: e?.tooLarge ? "too_large" : "bad_json", message: e?.tooLarge ? "body too large" : "body is not JSON" } }));
    }
  }
  const out = await handleV1({ method: req.method, path, query, headers: req.headers, body, source, openapi: OPENAPI });
  res.statusCode = out.status;
  for (const [k, v] of Object.entries(out.headers)) res.setHeader(k, v);
  res.end(req.method === "HEAD" ? "" : out.body);
}
