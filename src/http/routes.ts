/**
 * THE WEBSITE'S API
 * Every address the website calls. Each line does three small things:
 * check who is asking (auth), check the input (check), then call a service.
 * There are no food or money rules here. Those are in src/services, shared with the MCP tools.
 */
import { type Request, Router } from "express";
import { z } from "zod";
import { config, llmEnabled } from "../config.js";
import type { Db } from "../db/index.js";
import { ALLERGENS } from "../domain/allergens.js";
import { DIETS } from "../domain/diet.js";
import { TwiggyError } from "../domain/errors.js";
import { CITIES } from "../domain/geo.js";
import { inputs } from "../mcp/schemas.js";
import { addToCart, loadCart, resetCart } from "../services/cart.js";
import { menu, search } from "../services/catalog.js";
import { friendAdds, groupView, openGroup } from "../services/groups.js";
import { cancelOrder, getOrder, listOrders, orderBus, placeOrder, previewOrder, usuals } from "../services/orders.js";
import { suggestions } from "../services/suggest.js";
import { createEvalUser, createGuest, issueToken, logIn, revokeMcpTokens, revokeToken, signUp, updateProfile, type User } from "../services/users.js";
import { clearConversation, readHistory } from "../agent/memory.js";
import { runTurn } from "../agent/genie.js";
import { limiter } from "./limits.js";
import { type AuthedRequest, endSession, openStream, readCookie, requireUser, startSession } from "./session.js";

