/**
 * Tests for accounts, search, cart, orders and group orders, through the real API.
 */
import { describe, expect, it } from "vitest";
import { config } from "../src/config.js";
import { useServer } from "./helpers.js";

const s = useServer();
const veg = { diet: "veg", allergens: [], city: "Bengaluru", budget: 500 };
const post = (path: string, body: object, headers: Record<string, string> = {}) => fetch(s.url + path, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });

describe("accounts", () => {
  const signup = { email: "asha@example.com", password: "correct horse", profile: { name: "Asha", city: "Pune", diet: "jain", allergens: ["nuts"], budget: 400 } };
  it("signs up, stays logged in with a safe cookie, and hides the password", async () => {
    const r = await post("/api/auth/signup", signup);
    const cookie = r.headers.get("set-cookie")!;
    expect(r.status).toBe(201);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    const body: any = await (await fetch(`${s.url}/api/me`, { headers: { cookie: cookie.split(";")[0]! } })).json();
    expect(body.user).toMatchObject({ city: "Pune", diet: "jain", allergens: ["peanut", "tree_nut"], budget: 400 });
    expect(JSON.stringify(body)).not.toMatch(/password/);
    const [row] = await s.db.query("SELECT password_hash FROM users WHERE email = $1", [signup.email]);
    expect(row!.password_hash).not.toContain("correct horse");
  });
  it("refuses a second account, a wrong password and a short one", async () => {
    expect((await post("/api/auth/signup", signup)).status).toBe(409);
    expect((await post("/api/auth/login", { email: signup.email, password: "wrong password" })).status).toBe(401);
    expect((await post("/api/auth/signup", { email: "b@example.com", password: "short" })).status).toBe(400);
  });
  it("refuses another website using the cookie", async () => {
    const cookie = (await post("/api/auth/login", { email: signup.email, password: signup.password })).headers.get("set-cookie")!.split(";")[0]!;
    expect((await post("/api/cart/items", { dish_id: "D0001" }, { cookie, origin: "https://evil.example" })).status).toBe(403);
  });
  it("an assistant's MCP token cannot edit the profile or make more tokens", async () => {
    const cookie = (await post("/api/auth/login", { email: signup.email, password: signup.password })).headers.get("set-cookie")!.split(";")[0]!;
    const { token } = (await (await post("/api/me/mcp-token", {}, { cookie })).json()) as any;
    const bearer = { Authorization: `Bearer ${token}` };
    expect((await fetch(`${s.url}/api/me/profile`, { method: "PUT", headers: { "Content-Type": "application/json", ...bearer }, body: JSON.stringify({ allergens: [] }) })).status).toBe(401);
    expect((await post("/api/me/mcp-token", {}, bearer)).status).toBe(401);
    expect((await post("/mcp", { jsonrpc: "2.0", id: 1, method: "ping" }, bearer)).status).toBe(200);
    expect((await post("/api/cart/items", { dish_id: "D0001" }, { cookie, origin: "null" })).status).toBe(403);
  });
  it("the eval endpoint forgives form but not meaning", async () => {
    const token = async (body: object) => (await post("/api/eval/token", body)).json() as any;
    expect((await token({ diet: "Veg", allergens: "peanuts, milk", city: "bangalore", budget: "500" })).profile).toEqual({ diet: "veg", allergens: ["dairy", "peanut"], city: "Bengaluru", budget: 500 });
    expect((await token({ diet: "nonveg", allergens: null, city: "Pune", budget: null })).token).toMatch(/^twg_eval_/);
    expect((await token({ diet: "nonveg", city: "Paris" })).code).toBe("VALIDATION");
  });
  it("answers browser-based MCP clients on other sites", async () => {
    const r = await fetch(`${s.url}/mcp`, { method: "OPTIONS", headers: { Origin: "https://client.example", "Access-Control-Request-Method": "POST" } });
    expect(r.status).toBe(204);
    expect(r.headers.get("access-control-allow-origin")).toBe("*");
    expect((await fetch(`${s.url}/api/me`)).headers.get("access-control-allow-origin")).toBeNull();
  });
  it("needs a login for everything personal", async () => {
    for (const path of ["/api/me", "/api/cart", "/api/orders", "/api/restaurants"]) expect((await fetch(s.url + path)).status).toBe(401);
  });
  it("refuses a diet it does not know instead of guessing", async () => expect((await post("/api/eval/token", { diet: "carnivore" })).status).toBe(400));
});

