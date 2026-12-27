/**
 * ORDERING WITH FRIENDS
 * The host shares a link. Friends add dishes to the host's cart without an account.
 * A dish must be safe for the friend and for the host. Only the host can place the order.
 */
import { randomInt } from "node:crypto";
import type { Db } from "../db/index.js";
import { DIETS, parseDiet } from "../domain/diet.js";
import { TwiggyError } from "../domain/errors.js";
import { assertDishAllowed, tighten } from "../domain/guard.js";
import { normaliseAllergens } from "../domain/allergens.js";
import { addToCart, loadCart } from "./cart.js";
import { getDish, menu } from "./catalog.js";
import { orderBus } from "./orders.js";
import type { User } from "./users.js";

const LETTERS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // no 0/O or 1/I/L, so a code can be read out loud
// A random 8 character code for the link.
const newCode = () => Array.from({ length: 8 }, () => LETTERS[randomInt(LETTERS.length)]).join("");

/** The host shares one link. Friends add dishes from the same restaurant into the host's cart. */
export async function openGroup(db: Db, host: User, restaurantId?: string): Promise<{ code: string; restaurant_id: string }> {
  const { cart } = await loadCart(db, host);
  const rid = cart.restaurant?.restaurant_id ?? restaurantId;
  if (!rid) throw new TwiggyError("VALIDATION", "Add one dish first, so friends know which restaurant you picked.");
  const { restaurant } = await menu(db, host, { restaurant_id: rid });
  if (!restaurant.is_open || !restaurant.delivers_to_you) throw new TwiggyError("RESTAURANT_CLOSED", `${restaurant.name} cannot take this order now.`);
  // Tapping "Order with friends" again must not break the link that was already sent.
  const [live] = await db.query<{ code: string }>("SELECT code FROM group_orders WHERE user_id = $1 AND restaurant_id = $2 AND expires_at > now() AND order_id IS NULL", [host.id, rid]);
  if (live) return { code: live.code, restaurant_id: rid };
  await db.query("DELETE FROM group_orders WHERE user_id = $1", [host.id]);
  const code = newCode();
  await db.query("INSERT INTO group_orders (code, user_id, restaurant_id, expires_at) VALUES ($1,$2,$3,$4)", [code, host.id, rid, new Date(Date.now() + 3 * 3600_000)]);
  return { code, restaurant_id: rid };
}

// Finds the host from the code in the link, if the link has not expired.
async function findGroup(db: Db, code: string): Promise<{ host: User; restaurant_id: string }> {
  const [row] = await db.query<User & { restaurant_id: string; order_id: string | null }>(
    `SELECT u.id, u.email, u.name, u.kind, u.city, u.address, u.lat, u.lng, u.diet, u.allergens, u.budget, g.restaurant_id, g.order_id
     FROM group_orders g JOIN users u ON u.id = g.user_id WHERE g.code = $1 AND g.expires_at > now()`,
    [code.toUpperCase()],
  );
  if (!row) throw new TwiggyError("NOT_FOUND", "This group order has ended or the link is wrong. Ask your friend for a new link.");
  const { restaurant_id, order_id, ...host } = row;
  // Found in live testing: a friend's page went from the bill straight to "link ended". Now it says why.
  if (order_id) throw new TwiggyError("CONFLICT", `${host.name} placed this order (${order_id}), with everything on the bill. Nothing more can be added.`);
  return { host, restaurant_id };
}

export interface FriendLimits { diet?: string; allergens?: string[] }
// The friend's own diet and allergies.
const readLimits = (f: FriendLimits) => {
  const diet = f.diet ? parseDiet(f.diet) : null;
  if (f.diet && !diet) throw new TwiggyError("VALIDATION", `diet must be one of ${DIETS.join(", ")}`);
  return { diet: diet ?? undefined, exclude_allergens: normaliseAllergens(f.allergens) };
};

/**
 * What a friend sees. The host's email and exact address stay private.
 * Both sets of limits apply: the cart belongs to the host, so nothing unsafe for the host may enter it.
 */
export async function groupView(db: Db, code: string, friend: FriendLimits) {
  const { host, restaurant_id } = await findGroup(db, code);
  const m = await menu(db, host, { restaurant_id, ...readLimits(friend) });
  const { cart } = await loadCart(db, host);
  return {
    code: code.toUpperCase(), host_name: host.name.split(" ")[0]!, city: host.city,
    restaurant: m.restaurant, dishes: m.dishes, hidden: m.blocked_for_you.length,
    cart: { items: cart.items.map((i) => ({ dish_id: i.dish_id, name: i.name, quantity: i.quantity, line_total: i.line_total, added_by: i.added_by || host.name.split(" ")[0]! })), total: cart.total },
  };
}

// A friend adds, changes or removes a dish.
export async function friendAdds(db: Db, code: string, input: FriendLimits & { friend: string; dish_id: string; quantity: number; mode?: "add" | "set" }) {
  const { host, restaurant_id } = await findGroup(db, code);
  const friend = input.friend.replace(/[^\p{L}\p{N} .'-]/gu, "").trim().slice(0, 30);
  if (!friend) throw new TwiggyError("VALIDATION", "Enter your name so your friend knows whose dish it is.");
  const limits = readLimits(input);
  const dish = await getDish(db, input.dish_id);
  if (dish.restaurant_id !== restaurant_id) throw new TwiggyError("DIFFERENT_RESTAURANT", "That dish is not on this restaurant's menu.");
  // The friend's own limits are checked here, and the host's inside addToCart.
  if (input.quantity > 0) assertDishAllowed(dish, tighten(host, { diet: limits.diet, allergens: limits.exclude_allergens }));
  const cart = await addToCart(db, host, { dish_id: dish.id, quantity: input.quantity, mode: input.mode, added_by: friend });
  orderBus.emit(`cart:${host.id}`, cart); // the host sees it at once
  return groupView(db, code, input);
}