// Is the input the right shape? If not, answer with a clear error.
const check = <S extends z.ZodType>(schema: S, value: unknown): z.output<S> => {
  const r = schema.safeParse(value ?? {});
  if (!r.success) throw new TwiggyError("VALIDATION", r.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; "));
  return r.data;
};
// What a profile may contain.
const profileBody = z.object({
  name: z.string().max(60).optional(), city: z.string().optional(), address: z.string().max(200).optional(),
  lat: z.number().nullish(), lng: z.number().nullish(), diet: z.string().optional(),
  allergens: z.array(z.string().max(40)).max(30).optional(), budget: z.number().nullish(),
});
/** Query strings are text, so turn them into the types the shared schema expects. */
const fromQuery = (q: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(q).filter(([, v]) => v !== "").map(([k, v]) => [k,
    k === "exclude_allergens" ? String(v).split(",") : k === "include_closed" ? v === "true" : /^(max_|min_|limit)/.test(k) ? Number(v) : v]));
// Leaves out internal fields before a user is sent to the browser.
const publicUser = ({ id: _id, kind: _kind, ...u }: User) => u;

export function apiRoutes(db: Db): Router {
  const api = Router();
  const auth = requireUser(db);
  // The logged-in user, always from the token.
  const me = (req: unknown) => (req as AuthedRequest).user;

  // ---- open endpoints: no login needed ----
  // Lists for the sign-up form: cities, diets, allergens.
  api.get("/meta", (_req, res) => {
    res.json({ cities: Object.keys(CITIES), diets: DIETS, allergens: ALLERGENS, high_value_limit: config.highValueLimit, brain: llmEnabled() ? config.llm.model : "built-in" });
  });

  /** Contract endpoint for the automated tests. Forgiving about form (null, "500", "peanut,dairy"), strict about meaning. */
  api.post("/eval/token", limiter(600), async (req, res) => {
    if (!config.evalTokensEnabled) throw new TwiggyError("FORBIDDEN", "Eval tokens are switched off on this server");
    const raw = Object.fromEntries(Object.entries((req.body ?? {}) as Record<string, unknown>).filter(([, v]) => v !== null && v !== ""));
    if (typeof raw.allergens === "string") raw.allergens = raw.allergens.split(/[,;|]/);
    if (typeof raw.budget === "string" && Number.isFinite(Number(raw.budget))) raw.budget = Number(raw.budget);
    const user = await createEvalUser(db, check(profileBody, raw));
    res.json({ token: await issueToken(db, user.id, "eval", config.tokenDays.eval * 86400, "eval"), profile: { diet: user.diet, allergens: user.allergens, city: user.city, budget: user.budget } });
  });

  // Sign up, log in, guest, log out. At most 20 tries a minute, against password guessing.
  const authLimit = limiter(20);
  api.post("/auth/signup", authLimit, async (req, res) => {
    const user = await signUp(db, req.body?.email, req.body?.password, check(profileBody, req.body?.profile));
    await startSession(db, res, user);
    res.status(201).json({ user: publicUser(user) });
  });
  api.post("/auth/login", authLimit, async (req, res) => {
    const user = await logIn(db, req.body?.email, req.body?.password);
    await startSession(db, res, user);
    res.json({ user: publicUser(user) });
  });
  api.post("/auth/guest", authLimit, async (req, res) => {
    const user = await createGuest(db, check(profileBody, req.body?.profile));
    await startSession(db, res, user);
    res.status(201).json({ user: publicUser(user) });
  });
  api.post("/auth/logout", async (req, res) => {
    const token = readCookie(req);
    if (token) await revokeToken(db, token);
    endSession(res);
    res.json({ ok: true });
  });

  // Group orders are opened by a secret link, so a friend needs no account.
  const friendBody = z.object({ friend: z.string().max(60), dish_id: z.string(), quantity: z.number().int().min(0).max(25).default(1), mode: z.enum(["add", "set"]).optional(), diet: z.string().optional(), allergens: z.array(z.string()).optional() });
  api.get("/group/:code", limiter(120), async (req, res) => {
    res.json(await groupView(db, String(req.params.code), { diet: req.query.diet as string | undefined, allergens: String(req.query.allergens ?? "").split(",") }));
  });
  api.post("/group/:code/items", limiter(60), async (req, res) => { res.json(await friendAdds(db, String(req.params.code), check(friendBody, req.body))); });

  // ---- everything below belongs to the signed-in user ----
  api.get("/me", auth, (req, res) => { res.json({ user: publicUser(me(req)) }); });
  api.put("/me/profile", auth, async (req, res) => { res.json({ user: publicUser(await updateProfile(db, me(req), check(profileBody, req.body))) }); });
  api.get("/me/usuals", auth, async (req, res) => { res.json({ usuals: await usuals(db, me(req)) }); });
  api.get("/me/suggestions", auth, async (req, res) => { res.json(await suggestions(db, me(req))); });
  // "Use in Claude": makes the token for an outside assistant.
  api.post("/me/mcp-token", auth, async (req, res) => {
    await revokeMcpTokens(db, me(req).id); // one live token per user keeps "revoke" simple
    res.status(201).json({ token: await issueToken(db, me(req).id, "mcp", config.tokenDays.mcp * 86400, "assistant"), expires_in_days: config.tokenDays.mcp });
  });
  api.delete("/me/mcp-token", auth, async (req, res) => { await revokeMcpTokens(db, me(req).id); res.json({ ok: true }); });

  // Search, cart and orders: the same functions and input rules as the MCP tools.
  api.get("/restaurants", auth, async (req, res) => { res.json(await search(db, me(req), check(z.object(inputs.search_restaurants), fromQuery(req.query)))); });
  api.get("/restaurants/:id/menu", auth, async (req, res) => { res.json(await menu(db, me(req), check(z.object(inputs.get_menu), { ...fromQuery(req.query), restaurant_id: req.params.id }))); });

  api.get("/cart", auth, async (req, res) => { res.json((await loadCart(db, me(req))).cart); });
  api.post("/cart/items", auth, async (req, res) => { res.json(await addToCart(db, me(req), check(z.object(inputs.add_to_cart), req.body))); });
  api.delete("/cart", auth, async (req, res) => { await resetCart(db, me(req).id); res.json((await loadCart(db, me(req))).cart); });

  api.post("/orders/preview", auth, async (req, res) => { res.json(await previewOrder(db, me(req), check(z.object(inputs.preview_order), req.body))); });
  api.post("/orders", auth, async (req, res) => { res.status(201).json(await placeOrder(db, me(req), check(z.object(inputs.place_order), req.body).confirmation_id)); });
  api.get("/orders", auth, async (req, res) => { res.json({ orders: await listOrders(db, me(req)) }); });
  // Live updates: this connection stays open, and every change is pushed to the browser.
  api.get("/orders/stream", auth, (req, res) => {
    const send = openStream(res);
    const user = me(req);
    const push = (order: unknown) => send("order", order);
    const pushCart = (cart: unknown) => send("cart", cart);
    orderBus.on(user.id, push);
    orderBus.on(`cart:${user.id}`, pushCart);
    const beat = setInterval(() => send("ping", {}), 20_000);
    listOrders(db, user, 3).then((orders) => send("snapshot", { orders })).catch(() => {});
    res.on("close", () => { clearInterval(beat); orderBus.off(user.id, push); orderBus.off(`cart:${user.id}`, pushCart); });
  });
  api.get("/orders/:id", auth, async (req, res) => { res.json(await getOrder(db, me(req), String(req.params.id))); });
  api.post("/orders/:id/cancel", auth, async (req, res) => { res.json(await cancelOrder(db, me(req), String(req.params.id))); });

  api.post("/group", auth, async (req, res) => { res.status(201).json(await openGroup(db, me(req), req.body?.restaurant_id)); });

  // ---- Genie ----
  api.get("/chat", auth, async (req, res) => { res.json({ messages: await readHistory(db, me(req).id, 60) }); });
  api.delete("/chat", auth, async (req, res) => { await clearConversation(db, me(req).id); res.json({ ok: true }); });
  // Limited per user, not per IP: a whole office or a test runner can sit behind one address.
  api.post("/chat", auth, limiter(40, (req) => me(req).id), async (req, res) => {
    const { message } = check(z.object({ message: z.string().trim().min(1).max(1000) }), req.body);
    const send = openStream(res);
    try {
      // Genie's reply is sent piece by piece while it is being written.
      const result = await runTurn(db, me(req), message, send);
      send("done", result.summary);
    } catch (err) {
      console.error("[chat]", err);
      send("error", { message: err instanceof TwiggyError ? err.message : "Genie hit a problem and stopped. Nothing was ordered. Send that again." });
    }
    res.end();
  });
  return api;
}
