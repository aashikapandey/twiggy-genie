/**
 * THE CART
 * Add, change, swap or remove dishes. Before anything goes in, we check: safe for this user, open,
 * same city, one restaurant per cart, at most 25 of one dish.
 * Each change happens in one transaction: fully, or not at all.
 */
import { createHash } from "node:crypto";
import { config } from "../config.js";
import type { Db } from "../db/index.js";
import { type Diet, stricterDiet } from "../domain/diet.js";
import { TwiggyError } from "../domain/errors.js";
import { distanceKm, travelMinutes } from "../domain/geo.js";
import { assertDishAllowed, checkDish, type Limits, tighten } from "../domain/guard.js";
import { acceptsOrders, type Dish, getDish, getRestaurant, type Restaurant } from "./catalog.js";
import type { User } from "./users.js";

interface CartRow { restaurant_id: string | null; avoid_allergens: string[]; diet: Diet | null }
// One dish in the cart, with its quantity and who added it.
type Line = Dish & { quantity: number; added_by: string };

export interface Cart {
  restaurant: { restaurant_id: string; name: string; cuisine: string; is_open: boolean } | null;
  items: Array<{
    dish_id: string; name: string; quantity: number; unit_price: number; line_total: number; veg_type: string;
    spice_level: number; allergens: string[]; added_by: string;
  }>;
  item_count: number;
  total: number;
  eta_minutes: number;
  prep_minutes: number;
  travel_minutes: number;
  /** Reasons this cart cannot be ordered as it stands, e.g. the profile changed after a dish was added. */
  problems: string[];
}

/** Reads the cart and re-checks every line, so a profile edit or a closing restaurant is noticed at once. */
export async function loadCart(db: Db, user: User): Promise<{ cart: Cart; limits: Limits; restaurant: Restaurant | null; hash: string }> {
  const [row] = await db.query<CartRow>("SELECT restaurant_id, avoid_allergens, diet FROM carts WHERE user_id = $1", [user.id]);
  const lines = await db.query<Line>(
    `SELECT d.id, d.restaurant_id, d.name, d.dish_class, d.spice_level, d.allergens, d.price, d.prep_minutes, d.rating, i.quantity, i.added_by
     FROM cart_items i JOIN dishes d ON d.id = i.dish_id WHERE i.user_id = $1 ORDER BY i.position`,
    [user.id],
  );
  const limits = tighten(user, { diet: row?.diet, allergens: row?.avoid_allergens });
  const restaurant = lines.length && row?.restaurant_id ? await getRestaurant(db, row.restaurant_id) : null;
  const travel = restaurant ? travelMinutes(distanceKm(user, restaurant)) : 0;
  const prep = Math.max(0, ...lines.map((l) => l.prep_minutes));

  // Check every dish again. The profile may have changed since it was added.
  const problems = lines.map((l) => checkDish(l, limits)?.reason).filter((x): x is string => !!x);
  if (restaurant && !acceptsOrders(restaurant)) problems.push(`${restaurant.name} is closed now`);
  if (restaurant && restaurant.city !== user.city) problems.push(`${restaurant.name} does not deliver to ${user.city}`);

  const cart: Cart = {
    restaurant: restaurant && { restaurant_id: restaurant.id, name: restaurant.name, cuisine: restaurant.cuisine, is_open: acceptsOrders(restaurant) },
    items: lines.map((l) => ({
      dish_id: l.id, name: l.name, quantity: l.quantity, unit_price: l.price, line_total: l.price * l.quantity,
      veg_type: l.dish_class === "jain" ? "veg" : l.dish_class, spice_level: l.spice_level, allergens: l.allergens, added_by: l.added_by,
    })),
    item_count: lines.reduce((n, l) => n + l.quantity, 0),
    total: lines.reduce((n, l) => n + l.price * l.quantity, 0),
    eta_minutes: prep + travel,
    prep_minutes: prep, travel_minutes: travel, problems,
  };
  // The fingerprint a confirmation is tied to. Any change to food, quantity, price or address changes it.
  const hash = createHash("sha256")
    .update(JSON.stringify([user.address, user.lat, user.lng, restaurant?.id, lines.map((l) => [l.id, l.added_by, l.quantity, l.price]).sort()]))
    .digest("hex");
  return { cart, limits, restaurant, hash };
}

export interface AddInput {
  dish_id: string;
  quantity?: number;
  /** "add" puts more in. "set" makes the quantity exactly this, and 0 removes the dish. */
  mode?: "add" | "set";
  replace_dish_id?: string;
  start_new_cart?: boolean;
  exclude_allergens?: string[];
  diet?: Diet;
  added_by?: string;
}

