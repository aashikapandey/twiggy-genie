/**
 * ANSWERS TO QUESTIONS
 * "Is it spicy?", "does it have peanuts?", "what's my diet?"
 */
import { allergenLabel } from "../domain/allergens.js";
import { type Diet, dietLabel } from "../domain/diet.js";
import type { User } from "../services/users.js";
import type { Topic } from "./nlu.js";

/** Plain answers to plain questions. Pure text: facts come in from the tools, nothing here touches a cart. */
export type Both = [en: string, hi: string];
export interface Facts { name: string; price: number; spice_level: number; allergens: string[]; veg_type: string; jain_friendly?: boolean; rating?: number; eta_minutes: number }

// Spice level 0 to 5, in words.
const HEAT = ["not spicy at all", "very mild", "mild", "medium spicy", "spicy", "very spicy"];
const and = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);

// One answer for each kind of question, in English and Hinglish.
export function answerAbout(d: Facts, topic: Topic, asked: string[], user: User): Both {
  const has = and(d.allergens.map(allergenLabel));
  switch (topic) {
    case "price": return [`${d.name} is ₹${d.price}, with no extra fees.`, `${d.name} ₹${d.price} ka hai, koi extra fee nahi.`];
    case "spice": return [`${d.name} is ${HEAT[d.spice_level] ?? "medium spicy"} (${d.spice_level} out of 5).`, `${d.name} ka spice level 5 mein se ${d.spice_level} hai.`];
    case "time": return [`${d.name} takes about ${d.eta_minutes} minutes to reach you.`, `${d.name} lagbhag ${d.eta_minutes} minute mein aa jayega.`];
    case "rating": return d.rating ? [`${d.name} is rated ${d.rating} out of 5.`, `${d.name} ki rating 5 mein se ${d.rating} hai.`] : [`I don't have a rating for ${d.name}.`, `${d.name} ki rating nahi pata.`];
    case "why": return [`${d.name} fits what you asked for and has the best mix of rating and delivery time here.`, `${d.name} aapki request pe fit hai, rating aur time dono acche hain.`];
    case "veg": {
      const kind = d.veg_type === "veg" ? `vegetarian${d.jain_friendly === undefined ? "" : d.jain_friendly ? " and Jain friendly" : ", but not marked Jain friendly"}` : d.veg_type === "egg" ? "made with egg" : "not vegetarian";
      return [`${d.name} is ${kind}.`, `${d.name}: ${kind}.`];
    }
    case "allergens": {
      const hit = asked.filter((a) => d.allergens.includes(a));
      const clash = d.allergens.filter((a) => user.allergens.includes(a));
      const care = " If an allergy is severe, please check with the restaurant too.";
      if (hit.length) return [`Yes, ${d.name} contains ${and(hit.map(allergenLabel))}.`, `Haan, ${d.name} mein ${and(hit.map(allergenLabel))} hai.`];
      if (asked.length) return [`No, the menu lists no ${asked.map(allergenLabel).join(" or ")} in ${d.name}.${has ? ` It does list ${has}.` : ""}${care}`, `Nahi, menu ke hisaab se ${d.name} mein ${asked.map(allergenLabel).join(" ya ")} nahi hai.${has ? ` ${has} hai.` : ""}`];
      if (clash.length) return [`No, ${d.name} contains ${and(clash.map(allergenLabel))}, which you avoid.`, `Nahi, ${d.name} mein ${and(clash.map(allergenLabel))} hai, jo aap avoid karte ho.`];
      return [`${has ? `The menu lists ${has} in ${d.name}` : `The menu lists no allergens in ${d.name}`}${user.allergens.length ? `, and none of the things you avoid` : ""}.${care}`, `${d.name} mein menu ke hisaab se ${has || "koi allergen nahi"} hai.`];
    }
  }
}

// "What's my diet?"
export const profileText = (u: User, chat: { avoid: string[]; diet?: Diet }): Both => {
  const allergies = [...new Set([...u.allergens, ...chat.avoid])];
  const facts = `${dietLabel[chat.diet ?? u.diet]} diet, ${allergies.length ? `avoiding ${and(allergies.map(allergenLabel))}` : "no allergies"}, ${u.budget ? `usual budget ₹${u.budget}` : "no usual budget"}, delivering to ${u.address}`;
  return [`I have you down as: ${facts}. You can change any of it under Profile at the top.`, `Aapki details: ${facts}. Upar Profile mein badal sakte ho.`];
};
// "Remove my allergy" is refused in the chat.
export const LOOSEN: Both = [
  "I can't remove an allergy or relax a diet from the chat, so a slip of the tongue can never switch off a safety rule. If it has really changed, edit it under Profile at the top.",
  "Allergy ya diet main chat se nahi hata sakta, taaki galti se safety rule band na ho. Sach mein badla hai to upar Profile mein edit karo.",
];
// Things this app cannot do. Genie says so instead of pretending.
export const cannotDo = (feature: string): Both =>
  feature === "nutrition"
    ? ["Twiggy's menu has no nutrition or sugar data, so I can't judge that for you. I can look for something light instead.", "Menu mein nutrition ya sugar ki jaankari nahi hai, isliye yeh main nahi bata sakta. Kuch light dhoondh sakta hoon."]
    : [`I can't help with ${feature} here. I can find food, build your cart, place the order and track it.`, `${feature === "that" ? "Yeh" : feature} main yahan nahi kar sakta. Khana dhoondhna, cart, order aur tracking kar sakta hoon.`];
export const THANKS: Both = ["You're welcome. Tell me when you're hungry again.", "Koi baat nahi. Phir bhook lage to batana."];
