/**
 * ORDERS AND THE CONFIRMATION RULE
 * The most important flow in the project:
 *   preview_order   shows the bill and creates a confirmation id, a key that works once
 *   place_order     needs that key, checks everything again, and only then creates the order
 * Above ₹2,000, or above the user's usual budget, the first yes gives a second key instead of an order.
 *
 * The rule lives in code and in the database, not in the AI's prompt. An AI can forget a prompt.
 * It cannot place an order without a valid key.
 *
 * Further down: reading and cancelling orders, and the simulator that moves them from Placed to Delivered.
 */
import { randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import { config } from "../config.js";
import type { Db } from "../db/index.js";
import { TwiggyError } from "../domain/errors.js";
import { type Cart, loadCart, resetCart } from "./cart.js";
import type { User } from "./users.js";

export const STAGES = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"] as const;
export type OrderStatus = (typeof STAGES)[number] | "CANCELLED";
// Once cooking starts, an order cannot be cancelled.
const CANCELLABLE: OrderStatus[] = ["PLACED", "ACCEPTED"];

/** Pushes changes to open browser tabs: "<user id>" for orders, "cart:<user id>" when a friend edits a group order. */
export const orderBus = new EventEmitter().setMaxListeners(0);

// A long random id that nobody can guess.
const newId = (prefix: string, bytes: number) => `${prefix}_${randomBytes(bytes).toString("base64url")}`;

// One row of the confirmations table: the key and what it is tied to.
interface Confirmation { id: string; cart_hash: string; total: number; needs_second: boolean; stage: 1 | 2; expires_at: Date; used_at: Date | null }

// Makes a key for one user and one exact cart. It works for 10 minutes.
async function createConfirmation(db: Db, userId: string, hash: string, total: number, stage: 1 | 2, needsSecond: boolean) {
  const id = newId("cnf", 18);
  const expires = new Date(Date.now() + config.confirmationTtlSeconds * 1000);
  // Only the newest preview may be confirmed. Older unused ids stop working here.
  await db.query("UPDATE confirmations SET expires_at = now() WHERE user_id = $1 AND used_at IS NULL AND expires_at > now()", [userId]);
  await db.query("INSERT INTO confirmations (id, user_id, cart_hash, total, needs_second, stage, expires_at) VALUES ($1,$2,$3,$4,$5,$6,$7)", [
    id, userId, hash, total, needsSecond, stage, expires,
  ]);
  return { confirmation_id: id, expires_at: expires.toISOString() };
}

// Stops an empty cart, or one with a problem such as a closed restaurant.
const assertOrderable = (cart: Cart): void => {
  if (!cart.items.length) throw new TwiggyError("EMPTY_CART", "The cart is empty. Add a dish first.");
  if (cart.problems.length) throw new TwiggyError("CART_NEEDS_FIX", `This cart cannot be ordered: ${cart.problems.join("; ")}.`, { problems: cart.problems });
};

/** Step 1 of ordering. Shows the bill and hands out the only key that can place it. */
export async function previewOrder(db: Db, user: User, input: { max_total?: number } = {}) {
  const { cart, hash } = await loadCart(db, user);
  assertOrderable(cart);
  // The user named a limit and the cart is above it: no key at all.
  if (input.max_total !== undefined && cart.total > input.max_total) {
    throw new TwiggyError("OVER_ORDER_LIMIT", `The cart is ₹${cart.total}, above the ₹${input.max_total} limit for this order. No confirmation id was issued. Pick something cheaper, or ask the user for a new limit.`, { total: cart.total });
  }
  const highValue = cart.total > config.highValueLimit;
  // The profile budget is a default. A limit the user gave for this very order replaces it; ₹2,000 cannot be replaced.
  const overBudget = user.budget !== null && cart.total > user.budget && input.max_total === undefined;
  const warnings: string[] = [];
  if (overBudget) warnings.push(`This is ₹${cart.total - user.budget!} over the user's usual budget of ₹${user.budget}, so the user must say yes twice. Tell them how much over it is.`);
  if (highValue) warnings.push(`This is above ₹${config.highValueLimit}, so the user must say yes twice.`);
  // Create the key and return it with the bill.
  const confirmation = await db.tx((t) => createConfirmation(t, user.id, hash, cart.total, 1, highValue || overBudget));
  return { ...confirmation, cart, total: cart.total, eta_minutes: cart.eta_minutes, deliver_to: user.address, over_budget: overBudget, needs_second_confirmation: highValue || overBudget, warnings };
}
export type Preview = Awaited<ReturnType<typeof previewOrder>>;

/**
 * Step 2 of ordering. Everything is re-checked inside one transaction with the row locked,
 * so a guessed, stale, reused or someone else's id can never create an order.
 */
export async function placeOrder(db: Db, user: User, confirmationId: string) {
  const result = await db.tx(async (t): Promise<{ orderId: string } | { error: TwiggyError }> => {
    // 1. Lock the cart and the key, so two calls at the same moment cannot both win.
    await t.query("SELECT user_id FROM carts WHERE user_id = $1 FOR UPDATE", [user.id]);
    const [c] = await t.query<Confirmation>("SELECT * FROM confirmations WHERE id = $1 AND user_id = $2 FOR UPDATE", [confirmationId, user.id]);
    // 2. Is the key real, unused and still in time?
    if (!c) throw new TwiggyError("CONFIRMATION_INVALID", "That confirmation id is not valid. Call preview_order, show the user the preview, and use the id it returns.");
    if (c.used_at) throw new TwiggyError("CONFIRMATION_USED", "That confirmation id was already used. Call preview_order again for a new order.");
    if (new Date(c.expires_at).getTime() <= Date.now()) throw new TwiggyError("CONFIRMATION_EXPIRED", "That confirmation id has expired. Call preview_order again and ask the user once more.");

    // 3. Is the cart exactly what the user saw? Is every dish still allowed?
    const { cart, hash, restaurant } = await loadCart(t, user);
    if (hash !== c.cart_hash) throw new TwiggyError("CART_CHANGED", "The cart or address changed after the preview. Call preview_order again so the user sees the new total.");
    assertOrderable(cart);

    // 4. Use up the key. It can never work again.
    await t.query("UPDATE confirmations SET used_at = now() WHERE id = $1", [c.id]);
    // 5. Big or over-budget order, first yes: give a second key and stop here.
    if (c.needs_second && c.stage === 1) {
      const second = await createConfirmation(t, user.id, hash, cart.total, 2, true);
      const why = cart.total > config.highValueLimit ? `above ₹${config.highValueLimit}` : `over the user's usual budget of ₹${user.budget}`;
      // Returned, not thrown: the first id must stay used up and the second id must be saved.
      return { error: new TwiggyError("SECOND_CONFIRMATION_REQUIRED", `NOT placed. ₹${cart.total} is ${why}, so ask the user a second time. Only after a new yes, call place_order with this new confirmation id.`, { ...second, total: cart.total }) };
    }
    // 6. All good. Save the order and its dishes, then empty the cart.
    const orderId = `TW${randomBytes(4).toString("hex").toUpperCase()}`;
    await t.query(
      `INSERT INTO orders (id, user_id, restaurant_id, confirmation_id, status, total, eta_minutes, prep_minutes, travel_minutes, address, next_at)
       VALUES ($1,$2,$3,$4,'PLACED',$5,$6,$7,$8,$9,$10)`,
      [orderId, user.id, restaurant!.id, c.id, cart.total, cart.eta_minutes, cart.prep_minutes, cart.travel_minutes, user.address, new Date(Date.now() + config.simHoldSeconds * 1000)],
    );
    for (const i of cart.items) {
      await t.query("INSERT INTO order_items (order_id, dish_id, name, price, quantity, added_by) VALUES ($1,$2,$3,$4,$5,$6)", [orderId, i.dish_id, i.name, i.unit_price, i.quantity, i.added_by]);
    }
    await t.query("INSERT INTO order_events (order_id, status) VALUES ($1, 'PLACED')", [orderId]);
    await resetCart(t, user.id);
    // The group link stays, marked as placed, so a friend's open page can say so instead of "link ended".
    await t.query("UPDATE group_orders SET order_id = $2 WHERE user_id = $1 AND order_id IS NULL", [user.id, orderId]);
    return { orderId };
  });
  if ("error" in result) throw result.error;
  const order = await getOrder(db, user, result.orderId);
  // Tell the open browser tab right away.
  orderBus.emit(user.id, order);
  return order;
}

// ---------- reading ----------

interface OrderRow { id: string; status: OrderStatus; total: number; eta_minutes: number; address: string; placed_at: Date; restaurant_id: string; restaurant_name: string }

// Turns database rows into the order the user sees.
async function orderViews(db: Db, rows: OrderRow[]) {
  const ids = rows.map((r) => r.id);
  const items = await db.query("SELECT order_id, dish_id, name, price, quantity, added_by FROM order_items WHERE order_id = ANY($1)", [ids]);
  const events = await db.query("SELECT order_id, status, at FROM order_events WHERE order_id = ANY($1) ORDER BY at", [ids]);
  return rows.map((o) => ({
    order_id: o.id, status: o.status, total: o.total, eta_minutes: o.eta_minutes, deliver_to: o.address,
    placed_at: new Date(o.placed_at).toISOString(), restaurant: { restaurant_id: o.restaurant_id, name: o.restaurant_name },
    items: items.filter((i) => i.order_id === o.id).map((i) => ({ dish_id: i.dish_id as string, name: i.name as string, quantity: i.quantity as number, unit_price: i.price as number, added_by: i.added_by as string })),
    timeline: events.filter((e) => e.order_id === o.id).map((e) => ({ status: e.status as string, at: new Date(e.at).toISOString() })),
    can_cancel: CANCELLABLE.includes(o.status),
  }));
}
export type OrderView = Awaited<ReturnType<typeof orderViews>>[number];

const SELECT = `SELECT o.id, o.status, o.total, o.eta_minutes, o.address, o.placed_at, o.restaurant_id, r.name AS restaurant_name
  FROM orders o JOIN restaurants r ON r.id = o.restaurant_id`;

/** Without an id this returns the user's latest order. */
export async function getOrder(db: Db, user: User, orderId?: string): Promise<OrderView> {
  await advanceOrders(db);
  const rows = orderId
    ? await db.query<OrderRow>(`${SELECT} WHERE o.user_id = $1 AND o.id = $2`, [user.id, orderId.trim().toUpperCase()])
    : await db.query<OrderRow>(`${SELECT} WHERE o.user_id = $1 ORDER BY o.placed_at DESC LIMIT 1`, [user.id]);
  if (!rows[0]) throw new TwiggyError("NOT_FOUND", orderId ? `No order ${orderId} on this account.` : "This user has no orders yet.");
  return (await orderViews(db, rows))[0]!;
}
// The latest orders, newest first.
export async function listOrders(db: Db, user: User, limit = 10): Promise<OrderView[]> {
  await advanceOrders(db);
  return orderViews(db, await db.query<OrderRow>(`${SELECT} WHERE o.user_id = $1 ORDER BY o.placed_at DESC LIMIT $2`, [user.id, limit]));
}

// Cancels an order if the kitchen has not started.
export async function cancelOrder(db: Db, user: User, orderId?: string): Promise<OrderView> {
  const order = await getOrder(db, user, orderId);
  // The status test sits in the UPDATE itself, so the simulator cannot move the order between check and write.
  const done = await db.query("UPDATE orders SET status = 'CANCELLED', next_at = NULL WHERE id = $1 AND user_id = $2 AND status = ANY($3) RETURNING id", [order.order_id, user.id, CANCELLABLE]);
  if (!done.length) {
    const why = { PREPARING: "the kitchen is already cooking it", OUT_FOR_DELIVERY: "it is already on the way", DELIVERED: "it was already delivered", CANCELLED: "it is already cancelled" }[order.status as string] ?? "its status changed";
    throw new TwiggyError("CANNOT_CANCEL", `Order ${order.order_id} cannot be cancelled because ${why}.`, { status: order.status });
  }
  await db.query("INSERT INTO order_events (order_id, status) VALUES ($1, 'CANCELLED') ON CONFLICT DO NOTHING", [order.order_id]);
  const fresh = await getOrder(db, user, order.order_id);
  orderBus.emit(user.id, fresh);
  return fresh;
}

// ---------- simulator ----------

/**
 * Moves every due order one step. A timer calls it each second, and so does every read,
 * so orders still progress correctly on a host that puts idle servers to sleep.
 */
export async function advanceOrders(db: Db): Promise<number> {
  let moved = 0;
  for (let pass = 0; pass < STAGES.length; pass++) {
    const due = await db.query<{ id: string; status: OrderStatus; user_id: string; next_at: Date; prep_minutes: number; travel_minutes: number }>(
      "SELECT id, status, user_id, next_at, prep_minutes, travel_minutes FROM orders WHERE next_at <= now() LIMIT 200",
    );
    if (!due.length) break;
    for (const o of due) {
      // Which stage is next, and how long does the order stay there?
      const to = STAGES[STAGES.indexOf(o.status as (typeof STAGES)[number]) + 1]!;
      const seconds = { ACCEPTED: config.simHoldSeconds, PREPARING: o.prep_minutes * config.simSecondsPerMinute, OUT_FOR_DELIVERY: o.travel_minutes * config.simSecondsPerMinute }[to as string];
      const at = new Date(o.next_at);
      const next = seconds === undefined ? null : new Date(at.getTime() + seconds * 1000);
      const ok = await db.query("UPDATE orders SET status = $2, next_at = $3 WHERE id = $1 AND status = $4 RETURNING id", [o.id, to, next, o.status]);
      if (!ok.length) continue; // someone else moved or cancelled it first
      await db.query("INSERT INTO order_events (order_id, status, at) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING", [o.id, to, at]);
      moved++;
      if (orderBus.listenerCount(o.user_id)) {
        const rows = await db.query<OrderRow>(`${SELECT} WHERE o.id = $1`, [o.id]);
        orderBus.emit(o.user_id, (await orderViews(db, rows))[0]);
      }
    }
  }
  return moved;
}

// Calls advanceOrders once a second.
export function startSimulator(db: Db): () => void {
  let busy = false;
  const timer = setInterval(() => {
    if (busy) return;
    busy = true;
    advanceOrders(db).catch((err) => console.error("[simulator]", err.message)).finally(() => { busy = false; });
  }, 1000);
  timer.unref();
  return () => clearInterval(timer);
}

// ---------- memory of past orders ----------

/** "Your usual": the dishes this user orders most, newest first on a tie. Cancelled orders do not count. */
export async function usuals(db: Db, user: User, limit = 5) {
  return db.query<{ dish_id: string; name: string; restaurant_id: string; restaurant_name: string; times: number; last_quantity: number }>(
    `SELECT i.dish_id, i.name, o.restaurant_id, r.name AS restaurant_name, count(*)::int AS times,
       (array_agg(i.quantity ORDER BY o.placed_at DESC))[1] AS last_quantity
     FROM order_items i JOIN orders o ON o.id = i.order_id JOIN restaurants r ON r.id = o.restaurant_id
     WHERE o.user_id = $1 AND o.status <> 'CANCELLED' AND i.added_by = ''
     GROUP BY i.dish_id, i.name, o.restaurant_id, r.name ORDER BY times DESC, max(o.placed_at) DESC LIMIT $2`,
    [user.id, limit],
  );
}
export type Usual = Awaited<ReturnType<typeof usuals>>[number];
