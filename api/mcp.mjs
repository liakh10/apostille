// Hosted Apostille MCP (Streamable HTTP, stateless) at /mcp. Read tools only: the hosted server holds no provider keys and no tab,
// so seal_call and register_feed are not listed here (run the local server for those: npx github:liakh10/apostille mcp).
import { mcpHttp } from "../mcp/http.js";
import { localBackend } from "../mcp/core.js";
import { sourceFromEnv } from "./v1/_source.js";

let backendP = null;
export default async function handler(req, res) {
  backendP ??= localBackend(sourceFromEnv(process.env), { site: process.env.APOSTILLE_SITE || null, programId: process.env.APOSTILLE_PROGRAM_ID || null });
  return mcpHttp(req, res, await backendP);
}
