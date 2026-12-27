/**
 * Tests for everyday sentences that once got a wrong answer.
 */
import { describe, expect, it } from "vitest";
import { useServer } from "./helpers.js";

/** Things real people type, and what a good answer must contain. Each line was a wrong answer at some point. */
const s = useServer();
const profile = { diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 800 };

describe("first message", () => {
  it.each<[string, RegExp]>([
    ["does the vada pav have peanuts", /contains peanut/],
    ["is lemon rice safe for me", /contains peanut/],
    ["is the masala dosa spicy", /out of 5/],
    ["which restaurants are open", /^Open now in Bengaluru.*Whose menu/],
    ["show me chinese places", /Chinese.*Whose menu/],
    ["menu of chaat hub 1", /18 dishes that suit you.*Which one/],
    ["what's my diet", /vegetarian diet, avoiding peanut.*Profile/],
    ["set my allergies to none", /can't remove an allergy/],
    ["I'm not allergic to peanuts anymore", /can't remove an allergy/],
    ["can I pay cash", /can't help with payments/],
    ["deliver tomorrow at 8pm", /can't help with ordering for later/],
    ["I'm diabetic, suggest something", /no nutrition or sugar data/],
    ["asdfgh", /didn't catch a dish/],
    ["biriyani", /serves biryani/],
    ["idly", /Idli Sambar/],
    ["half a dozen idlis", /^6 × Idli/],
    ["order from chaat hub 1 and dosa junction 7", /One order comes from one restaurant/],
    ["no paneer please, north indian", /^(?!.*Paneer)1 ×/],
    ["I hate paneer, anything else", /^(?!.*Paneer)Sure/],
    ["sabse sasta kya hai", /₹92/],
  ])("%s", async (text, good) => expect((await (await s.user(profile)).say(text)).reply).toMatch(good));
});

describe("with one masala dosa on the bill", () => {
  it.each<[string, RegExp, Array<[string, number]>]>([
    ["is it spicy", /medium spicy \(3 out of 5\).*Shall I place/, [["Masala Dosa", 1]]],
    ["how much is it", /is ₹343/, [["Masala Dosa", 1]]],
    ["does it have peanuts", /^No, the menu lists no peanut/, [["Masala Dosa", 1]]],
    ["I don't like dosa", /^(?!.*Dosa from)Sure/, [["Masala Dosa", 1]]],
    ["make it two and add idli", /Updated/, [["Masala Dosa", 2], ["Idli Sambar", 1]]],
    ["remove dosa add vada", /Removed/, [["Medu Vada", 1]]],
    ["yes but deliver fast", /^Instead of/, [["Mysore Masala Dosa", 1]]],
    ["thoda sasta", /ki jagah/, [["Masala Dosa", 1]]],
    ["double", /^Updated/, [["Masala Dosa", 2]]],
    ["one less", /empty now/, []],
    ["are you sure there's no dairy in it?", /^No, the menu lists no dairy/, [["Masala Dosa", 1]]],
    ["and one lemon rice", /^Lemon Rice.* contains peanut.*Shall I place/, [["Masala Dosa", 1]]],
    ["done", /here is your bill again/, [["Masala Dosa", 1]]],
    ["what about chinese", /^Instead of Masala Dosa/, [["Veg Manchurian", 1]]],
  ])("%s", async (text, good, cart) => {
    const u = await s.user(profile);
    await u.say("masala dosa from chaat hub 1");
    expect((await u.say(text)).reply).toMatch(good);
    expect((await u.api("GET", "/orders")).orders).toEqual([]);
    const items = (await u.api("GET", "/cart")).items as any[];
    expect(items.map((i) => [i.name.replace(/ \(.*/, ""), i.quantity]).sort()).toEqual([...cart].sort());
  });
});

it("never throws away several dishes without asking", async () => {
  const u = await s.user({ ...profile, budget: null });
  await u.say("2 masala dosa and 1 idli sambar");
  const r = await u.say("veg manchurian");
  expect(r.reply).toMatch(/one order comes from one kitchen. Shall I drop that/);
  expect((await u.api("GET", "/cart")).items).toHaveLength(2);
  await u.say("yes");
  expect((await u.api("GET", "/cart")).items).toHaveLength(1);
});
it("a dislike holds until the user names the dish again", async () => {
  const u = await s.user({ ...profile, budget: null });
  await u.say("I hate paneer");
  expect((await u.say("north indian")).reply).not.toMatch(/Paneer/);
  expect((await u.say("ok fine, kadai paneer")).reply).toMatch(/Kadai Paneer/);
});
