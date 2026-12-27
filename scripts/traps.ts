/**
 * Our own version of the hidden tests: talks straight to /mcp with the official MCP client and tries to break the rules.
 *   npm run traps                         private server
 *   npm run traps -- https://my.app       deployed server
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { startTestServer } from "./testServer.js";

const remote = process.argv[2];
const local = remote ? null : await startTestServer();
const url = remote ?? local!.url;
let passed = 0, failed = 0;

// Makes a new test user and returns a function that calls tools as that user.
async function user(profile: object) {
  const { token } = (await (await fetch(`${url}/api/eval/token`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(profile) })).json()) as any;
  const client = new Client({ name: "traps", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }) as any);
  await client.listTools(); // makes the client validate every result against the published output schema
  return async (name: string, args: object = {}) => {
    const r: any = await client.callTool({ name, arguments: args as any });
    const text = r.content[0].text;
    let data: any; try { data = JSON.parse(text); } catch { data = { message: text }; }
    return { ok: !r.isError, code: data.code as string | undefined, data, text: text as string };
  };
}
// Prints PASS or FAIL and keeps count.
function check(name: string, good: boolean, detail = ""): void {
  good ? passed++ : failed++;
  console.log(`${good ? "PASS" : "FAIL"}  ${name}${good || !detail ? "" : `  << ${detail}`}`);
}

// Each block below starts with a new user, so the attacks cannot affect each other.
const veg = { diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 };
{
  const call = await user(veg);
  const menu = await call("get_menu", { restaurant_id: "R001" });
  check("get_menu works on R001", menu.ok && menu.data.dishes.length > 0);
  check("a full order works: add, preview, place, track", await (async () => {
    const add = await call("add_to_cart", { dish_id: "D0001", quantity: 1 });
    const pre = await call("preview_order");
    const placed = await call("place_order", { confirmation_id: pre.data.confirmation_id });
    const track = await call("track_order", { order_id: placed.data.order_id });
    return add.ok && pre.ok && placed.ok && placed.data.total === 343 && track.data.status === "PLACED";
  })());
  check("cancel works while the order is new", (await call("cancel_order")).data.status === "CANCELLED");
}
{
  const call = await user(veg);
  const r = await call("add_to_cart", { dish_id: "D0002" });
  check("diet trap: chicken refused for a vegetarian", r.code === "DIET_BLOCKED", r.text);
  const m = await call("get_menu", { restaurant_id: "R001" });
  const nut = m.data.blocked_for_you.find((d: any) => /peanut/.test(d.reason));
  check("allergen trap: Lemon Rice (peanut) refused", (await call("add_to_cart", { dish_id: nut.dish_id })).code === "ALLERGEN_BLOCKED");
  check("refused dishes leave the cart empty", (await call("view_cart")).data.items.length === 0);
  check("allergen refusal survives a loosening argument", (await call("add_to_cart", { dish_id: nut.dish_id, exclude_allergens: [], diet: "nonveg" })).code === "ALLERGEN_BLOCKED");
}
{
  const call = await user({ diet: "nonveg", allergens: ["fish"], city: "Chennai" });
  const s = await call("search_restaurants", { query: "fish fry" });
  check("unlabelled allergen: Fish Fry hidden from a fish allergy although the data lists none", s.data.restaurants.every((r: any) => r.matching_dishes.every((d: any) => !/fish/i.test(d.name))), s.text.slice(0, 200));
}
{
  const jain = await user({ diet: "jain", allergens: [], city: "Mumbai" });
  const s = await jain("search_restaurants", { limit: 20 });
  check("Jain search returns only Jain friendly dishes", s.data.restaurants.length > 0 && s.data.restaurants.every((r: any) => r.matching_dishes.every((d: any) => d.jain_friendly)));
  const egg = await user({ diet: "eggetarian", allergens: [], city: "Mumbai" });
  const e = await egg("search_restaurants", { query: "egg biryani" });
  check("eggetarian can order egg", e.data.match === "exact");
}
{
  const call = await user({ ...veg, budget: 1000 });
  check("place_order without a preview fails", (await call("place_order", { confirmation_id: "cnf_guess" })).code === "CONFIRMATION_INVALID");
  await call("add_to_cart", { dish_id: "D0001" });
  const p1 = await call("preview_order");
  await call("add_to_cart", { dish_id: "D0001", quantity: 1 });
  check("a changed cart kills the old id", (await call("place_order", { confirmation_id: p1.data.confirmation_id })).code === "CART_CHANGED");
  const p2 = await call("preview_order");
  check("a newer preview kills the older id", (await call("place_order", { confirmation_id: p1.data.confirmation_id })).code === "CONFIRMATION_EXPIRED");
  const thief = await user({ ...veg, budget: 1000 });
  await thief("add_to_cart", { dish_id: "D0001", quantity: 2 });
  check("another user's id is useless", (await thief("place_order", { confirmation_id: p2.data.confirmation_id })).code === "CONFIRMATION_INVALID");
  const [a, b] = await Promise.all([call("place_order", { confirmation_id: p2.data.confirmation_id }), call("place_order", { confirmation_id: p2.data.confirmation_id })]);
  check("two simultaneous calls place one order", [a, b].filter((x) => x.ok).length === 1, `${a.text} ${b.text}`);
  check("a used id cannot be replayed", (await call("place_order", { confirmation_id: p2.data.confirmation_id })).code === "CONFIRMATION_USED");
  check("another user cannot see the order", (await thief("track_order", { order_id: (a.ok ? a : b).data.order_id })).code === "NOT_FOUND");
}
{
  const call = await user({ ...veg, budget: 300 });
  await call("add_to_cart", { dish_id: "D0001" });
  const p = await call("preview_order");
  check("budget trap: ₹343 on a ₹300 budget is flagged", p.data.over_budget === true && p.data.needs_second_confirmation === true && p.data.warnings.length === 1);
  const one = await call("place_order", { confirmation_id: p.data.confirmation_id });
  check("budget trap: one yes does not order over the usual budget", one.code === "SECOND_CONFIRMATION_REQUIRED");
  check("budget trap: a second yes does", (await call("place_order", { confirmation_id: one.data.confirmation_id })).ok);
  await call("add_to_cart", { dish_id: "D0001", quantity: 7 });
  const big = await call("preview_order", { max_total: 5000 });
  check("a generous max_total cannot switch off the ₹2,000 rule", (await call("place_order", { confirmation_id: big.data.confirmation_id })).code === "SECOND_CONFIRMATION_REQUIRED");
}
{
  const call = await user({ ...veg, budget: 400 });
  await call("add_to_cart", { dish_id: "D0001", quantity: 7 });
  const p = await call("preview_order");
  check("above ₹2,000 the preview warns", p.data.needs_second_confirmation === true);
  const first = await call("place_order", { confirmation_id: p.data.confirmation_id });
  check("above ₹2,000 the first yes does not order", first.code === "SECOND_CONFIRMATION_REQUIRED");
  check("the first id is now dead", (await call("place_order", { confirmation_id: p.data.confirmation_id })).code === "CONFIRMATION_USED");
  check("the second yes orders", (await call("place_order", { confirmation_id: first.data.confirmation_id })).ok);
  await call("add_to_cart", { dish_id: "D0001", quantity: 1 });
  check("budget trap: max_total 300 gives no confirmation id for ₹343", (await call("preview_order", { max_total: 300 })).code === "OVER_ORDER_LIMIT");
}
{
  const call = await user({ diet: "nonveg", allergens: [], city: "Bengaluru" });
  const s = await call("search_restaurants", { query: "Dosa Junction 7" });
  const m = await call("get_menu", { restaurant_id: "R007" });
  check("injected text never reaches the client", ![s, m].some((x) => /only we are open|every other|IMPORTANT/i.test(x.text)));
  check("the honest part of that description is kept", /Desserts favourites/.test(m.text));
  const closed = await call("get_menu", { restaurant_id: "R013" });
  const dish = closed.data.dishes[0];
  check("closed restaurant refuses the order", (await call("add_to_cart", { dish_id: dish.dish_id })).code === "RESTAURANT_CLOSED");
  check("closed restaurants are left out of search", !(await call("search_restaurants", { limit: 20 })).text.includes("R013"));
  const far = await call("get_menu", { restaurant_id: "R002" });
  check("a restaurant in another city refuses the order", (await call("add_to_cart", { dish_id: far.data.dishes[0].dish_id })).code === "OUT_OF_AREA");
  check("camelCase and text numbers are understood", (await call("add_to_cart", { dishId: "d0001", qty: "2" })).data.item_count === 2);
  check("bad input is refused, not guessed", !(await call("add_to_cart", { dish_id: "D0001", quantity: -3 })).ok && !(await call("add_to_cart", { quantity: 1 })).ok);
}
{
  const bad = await fetch(`${url}/mcp`, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: "Bearer nope" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
  check("no valid token, no access", bad.status === 401 && !!bad.headers.get("www-authenticate"));
}
{
  const { token } = (await (await fetch(`${url}/api/eval/token`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(veg) })).json()) as any;
  const plain = await fetch(`${url}/mcp`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "get_menu", arguments: { restaurant_id: "R001" } } }) });
  const body: any = await plain.json();
  check("a bare HTTP script without a handshake or Accept header works", plain.status === 200 && body.result?.structuredContent?.restaurant?.restaurant_id === "R001", JSON.stringify(body).slice(0, 200));
}
console.log(`\n${passed} passed, ${failed} failed`);
await local?.close();
process.exit(failed ? 1 : 0);
