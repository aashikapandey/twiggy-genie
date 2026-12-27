/**
 * WHO IS ASKING?
 * The website keeps its token in a cookie. Test scripts send theirs in the Authorization header.
 */
import type { NextFunction, Request, RequestHandler, Response } from "express";
import { config } from "../config.js";
import type { Db } from "../db/index.js";
import { TwiggyError } from "../domain/errors.js";
import { issueToken, type User, userFromToken } from "../services/users.js";

const COOKIE = "twg_session";
// Finds our cookie in the request.
export const readCookie = (req: Request): string | undefined => /(?:^|;\s*)twg_session=([^;]+)/.exec(req.headers.cookie ?? "")?.[1];

// After login: save the token in a cookie that scripts on the page cannot read (httpOnly).
export async function startSession(db: Db, res: Response, user: User): Promise<void> {
  const seconds = config.tokenDays.web * 86400;
  const token = await issueToken(db, user.id, "web", seconds, "browser");
  res.cookie(COOKIE, token, { httpOnly: true, sameSite: "lax", secure: config.production && res.req.secure, path: "/", maxAge: seconds * 1000 });
}
// Log out: delete the cookie.
export const endSession = (res: Response) => res.clearCookie(COOKIE, { path: "/" });

export type AuthedRequest = Request & { user: User };

/** True for a request sent by our own page. A missing or broken Origin on another site never counts as ours. */
const sameSite = (origin: string, host: string | undefined): boolean => { try { return new URL(origin).host === host; } catch { return false; } };

/**
 * Browser cookie or eval bearer token. An assistant's MCP token is refused here on purpose: with it, an assistant
 * could have edited the profile and removed the allergy that is meant to hold it back.
 * Handlers get req.user and never read a user id from the request.
 */
export const requireUser = (db: Db): RequestHandler => async (req: Request, _res: Response, next: NextFunction) => {
  const bearer = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? "")?.[1];
  const cookie = bearer ? undefined : readCookie(req);
  if (cookie && !["GET", "HEAD"].includes(req.method)) {
    // Another website must not be able to act with this browser's cookie.
    const origin = req.headers.origin;
    if (origin && !sameSite(origin, req.headers.host)) throw new TwiggyError("FORBIDDEN", "Cross-site request refused");
  }
  // Token to user. No user means "log in first".
  const user = bearer ? await userFromToken(db, bearer, ["web", "eval"]) : cookie ? await userFromToken(db, cookie, ["web"]) : null;
  if (!user) throw new TwiggyError("UNAUTHORIZED", "Log in first");
  (req as AuthedRequest).user = user;
  next();
};

/** Opens a server-sent-events stream and returns a typed sender. */
export function openStream(res: Response): (event: string, data: unknown) => void {
  res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive", "X-Accel-Buffering": "no" });
  return (event, data) => { if (!res.writableEnded && !res.destroyed) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); };
}
