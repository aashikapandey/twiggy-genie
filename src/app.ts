/**
 * THE FRONT DOOR
 * Every request enters here and is sent to the right place:
 *   /mcp            outside assistants such as Claude, and Genie itself
 *   /api/...        the website's buttons and chat
 *   anything else   the web page
 */
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import express, { type NextFunction, type Request, type Response } from "express";
import helmet from "helmet";
import { config } from "./config.js";
import type { Db } from "./db/index.js";
import { TwiggyError } from "./domain/errors.js";
import { byToken, limiter } from "./http/limits.js";
import { apiRoutes } from "./http/routes.js";
import { mcpHandler } from "./mcp/http.js";

export function buildApp(db: Db) {
  const app = express();
  // Render puts other machines in front of us. This finds the visitor's real address.
  app.set("trust proxy", config.trustProxy);
  app.disable("x-powered-by");
  // Standard security headers. Only our own scripts may run on the page.
  app.use(helmet({
    contentSecurityPolicy: { directives: { defaultSrc: ["'self'"], styleSrc: ["'self'", "'unsafe-inline'"], imgSrc: ["'self'", "data:"], connectSrc: ["'self'"], upgradeInsecureRequests: null } },
  }));
  // Read JSON input, up to 200 KB.
  app.use(express.json({ limit: "200kb" }));

  // Health check. Render opens this to see if the app is alive.
  app.get("/healthz", async (_req, res) => {
    const [row] = await db.query("SELECT (SELECT count(*)::int FROM restaurants) AS restaurants, (SELECT count(*)::int FROM dishes) AS dishes");
    res.json({ ok: true, ...row });
  });
  // Browser-based MCP clients live on other sites. Safe to open up: these two paths use bearer tokens and ignore cookies.
  app.use(["/mcp", "/api/eval/token"], (req, res, next) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type, Accept, Mcp-Session-Id, Mcp-Protocol-Version, Last-Event-ID");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
    res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
    if (req.method === "OPTIONS") return void res.status(204).end();
    next();
  });
  // The MCP server: at most 600 calls a minute for each token.
  app.all("/mcp", limiter(600, byToken), mcpHandler(db));
  // The website's API.
  app.use("/api", apiRoutes(db));
  app.use("/api", () => { throw new TwiggyError("NOT_FOUND", "No such endpoint"); });

  // The website. Every other address opens the same page.
  const web = resolve("web/dist");
  if (existsSync(web)) {
    app.use(express.static(web, { index: false, maxAge: "1h" }));
    app.get(/^\/(?!api|mcp).*/, (_req, res) => { res.setHeader("Cache-Control", "no-cache"); res.sendFile(resolve(web, "index.html")); });
  }

  // All errors end here. A broken rule gives a clear message.
  // A real bug is logged for us, and the user sees nothing internal.
  app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) return void res.end();
    if (err instanceof TwiggyError) return void res.status(err.status).json(err.toJSON());
    if (err?.type === "entity.parse.failed") return void res.status(400).json({ ok: false, code: "VALIDATION", message: "The request body is not valid JSON" });
    if (err?.type === "entity.too.large") return void res.status(413).json({ ok: false, code: "VALIDATION", message: "The request body is too large" });
    console.error("[http]", err);
    res.status(500).json({ ok: false, code: "INTERNAL", message: "Something went wrong on our side" });
  });
  return app;
}
