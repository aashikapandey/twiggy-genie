/**
 * SPEED LIMITS
 * Stops one visitor from flooding the server.
 */
import { createHash } from "node:crypto";
import type { Request } from "express";
import { ipKeyGenerator, rateLimit } from "express-rate-limit";
import { config } from "../config.js";

// Normal case: count requests by internet address.
const byIp = (req: Request): string => ipKeyGenerator(req.ip ?? "unknown");
/**
 * Counts per token, not per address. Genie calls /mcp from this very server, so an address limit
 * would put every Genie user in one bucket and lock them all out together.
 */
export const byToken = (req: Request): string => {
  const auth = req.headers.authorization;
  return auth ? createHash("sha256").update(auth).digest("base64") : byIp(req);
};

// Allows this many requests a minute. After that the answer is "try again in a minute".
export const limiter = (perMinute: number, keyGenerator: (req: Request) => string = byIp) =>
  rateLimit({
    windowMs: 60_000, limit: perMinute, keyGenerator, skip: () => !config.rateLimits, standardHeaders: "draft-7", legacyHeaders: false,
    message: { ok: false, code: "SLOW_DOWN", message: "Too many requests. Try again in a minute." },
  });