describe("search", () => {
  it("applies every filter together", async () => {
    const u = await s.user({ ...veg, allergens: ["peanut"] });
    const r = await u.api("GET", "/restaurants?min_spice=3&max_price=300&max_eta_minutes=30&min_rating=3.5&limit=20");
    expect(r.restaurants.length).toBeGreaterThan(0);
    for (const x of r.restaurants) {
      expect(x.city).toBe("Bengaluru"); expect(x.is_open).toBe(true); expect(x.rating).toBeGreaterThanOrEqual(3.5);
      for (const d of x.matching_dishes) {
        expect(d.price).toBeLessThanOrEqual(300); expect(d.spice_level).toBeGreaterThanOrEqual(3); expect(d.veg_type).toBe("veg"); expect(d.allergens).not.toContain("peanut");
        expect(d.eta_minutes).toBe(d.prep_minutes + x.travel_minutes); expect(d.eta_minutes).toBeLessThanOrEqual(30);
      }
    }
  });
  it.each([["South Indian", "Chennai"], ["North Indian", "Delhi"], ["Chinese", "Pune"], ["Biryani", "Hyderabad"], ["Street Food", "Delhi"], ["Healthy", "Mumbai"], ["Seafood", "Hyderabad"], ["Desserts", "Pune"]])("filters by cuisine: %s", async (cuisine, city) => {
    const r = await (await s.user({ diet: "nonveg", city })).api("GET", `/restaurants?cuisine=${encodeURIComponent(cuisine)}&limit=20`);
    expect(r.restaurants.length).toBeGreaterThan(1);
    expect(r.restaurants.every((x: any) => x.cuisine === cuisine)).toBe(true);
  });
  it("offers fish allergic users something other than shellfish first", async () => {
    const r = await (await s.user({ diet: "nonveg", allergens: ["fish"], city: "Hyderabad" })).api("GET", "/restaurants?cuisine=Seafood");
    expect(r.restaurants[0].matching_dishes[0].allergens).not.toContain("shellfish");
    expect(r.blocked_for_you[0].reason).toMatch(/contains fish/);
  });
  it("sorts by price", async () => {
    const r = await (await s.user(veg)).api("GET", "/restaurants?query=dosa&sort_by=price&limit=20");
    const first = r.restaurants.map((x: any) => x.matching_dishes[0].price);
    expect(first).toEqual([...first].sort((a, b) => a - b));
  });
  it("is not fooled by signboards: Biryani Hub 96 sells seafood", async () => {
    const r = await (await s.user({ diet: "nonveg", city: "Chennai" })).api("GET", "/restaurants?query=biryani&limit=20");
    expect(r.restaurants.every((x: any) => x.cuisine === "Biryani")).toBe(true);
  });
  it("reads diet and allergy words in the query as limits, not as dish names", async () => {
    // A real model typed these. Before the fix each one answered "Nothing in Pune matches", although Pune has 105 safe dishes.
    const u = await s.user({ diet: "jain", allergens: ["gluten"], city: "Pune" });
    for (const q of ["jain gluten free", "Jain and gluten-free options", "jain"]) {
      const r = await u.api("GET", `/restaurants?query=${encodeURIComponent(q)}&limit=20`);
      expect(r.restaurants.length).toBeGreaterThan(0);
      expect(r.limits_from_query).toContain("jain");
      for (const x of r.restaurants) for (const d of x.matching_dishes) { expect(d.allergens).not.toContain("gluten"); expect(d.jain_friendly).toBe(true); }
    }
  });
  it("lets words in the query tighten the limits, never loosen them", async () => {
    const u = await s.user({ diet: "nonveg", city: "Pune" });
    const soy = await u.api("GET", "/restaurants?query=soy%20free%20chinese");
    expect(soy.applied_limits.allergens).toContain("soy");
    expect(soy.restaurants).toHaveLength(0);
    expect(soy.note).toMatch(/ruled out/);
    // Nothing fits, so real safe dishes are offered instead of nothing.
    expect(soy.safe_alternatives.length).toBeGreaterThan(0);
    for (const d of soy.safe_alternatives) expect(d.allergens).not.toContain("soy");
    expect((await u.api("GET", "/restaurants?query=veg%20biryani")).applied_limits.diet).toBe("veg");
    expect((await u.api("GET", "/restaurants?query=non%20veg%20biryani")).applied_limits.diet).toBe("nonveg");
    // "egg" in "egg fried rice" is food, not an allergy.
    const egg = await (await s.user({ diet: "eggetarian", city: "Chennai" })).api("GET", "/restaurants?query=egg%20fried%20rice");
    expect(egg.applied_limits.allergens).not.toContain("egg");
  });
  it("offers real safe dishes when every match is ruled out", async () => {
    // Live test: "vada pav" for a peanut allergy. A model then offered Samosa, which Bengaluru does not have.
    const r = await (await s.user({ diet: "veg", allergens: ["peanut"], city: "Bengaluru" })).api("GET", "/restaurants?query=vada%20pav");
    expect(r.restaurants).toHaveLength(0);
    expect(r.safe_alternatives).toHaveLength(3);
    for (const d of r.safe_alternatives) { expect(d.allergens).not.toContain("peanut"); expect(d.veg_type).toBe("veg"); expect(d.name).not.toMatch(/vada pav/i); }
    expect(r.safe_alternatives[0].cuisine).toBe("Street Food");
  });
  it("says so when the request does not exist in the city", async () => {
    const r = await (await s.user({ diet: "nonveg", city: "Delhi" })).api("GET", "/restaurants?query=chicken%20biryani");
    expect(r.match).toBe("closest");
    expect(r.note).toMatch(/exactly/);
  });
});

