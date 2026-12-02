#!/usr/bin/env node
// Local API server: node api/v1/serve.mjs [--port 5892]. Reads log/.data and indexer/.data/state.json (env overrides in _source.js).
// Mount point for others: import { serveV1 } from "./_http.js" and route /v1/* to it.
import http from "node:http";
import { serveV1 } from "./_http.js";
import { sourceFromEnv } from "./_source.js";

const arg = (n, d) => {
  const i = process.argv.indexOf(n);
  return i > 0 ? process.argv[i + 1] : d;
};
const port = Number(arg("--port", process.env.APOSTILLE_API_PORT || 5892));
const source = sourceFromEnv(process.env);
http
  .createServer((req, res) => {
    if (req.url.startsWith("/v1")) return serveV1(req, res, source);
    res.statusCode = 404;
    res.end("not found");
  })
  .listen(port, "127.0.0.1", () => process.stdout.write(`apostille api on http://127.0.0.1:${port}/v1\n`));