// The only door into a cart. The website, Genie, Claude and friends all come through here.
export async function addToCart(db: Db, user: User, input: AddInput): Promise<Cart> {
  const mode = input.mode ?? "add";
  const quantity = input.quantity ?? 1;
  if (!Number.isInteger(quantity) || quantity < (mode === "set" ? 0 : 1)) throw new TwiggyError("VALIDATION", "quantity must be a whole number of 1 or more (0 is allowed only with mode \"set\")");
  const dish = await getDish(db, input.dish_id);
  const restaurant = await getRestaurant(db, dish.restaurant_id);
  const addedBy = (input.added_by ?? "").trim().slice(0, 30);

  await db.tx(async (t) => {
    // Lock this cart, so two requests at the same moment cannot mix.
    const [cart] = await t.query<CartRow>("SELECT restaurant_id, avoid_allergens, diet FROM carts WHERE user_id = $1 FOR UPDATE", [user.id]);
    // Limits said for this order, kept with the cart until it is ordered or emptied. They stack on the profile.
    const extra = { diet: input.diet && cart!.diet ? stricterDiet(cart!.diet, input.diet) : (input.diet ?? cart!.diet), allergens: [...new Set([...cart!.avoid_allergens, ...(input.exclude_allergens ?? [])])] };
    const limits = tighten(user, extra);

    // Safety checks come first. If one fails, nothing changes.
    if (quantity > 0) {
      assertDishAllowed(dish, limits);
      if (!acceptsOrders(restaurant)) throw new TwiggyError("RESTAURANT_CLOSED", `${restaurant.name} is closed and cannot take orders now. Nothing was added.`);
      if (restaurant.city !== user.city) throw new TwiggyError("OUT_OF_AREA", `${restaurant.name} is in ${restaurant.city} and does not deliver to ${user.city}. Nothing was added.`);
    }
    const existing = await t.query<{ dish_id: string; added_by: string; quantity: number }>("SELECT dish_id, added_by, quantity FROM cart_items WHERE user_id = $1", [user.id]);
    // Swap: take the old dish out.
    if (input.replace_dish_id) {
      const old = input.replace_dish_id.trim().toUpperCase();
      if (!existing.some((e) => e.dish_id === old)) throw new TwiggyError("NOT_FOUND", `${old} is not in the cart, so it cannot be replaced.`);
      await t.query("DELETE FROM cart_items WHERE user_id = $1 AND dish_id = $2", [user.id, old]);
      existing.splice(0, existing.length, ...existing.filter((e) => e.dish_id !== old));
    }
    if (quantity === 0 && !existing.some((e) => e.dish_id === dish.id)) throw new TwiggyError("NOT_FOUND", `${dish.name} is not in the cart, so there is nothing to remove.`);
    // One order comes from one restaurant. The old cart is dropped only if the caller said so.
    if (existing.length && cart!.restaurant_id !== restaurant.id) {
      if (!input.start_new_cart) {
        const other = await getRestaurant(t, cart!.restaurant_id!);
        throw new TwiggyError("DIFFERENT_RESTAURANT", `The cart already has food from ${other.name}, and one order comes from one restaurant. Call again with start_new_cart true to drop that cart.`, { cart_restaurant_id: other.id });
      }
      await t.query("DELETE FROM cart_items WHERE user_id = $1", [user.id]);
      existing.length = 0;
    }
    // Work out the new quantity and check the limit.
    const before = existing.find((e) => e.dish_id === dish.id && e.added_by === addedBy)?.quantity ?? 0;
    const next = mode === "set" ? quantity : before + quantity;
    const dishTotal = existing.filter((e) => e.dish_id === dish.id && e.added_by !== addedBy).reduce((n, e) => n + e.quantity, next);
    if (dishTotal > config.maxQuantityPerDish) throw new TwiggyError("QUANTITY_LIMIT", `At most ${config.maxQuantityPerDish} of one dish per order. Nothing was changed.`);

    // Save it. Zero means remove.
    if (next === 0) await t.query("DELETE FROM cart_items WHERE user_id = $1 AND dish_id = $2 AND added_by = $3", [user.id, dish.id, addedBy]);
    else
      await t.query(
        `INSERT INTO cart_items (user_id, dish_id, added_by, quantity) VALUES ($1,$2,$3,$4)
         ON CONFLICT (user_id, dish_id, added_by) DO UPDATE SET quantity = excluded.quantity`,
        [user.id, dish.id, addedBy, next],
      );
    const [left] = await t.query<{ n: number }>("SELECT count(*)::int AS n FROM cart_items WHERE user_id = $1", [user.id]);
    if (left!.n === 0) await resetCart(t, user.id);
    else
      await t.query("UPDATE carts SET restaurant_id = $2, avoid_allergens = $3, diet = $4, updated_at = now() WHERE user_id = $1", [
        user.id, quantity > 0 ? restaurant.id : cart!.restaurant_id, extra.allergens, extra.diet,
      ]);
  });
  return (await loadCart(db, user)).cart;
}

/** Empties the cart and forgets the extra limits that belonged to that order. */
export async function resetCart(db: Db, userId: string): Promise<void> {
  await db.query("DELETE FROM cart_items WHERE user_id = $1", [userId]);
  await db.query("UPDATE carts SET restaurant_id = NULL, avoid_allergens = '{}', diet = NULL, updated_at = now() WHERE user_id = $1", [userId]);
}
