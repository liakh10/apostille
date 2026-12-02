// Vercel function for the public API: vercel.json rewrites /v1/:path* → /api/v1?p=:path*.
import { serveV1 } from "./_http.js";
import { sourceFromEnv } from "./_source.js";

let source = null;
export default function handler(req, res) {
  source ??= sourceFromEnv(process.env);
  const p = new URL(req.url, "http://local").searchParams.get("p") ?? "";
  return serveV1(req, res, source, `/v1/${p}`);
}
