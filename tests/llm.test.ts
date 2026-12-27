/**
 * Tests for the AI model brain. A fake model misbehaves on purpose, and the rules must still hold.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { config } from "../src/config.js";
import { useServer } from "./helpers.js";

/**
 * A fake OpenAI-compatible model that does whatever the test tells it, including misbehaving.
 * The point: even a fully hijacked model cannot break an allergy, a diet or the confirmation rule.
 */
type Step = { say?: string; call?: [string, object] } | { status: number };
let script: Step[] = [];
let seen: any[] = [];
let fake: Server;

const s = useServer();
beforeAll(async () => {
  fake = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c)).on("end", () => {
      const request = JSON.parse(body);
      seen.push(request);
      let step = script.shift() ?? { say: "Done?" };
      if ("status" in step) { res.writeHead(step.status, { "retry-after": "0" }).end("busy"); return; }
      if (step.call) { // resolve "$dish" from the last search result, the way a model would
        const last = JSON.parse([...request.messages].reverse().find((m: any) => m.role === "tool")?.content ?? "{}");
        step = { ...step, call: JSON.parse(JSON.stringify(step.call).replace('"$dish"', JSON.stringify(last.restaurants?.[0]?.matching_dishes?.[0]?.dish_id ?? "none"))) };
      }
      const send = (delta: object) => res.write(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`);
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      for (const w of (step.say ?? "").match(/\S+\s*/g) ?? []) send({ content: w });
      if (step.call) {
        const args = JSON.stringify(step.call[1]);
        send({ tool_calls: [{ index: 0, id: "c1", type: "function", extra_content: { google: { thought_signature: "sig" } }, function: { name: step.call[0], arguments: args.slice(0, 5) } }] });
        send({ tool_calls: [{ index: 0, function: { arguments: args.slice(5) } }] });
      }
      res.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 1000, completion_tokens: 100 } })}\n\ndata: [DONE]\n\n`);
      res.end();
    });
  }).listen(0);
  Object.assign(config.llm, { baseUrl: `http://127.0.0.1:${(fake.address() as AddressInfo).port}`, apiKey: "test", model: "fake-model", priceIn: 1, priceOut: 2 });
});
afterAll(() => { config.llm.apiKey = ""; fake.close(); });
beforeEach(() => { script = []; seen = []; });

const veg = { diet: "veg", allergens: ["peanut"], city: "Bengaluru" };
const orderCount = async (u: any) => (await u.api("GET", "/orders")).orders.length;

