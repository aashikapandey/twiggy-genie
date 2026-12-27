/**
 * ASK OR ACT?
 * Decides whether Genie asks a question first or goes ahead.
 */
import type { Memory } from "./memory.js";
import { dietLabel } from "../domain/diet.js";
import type { Parsed } from "./nlu.js";

/**
 * Ask or act? Decided by these rules, not by a model's mood, so it can be explained and tested.
 *
 * Asking costs the user a turn. Acting on a guess costs them a wrong preview, which is cheap because
 * nothing is ordered without a yes. So Genie acts whenever it has ONE thing to go on, and asks only
 * when it has nothing, or when a wrong guess would be about how much to buy or which dish to change.
 */
export type Decision = { action: "act"; reason: string } | { action: "ask"; reason: string; question: string; questionHi: string };

const NUMBER_WORDS = ["Zero", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten"];
// Builds a question in English and Hinglish, together with the reason.
const ask = (reason: string, question: string, questionHi: string): Decision => ({ action: "ask", reason, question, questionHi });

/** "I'm allergic to shellfish" is a fact to remember, not a request for food. */
export const isAboutMe = (p: Parsed): boolean => {
  const { avoid, diet: _diet, ...rest } = p.limits;
  return p.intent === "order" && !p.food && !p.restaurant && !p.startsFresh && p.quantity === undefined && (avoid.length > 0 || p.dietIsPersonal || p.exclude.length > 0) && Object.values(rest).every((v) => v === undefined);
};

// Returns "ask" or "act", always with a reason. The chat shows the reason.
export function askOrAct(p: Parsed, memory: Memory, cart: { lines: Array<{ name: string }> }): Decision {
  const { limits } = p;
  // Case 1: "make it two". Two of what? Clear only when one dish fits.
  if (p.intent === "set_quantity" || p.intent === "more_of_it") {
    const n = Math.abs(p.quantity ?? 1);
    if (!cart.lines.length && n === 0) return ask("edit with an empty cart", "Your cart is already empty. What would you like to eat?", "Cart pehle se khali hai. Kya khaoge?");
    if (!cart.lines.length) return ask("edit with an empty cart", `${NUMBER_WORDS[n] ?? n} of what? Your cart is empty. Tell me a dish or a cuisine.`, `Kis cheez ke ${n}? Cart abhi khali hai. Dish ya cuisine batao.`);
    if (cart.lines.length > 1 && !p.target) return ask("several dishes could be meant", `Which one: ${cart.lines.map((l) => l.name).join(" or ")}?`, `Kaunsa wala: ${cart.lines.map((l) => l.name).join(" ya ")}?`);
    return { action: "act", reason: "clear which dish is meant" };
  }
  // Case 2: a change to a cart that is empty.
  if (!cart.lines.length && (["swap", "remove"].includes(p.intent) || (p.intent === "refine" && !memory.request))) {
    return ask("edit with an empty cart", "Your cart is empty, so there is nothing to change yet. What would you like to eat?", "Cart khali hai, abhi badalne ko kuch nahi. Kya khaoge?");
  }
  // Case 3: a clear instruction, such as "track my order".
  if (p.intent !== "order" && p.intent !== "add_more") return { action: "act", reason: "clear instruction" };

  // Case 4: a food request. List everything we have to go on. One thing is usually enough to act.
  const signals = [
    p.food && "a dish or cuisine", p.restaurant && "a restaurant", (limits.minSpice ?? limits.maxSpice) !== undefined && "a taste",
    (limits.maxTotal ?? limits.maxEach) !== undefined && "a price", (limits.maxEta !== undefined || limits.sort) && "speed or value",
    limits.minRating !== undefined && "a rating", limits.diet && "a diet", limits.avoid.length && "something to avoid", p.exclude.length && "a dislike",
  ].filter(Boolean) as string[];

  if (isAboutMe(p) && !cart.lines.length && !memory.awaiting) {
    const what = [...limits.avoid.map((a) => `no ${a.replace("_", " ")}`), ...p.exclude.map((d) => `no ${d}`), limits.diet && dietLabel[limits.diet]].filter(Boolean).join(", ");
    return ask("told me about themselves, did not order yet", `Noted: ${what}. I'll stick to that in this chat. What would you like to eat?`, `Theek hai: ${what}. Is chat mein yaad rakhunga. Kya khaoge?`);
  }
  if (p.crowdWithoutNumber && signals.length) return ask("a group with no head count", "How many people is it for?", "Kitne logon ke liye?");
  if (signals.length) return { action: "act", reason: `has ${signals.join(", ")}` };
  // Only ever one open question per order. If the answer is still vague, make a suggestion instead of asking again.
  if (memory.awaiting?.kind === "detail") return { action: "act", reason: "already asked once" };
  // "asdfgh" and "I'm hungry" both need a question, but only one of them needs to hear that it was not understood.
  const lost = p.startsFresh || /\b(hungry|starving|bhook|bhuk|crav\w*|kha)\b|\bkhau\b/i.test(p.raw) ? "" : "I didn't catch a dish in that. ";
  return ask("nothing to search for", `${lost}What are you in the mood for? A dish, a cuisine, or just a feeling like spicy, light or sweet is enough.`, "Kya khane ka mann hai? Dish, cuisine, ya bas spicy, light ya meetha bata do.");
}
