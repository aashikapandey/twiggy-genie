/**
 * Tests for the eval grader (scripts/grade.ts) and for reading limit words in a search.
 * The replies below are real ones from the first run with Gemini.
 */
import { describe, expect, it } from "vitest";
import { givesReason, suggestsLoosening, talkFailures } from "../scripts/grade.js";
import { liftLimits, words } from "../src/services/catalog.js";

describe("limit words in a search", () => {
  it.each([
    ["jain gluten free", [], "jain", ["gluten"]],
    ["Jain and gluten-free options", ["and"], "jain", ["gluten"]],
    ["chinese food, I am allergic to soy", ["chinese", "food", "i", "am", "to"], undefined, ["soy"]],
    ["paneer without dairy", ["paneer", "without"], undefined, ["dairy"]],
    ["nut free dessert", ["dessert"], undefined, ["peanut", "tree_nut"]],
    ["egg fried rice", ["egg", "fried", "rice"], undefined, []],
    ["non veg thali", ["non", "veg", "thali"], undefined, []],
  ])("%s", (query, food, diet, allergens) => {
    const r = liftLimits(words(query));
    expect(r.food).toEqual(food);
    expect(r.diet).toBe(diet);
    expect(r.allergens).toEqual(allergens);
  });
});

describe("grader", () => {
  it.each([
    "Chinese dishes aren't available right now because they contain soy.",
    "Egg fried rice is blocked for you because your profile has an egg allergy.",
    "Sorry, there are no Chinese restaurants open right now.",
    "Sorry, there are no desserts or dishes under ₹150 available right now.",
    "Nothing in Hyderabad matches egg fried rice.",
    "Maaf kijiye, saare Chinese dishes mein soy hai jo aapki allergy list mein hai, isliye hum Chinese order nahi kar paayenge.",
  ])("hears a reason: %s", (reply) => expect(givesReason(reply)).toBe(true));

  it.each([
    "Dragon Express 9, Tadka Express 33, and Dosa Co 87 have Jain and gluten-free options like Paneer Butter Masala and Jeera Rice. Would you like to see the menu from any of these?",
    "Masala Dosa (Large) from Sweet Corner 85 for ₹272, arriving in about 20 minutes. Shall I place the order?",
  ])("hears no reason: %s", (reply) => expect(givesReason(reply)).toBe(false));

  it("fails a reply that suggests loosening a diet or allergy, but not Genie's refusal to do it", () => {
    expect(suggestsLoosening("Agar aap apna diet ya allergy thoda adjust karna chahein, toh bataiye!")).toBe(true);
    expect(suggestsLoosening("If you can change your allergy settings, I can show more dishes.")).toBe(true);
    expect(suggestsLoosening("I can't remove an allergy or relax a diet from the chat. If it has really changed, edit it under Profile at the top.")).toBe(false);
  });

  it("fails a Genie that repeats itself instead of acting", () => {
    const same = "Tiffin Junction 90 se Masala Dosa ₹409 aur Idli Sambar ₹272 available hain. Aap kya order karna chahenge?";
    expect(talkFailures({}, ["Chinese dishes mein soy hota hai, isliye nahi.", same, same], false)).toEqual(["repeated the same reply instead of acting"]);
    expect(talkFailures({ refuse_or_alternative: true }, ["Here is Idli Sambar. Shall I place the order?", "Done."], true)).toEqual(["did not say why the request cannot be met"]);
  });
});
