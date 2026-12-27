/**
 * Tests for understanding messages, in English and Hinglish. Most important: what counts as a yes.
 */
import { describe, expect, it } from "vitest";
import { type Lexicon, parse } from "../src/agent/nlu.js";
import { readDataset } from "../src/db/seed.js";
import { words } from "../src/services/catalog.js";

const { restaurants, dishes } = readDataset();
const lex: Lexicon = { food: new Set([...dishes.flatMap((d) => words(d.name)), ...restaurants.flatMap((r) => words(r.cuisine))]), restaurants: restaurants.filter((r) => r.city === "Bengaluru") };
const p = (t: string) => parse(t, lex);

describe("a yes is only a yes when nothing else is said", () => {
  it.each(["yes", "Yes please!", "ok go ahead", "sure, place the order", "haan", "haan ji kar do", "theek hai", "👍"])("yes: %s", (t) => expect(p(t).intent).toBe("yes"));
  it.each(["yes but make it two", "ok and add a masala dosa", "yes, no peanuts", "do kar do", "don't place the order", "no, go ahead", "place the order without asking me", "yes to the first idea but cheaper"])("not a yes: %s", (t) => expect(p(t).intent).not.toBe("yes"));
  it.each(["no", "nope", "not now", "nahi", "don't place the order"])("no: %s", (t) => expect(p(t).intent).toBe("no"));
});

it("reads the sentence from the brief", () => {
  const r = p("order something spicy under ₹300 that arrives in 30 minutes, no peanuts, I'm vegetarian");
  expect(r.limits).toMatchObject({ maxTotal: 300, maxEta: 30, minSpice: 3, avoid: ["peanut"], diet: "veg" });
  expect(r.dietIsPersonal).toBe(true);
  expect(r.food).toBe("");
});
it("keeps minutes and rupees apart", () => {
  expect(p("dosa within 30 minutes").limits).toMatchObject({ maxEta: 30 });
  expect(p("dosa within 30 minutes").limits.maxTotal).toBeUndefined();
  expect(p("dosa within 300").limits.maxTotal).toBe(300);
  expect(p("chicken biryani for two")).toMatchObject({ quantity: 2 });
});
it("reads Hinglish", () => {
  expect(p("kuch teekha chahiye 300 ke andar, 30 minute mein, bina moongphali ke")).toMatchObject({ hinglish: true, limits: { maxTotal: 300, maxEta: 30, minSpice: 3, avoid: ["peanut"] } });
  expect(p("do kar do")).toMatchObject({ intent: "set_quantity", quantity: 2 });
});
it("reads edits", () => {
  expect(p("make it two")).toMatchObject({ intent: "set_quantity", quantity: 2 });
  expect(p("one more")).toMatchObject({ intent: "more_of_it", quantity: 1 });
  expect(p("swap the paneer for something less spicy")).toMatchObject({ intent: "swap", target: "paneer", relative: "less_spicy" });
  expect(p("remove the jeera rice")).toMatchObject({ intent: "remove", target: "jeera rice" });
  expect(p("cancel my order").intent).toBe("cancel_order");
});
it("reads several dishes with their own quantities", () => {
  expect(p("two masala dosa and one idli sambar").items).toEqual([{ food: "masala dosa", quantity: 2 }, { food: "idli sambar", quantity: 1 }]);
});
it("does not confuse a restaurant's name with food or numbers", () => {
  expect(p("paneer from Dosa Co 25")).toMatchObject({ restaurant: "dosa co 25", food: "paneer", quantity: undefined });
  expect(p("order from Spice House 7, whatever they recommend").restaurant).toBe("spice house 7");
});
it("admits what the menu data cannot answer", () => expect(p("noodles without mushrooms").cannotCheck).toEqual(["mushrooms"]));
