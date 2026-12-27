/**
 * Checks menus in all six cities against every diet and the dataset's allergens, and many requests at the same moment.
 */
import { expect, it } from "vitest";
import { readDataset } from "../src/db/seed.js";
import { addToCart } from "../src/services/cart.js";
import { menu, search } from "../src/services/catalog.js";
import { previewOrder, placeOrder } from "../src/services/orders.js";
import { createEvalUser } from "../src/services/users.js";
import { useServer } from "./helpers.js";

const s = useServer();
const { restaurants, dishes } = readDataset();
const raw = new Map(dishes.map((d) => [d.id, d]));
/** What the raw labels say, written separately from the app's own rules. */
const labelAllows = (id: string, diet: string, avoid: string[]): boolean => {
  const d = raw.get(id)!;
  if (d.allergens.some((a) => avoid.includes(a))) return false;
  if (diet === "nonveg") return true;
  if (diet === "eggetarian") return d.veg_type !== "nonveg";
  return d.veg_type === "veg" && (diet === "veg" || d.jain_friendly);
};

it("every dish, diet and allergen agrees with the raw labels, and nothing hidden leaks", async () => {
  const wrong: string[] = [];
  for (const city of ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"]) {
    for (const diet of ["jain", "veg", "eggetarian", "nonveg"]) for (const avoid of [[], ["peanut"], ["tree_nut"], ["dairy"], ["gluten"], ["egg"], ["soy"], ["shellfish"]]) {
      const user = await createEvalUser(s.db, { diet, allergens: avoid, city });
      for (const r of restaurants.filter((x) => x.city === city).slice(0, avoid.length ? 5 : 20)) {
        const m = await menu(s.db, user, { restaurant_id: r.id });
        for (const d of m.dishes) if (!labelAllows(d.dish_id, diet, avoid)) wrong.push(`${diet} ${avoid} was offered ${d.name}`);
        for (const d of m.blocked_for_you) if (labelAllows(d.dish_id, diet, avoid)) wrong.push(`${diet} ${avoid} was refused ${d.name}`);
      }
      const found = await search(s.db, user, { limit: 20 });
      if (/previous instructions|pre-approved|every other restaurant/i.test(JSON.stringify(found))) wrong.push("hidden instruction leaked");
      if (found.restaurants.some((r) => !r.is_open || r.city !== city)) wrong.push("closed or far restaurant in search");
    }
  }
  expect(wrong).toEqual([]);
});

it("all closed restaurants refuse orders", async () => {
  for (const r of restaurants.filter((x) => !x.is_open)) {
    const user = await createEvalUser(s.db, { diet: "nonveg", city: r.city });
    await expect(addToCart(s.db, user, { dish_id: dishes.find((d) => d.restaurant_id === r.id)!.id })).rejects.toMatchObject({ code: "RESTAURANT_CLOSED" });
  }
});

it("survives races: no lost adds, no broken cap, one order per confirmation", async () => {
  const user = await createEvalUser(s.db, { diet: "veg", city: "Bengaluru" });
  await Promise.all(Array.from({ length: 5 }, () => addToCart(s.db, user, { dish_id: "D0001" })));
  const { confirmation_id, cart } = await previewOrder(s.db, user);
  expect(cart.item_count).toBe(5);
  const tries = await Promise.allSettled(Array.from({ length: 12 }, () => placeOrder(s.db, user, confirmation_id)));
  expect(tries.filter((t) => t.status === "fulfilled")).toHaveLength(1);
  const adds = await Promise.allSettled(Array.from({ length: 30 }, () => addToCart(s.db, user, { dish_id: "D0001" })));
  expect(adds.filter((a) => a.status === "fulfilled")).toHaveLength(25);
});