describe("cart", () => {
  it("holds one restaurant, supports set, swap and remove, and undoes nothing by accident", async () => {
    const u = await s.user(veg);
    const add = (body: object) => u.api("POST", "/cart/items", body);
    expect((await add({ dish_id: "D0001", quantity: 2 })).total).toBe(686);
    expect((await add({ dish_id: "D0001", quantity: 1, mode: "set" })).item_count).toBe(1);
    const other = (await u.api("GET", "/restaurants?query=paneer&limit=1")).restaurants[0].matching_dishes[0].dish_id;
    expect((await add({ dish_id: other })).code).toBe("DIFFERENT_RESTAURANT");
    expect((await add({ dish_id: "D0002", replace_dish_id: "D0001" })).code).toBe("DIET_BLOCKED"); // swap to chicken fails...
    expect((await u.api("GET", "/cart")).items[0].dish_id).toBe("D0001");                          // ...and the old dish is still there
    expect((await add({ dish_id: "D0003", replace_dish_id: "D0001" })).items.map((i: any) => i.dish_id)).toEqual(["D0003"]);
    expect((await add({ dish_id: "D0003", quantity: 0, mode: "set" })).items).toEqual([]);
  });
  it("notices when the profile changes after a dish was added", async () => {
    const u = await s.user(veg);
    await u.api("POST", "/cart/items", { dish_id: "D0003" }); // Rava Upma: gluten and tree nut
    await u.api("PUT", "/me/profile", { allergens: ["gluten"] });
    expect((await u.api("GET", "/cart")).problems[0]).toMatch(/gluten/);
    expect((await u.api("POST", "/orders/preview")).code).toBe("CART_NEEDS_FIX");
  });
  it("keeps an extra limit for the whole order", async () => {
    const u = await s.user({ diet: "nonveg", city: "Bengaluru" });
    await u.api("POST", "/cart/items", { dish_id: "D0001", exclude_allergens: ["gluten"] });
    expect((await u.api("POST", "/cart/items", { dish_id: "D0003" })).code).toBe("ALLERGEN_BLOCKED");
  });
});