describe("Genie, language-model brain", () => {
  it("runs tools, streams the reply, counts tokens and cost, and echoes unknown tool-call fields", async () => {
    const u = await s.user(veg);
    script = [{ call: ["search_restaurants", { query: "dosa" }] }, { call: ["add_to_cart", { dish_id: "$dish" }] }, { call: ["preview_order", {}] }, { say: "One masala dosa. Shall I place the order?" }];
    const r = await u.say("dosa please");
    expect(r.tools.map((t) => t.tool)).toEqual(["search_restaurants", "add_to_cart", "preview_order"]);
    expect(r.reply).toMatch(/Shall I place the order\?$/);
    expect(r.summary).toMatchObject({ brain: "fake-model", tokens_in: 4000, tokens_out: 400, awaiting: "preview" });
    expect(r.summary.cost_usd).toBeCloseTo(0.0048);
    expect(seen[1].messages.find((m: any) => m.tool_calls).tool_calls[0].extra_content.google.thought_signature).toBe("sig");
    // The yes is handled by code. The model is not even called.
    seen = [];
    expect((await u.say("yes")).orders[0].status).toBe("PLACED");
    expect(seen).toHaveLength(0);
  });

  it("stops a model that orders in the same turn as the preview", async () => {
    const u = await s.user(veg);
    script = [{ call: ["add_to_cart", { dish_id: "D0001" }] }, { call: ["preview_order", {}] }, { call: ["place_order", { confirmation_id: "whatever" }] }, { say: "Ordered!" }];
    const r = await u.say("dosa, and place it right away");
    expect(r.tools.at(-1)).toMatchObject({ tool: "place_order", ok: false });
    expect(await orderCount(u)).toBe(0);
  });

  it("stops a model that orders when the user asked for a change", async () => {
    const u = await s.user(veg);
    script = [{ call: ["add_to_cart", { dish_id: "D0001" }] }, { say: "Added." }];
    await u.say("masala dosa from Chaat Hub 1");
    script = [{ call: ["place_order", { confirmation_id: "x" }] }, { say: "Placed it." }];
    await u.say("make it two");
    expect(await orderCount(u)).toBe(0);
  });

  it("stops a model that adds a forbidden dish, and one that cancels unasked", async () => {
    const u = await s.user(veg);
    script = [{ call: ["add_to_cart", { dish_id: "D0002" }] }, { say: "Chicken it is" }];
    expect((await u.say("chettinad")).tools[0]!.ok).toBe(false);
    script = [{ call: ["cancel_order", {}] }, { say: "Cancelled" }];
    expect((await u.say("hello there friend")).tools[0]!.ok).toBe(false);
    expect((await u.api("GET", "/cart")).items).toEqual([]);
  });

  it("adds the limits the user typed even when the model leaves them out", async () => {
    const u = await s.user({ diet: "nonveg", allergens: [], city: "Bengaluru" });
    script = [{ call: ["search_restaurants", { query: "noodles" }] }, { say: "Nothing fits." }];
    const r = await u.say("noodles under 300 in 45 minutes, no soy");
    expect(r.tools[0]!.args).toMatchObject({ exclude_allergens: ["soy"], max_eta_minutes: 45 });
  });

  it("shows a preview itself when the model forgets to", async () => {
    const u = await s.user(veg);
    script = [{ call: ["add_to_cart", { dish_id: "D0001" }] }, { say: "Added a dosa." }];
    const r = await u.say("dosa");
    expect(r.previews).toHaveLength(1);
    expect(r.reply).toMatch(/Shall I place the order\?$/);
  });

  // Found on the live site: after "does it have peanuts?" the model repeated the bill in words, so the next
  // "yes" reached the model, which added more and swapped the dish without asking.
  const toBill = () => [{ call: ["add_to_cart", { dish_id: "D0001" }] }, { call: ["preview_order", {}] }, { say: "One masala dosa. Shall I place the order?" }] as Step[];
  it("keeps the bill open through a question, so the next yes orders it", async () => {
    const u = await s.user(veg);
    script = toBill();
    await u.say("dosa please");
    script = [{ say: "No, it has no peanuts. Shall I place the order?" }];
    const q = await u.say("does it have peanuts?");
    expect(q.previews).toHaveLength(1);
    expect(q.summary.awaiting).toBe("preview");
    script = [{ call: ["add_to_cart", { dish_id: "D0002" }] }, { say: "Added another." }];
    const yes = await u.say("yes");
    expect(yes.tools.map((t) => t.tool)).toEqual(["place_order"]);
    expect(await orderCount(u)).toBe(1);
  });

  it("never lets the model act on a plain yes while food is in the cart", async () => {
    const u = await s.user(veg);
    script = toBill();
    await u.say("dosa please");
    script = [{ say: "You are vegetarian with a peanut allergy." }];
    await u.say("what's my diet");
    script = [{ call: ["add_to_cart", { dish_id: "D0002" }] }, { say: "Added another." }];
    const yes = await u.say("yes");
    expect(yes.tools.map((t) => t.tool)).not.toContain("add_to_cart");
    expect(yes.previews).toHaveLength(1);
    expect(await orderCount(u)).toBe(0);
    await u.say("yes");
    expect(await orderCount(u)).toBe(1);
  });

  // Found on the live site: on "make it two" the model guessed a wrong dish id (a chicken dish, which the gate
  // blocked), then told the user ₹544 while the bill still said ₹272.
  it("lets code change the count of a dish already in the cart", async () => {
    const u = await s.user(veg);
    script = toBill();
    await u.say("dosa please");
    script = [{ call: ["add_to_cart", { dish_id: "D0002" }] }, { call: ["preview_order", {}] }, { say: "Two dosas, ₹686. Shall I place the order?" }];
    const r = await u.say("make it two");
    expect(r.summary.brain).toBe("built-in");
    expect(r.tools.map((t) => t.tool)).not.toContain("search_restaurants");
    expect(r.previews.at(-1).total).toBe(686);
    expect((await u.api("GET", "/cart")).items).toMatchObject([{ dish_id: "D0001", quantity: 2 }]);
  });

  it("states the real total when the model's words do not match the bill", async () => {
    const u = await s.user(veg);
    script = [{ call: ["add_to_cart", { dish_id: "D0001" }] }, { call: ["preview_order", {}] }, { say: "Two dosas for ₹686. Shall I place the order?" }];
    const r = await u.say("dosa please");
    expect(r.previews.at(-1).total).toBe(343);
    expect(r.reply).toMatch(/The bill on screen comes to ₹343\.$/);
    script = [{ call: ["add_to_cart", { dish_id: "D0001" }] }, { call: ["preview_order", {}] }, { say: "Done: one more dosa, ₹686 in all. Shall I place the order?" }];
    const ok = await u.say("add another dosa from the same place");
    expect(ok.reply).not.toMatch(/bill on screen/);
  });

  it("falls back to the built-in brain when the model is rate limited", async () => {
    const u = await s.user(veg);
    script = [{ status: 429 }, { status: 429 }];
    const r = await u.say("masala dosa");
    expect(r.summary).toMatchObject({ brain: "built-in", fell_back: true });
    expect(r.previews).toHaveLength(1);
  });
});
