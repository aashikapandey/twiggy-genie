/**
 * THE /mcp ADDRESS
 * Claude, Cursor and Genie all connect here. For every call:
 *   1. the token tells us who the user is
 *   2. small slips in the input are tidied
 *   3. a tool server is made for that one user, runs the tool, and is thrown away
 */
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { Request, Response } from "express";
import type { Db } from "../db/index.js";
import { parseDiet } from "../domain/diet.js";
import { userFromToken } from "../services/users.js";
import { buildMcpServer } from "./server.js";

/** Small mercy for clients that write confirmationId or qty, or send "2" as text. Values are never changed otherwise. */
const ALIASES: Record<string, string> = { item_id: "dish_id", qty: "quantity", count: "quantity", restaurant: "restaurant_id", confirmation: "confirmation_id", order: "order_id", allergens: "exclude_allergens", max_eta: "max_eta_minutes", q: "query" };
const NUMERIC = new Set(["quantity", "max_price", "max_eta_minutes", "min_rating", "min_spice", "max_spice", "limit", "max_total"]);

// "dishId" becomes "dish_id", "qty" becomes "quantity", and "2" becomes 2.
export function tidyArguments(args: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [raw, value] of Object.entries(args)) {
    if (value === null) continue;
    const snake = raw.replace(/([a-z])([A-Z])/g, "$1_$2").toLowerCase();
    const key = ALIASES[snake] ?? snake;
    if (key in out) continue;
    if ((key === "exclude_allergens" || key === "exclude_words") && typeof value === "string") { out[key] = value.split(/[,;|]/).map((v) => v.trim()).filter(Boolean); continue; }
    if (key === "diet") { out[key] = parseDiet(value) ?? value; continue; }
    out[key] = NUMERIC.has(key) && typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value)) ? Number(value) : value;
  }
  return out;
}

// An error in the format MCP clients expect.
const rpcError = (res: Response, status: number, code: number, message: string) => res.status(status).json({ jsonrpc: "2.0", error: { code, message }, id: null });

/** Streamable HTTP endpoint. Stateless: each POST carries its own bearer token, so any instance can answer it. */
export const mcpHandler = (db: Db) => async (req: Request, res: Response): Promise<void> => {
  // 1. Who is calling?
  const token = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? "")?.[1];
  const user = token ? await userFromToken(db, token, ["mcp", "eval", "agent"]) : null;
  if (!user) {
    res.setHeader("WWW-Authenticate", 'Bearer realm="twiggy", error="invalid_token"');
    rpcError(res, 401, -32001, "Send a valid Twiggy token: Authorization: Bearer <token>");
    return;
  }
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    rpcError(res, 405, -32000, "This MCP server is stateless. Use POST.");
    return;
  }
  // Streamable HTTP clients must accept both types. Simple scripts often send less, and we always answer in JSON anyway.
  const accept = "application/json, text/event-stream";
  req.headers.accept = accept;
  const at = req.rawHeaders.findIndex((h, i) => i % 2 === 0 && h.toLowerCase() === "accept");
  if (at < 0) req.rawHeaders.push("Accept", accept); else req.rawHeaders[at + 1] = accept;
  // 2. Tidy the input.
  for (const msg of Array.isArray(req.body) ? req.body : [req.body]) {
    if (msg?.method === "tools/call" && msg.params?.arguments && typeof msg.params.arguments === "object") msg.params.arguments = tidyArguments(msg.params.arguments);
  }
  // 3. A server that knows only this user, used for this one call.
  const server = buildMcpServer(db, user);
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on("close", () => { void transport.close(); void server.close(); });
  await server.connect(transport);
  await transport.handleRequest(req, res, req.body);
};