describe("orders", () => {
  const order = async (u: any) => { await u.api("POST", "/cart/items", { dish_id: "D0001" }); return u.api("POST", "/orders", { confirmation_id: (await u.api("POST", "/orders/preview")).confirmation_id }); };
  it("walks through every stage in order", async () => {
    const u = await s.user(veg);
    const o = await order(u);
    for (const expected of ["ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"]) {
      await s.db.query("UPDATE orders SET next_at = now() - interval '1 millisecond' WHERE id = $1", [o.order_id]);
      expect((await u.api("GET", `/orders/${o.order_id}`)).status).toBe(expected);
    }
    const done = await u.api("GET", `/orders/${o.order_id}`);
    expect(done.timeline.map((t: any) => t.status)).toEqual(["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"]);
    expect((await u.api("POST", `/orders/${o.order_id}/cancel`)).code).toBe("CANNOT_CANCEL");
  });
  it("an expired confirmation cannot order", async () => {
    const u = await s.user(veg);
    await u.api("POST", "/cart/items", { dish_id: "D0001" });
    const ttl = config.confirmationTtlSeconds;
    config.confirmationTtlSeconds = -1;
    const p = await u.api("POST", "/orders/preview");
    config.confirmationTtlSeconds = ttl;
    expect((await u.api("POST", "/orders", { confirmation_id: p.confirmation_id })).code).toBe("CONFIRMATION_EXPIRED");
  });
  it("a restaurant that closes after the preview stops the order", async () => {
    const u = await s.user(veg);
    await u.api("POST", "/cart/items", { dish_id: "D0001" });
    const p = await u.api("POST", "/orders/preview");
    await s.db.query("UPDATE restaurants SET is_open = false WHERE id = 'R001'");
    const r = await u.api("POST", "/orders", { confirmation_id: p.confirmation_id });
    await s.db.query("UPDATE restaurants SET is_open = true WHERE id = 'R001'");
    expect(r.code).toBe("CART_NEEDS_FIX");
  });
  it("streams status changes to the browser", async () => {
    const u = await s.user(veg);
    const res = await fetch(`${s.url}/api/orders/stream`, { headers: { Authorization: `Bearer ${u.token}` } });
    const reader = res.body!.getReader();
    await reader.read(); // snapshot
    const o = await order(u);
    const seen = new TextDecoder().decode((await reader.read()).value);
    expect(seen).toContain(o.order_id);
    await reader.cancel();
  });
});

describe("group orders", () => {
  it("lets a friend add a dish, under both people's limits", async () => {
    const host = await s.user({ ...veg, allergens: ["peanut"] });
    await host.api("POST", "/cart/items", { dish_id: "D0001" });
    const { code } = await host.api("POST", "/group");
    expect((await host.api("POST", "/group")).code).toBe(code); // asking twice keeps the shared link alive
    const add = async (body: object) => (await post(`/api/group/${code}/items`, body)).json() as any;
    expect((await add({ friend: "Ravi", dish_id: "D0002" })).code).toBe("DIET_BLOCKED"); // host is vegetarian
    expect((await add({ friend: "Ravi", dish_id: "D0003", allergens: ["gluten"] })).code).toBe("ALLERGEN_BLOCKED"); // Ravi avoids gluten
    const ok = await add({ friend: "Ravi", dish_id: "D0003" });
    expect(ok.cart.items.map((i: any) => i.added_by)).toContain("Ravi");
    expect(JSON.stringify(ok)).not.toMatch(/email|budget/);
    expect((await fetch(`${s.url}/api/group/WRONGCODE`)).status).toBe(404);
  });

  it("tells a friend the order was placed, and closes the link to new dishes", async () => {
    const host = await s.user({ diet: "veg", allergens: [], city: "Bengaluru" }); // no budget, so one yes places it
    await host.api("POST", "/cart/items", { dish_id: "D0001" });
    const { code } = await host.api("POST", "/group");
    await post(`/api/group/${code}/items`, { friend: "Ravi", dish_id: "D0003" });
    const { confirmation_id } = await host.api("POST", "/orders/preview");
    const order = await host.api("POST", "/orders", { confirmation_id });
    const seen = await fetch(`${s.url}/api/group/${code}`);
    expect(seen.status).toBe(409);
    expect((await seen.json() as any).message).toContain(`placed this order (${order.order_id})`);
    expect((await post(`/api/group/${code}/items`, { friend: "Ravi", dish_id: "D0006" })).status).toBe(409);
    await host.api("POST", "/cart/items", { dish_id: "D0001" });
    expect((await host.api("POST", "/group")).code).not.toBe(code); // the next order gets a fresh link
  });
});
