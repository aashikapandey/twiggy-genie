/**
 * OPENING SUGGESTIONS
 * The ideas on the first screen. They change with the time of day in India.
 */
import type { Db } from "../db/index.js";
import { indiaHour } from "../domain/geo.js";
import { search } from "./catalog.js";
import { usuals } from "./orders.js";
import type { User } from "./users.js";

// Until which hour, what we call it, and which cuisines suit it.
const SLOTS = [
  { until: 5, slot: "late night", cuisines: ["Biryani", "Street Food", "Chinese"], line: "Late night craving?" },
  { until: 11, slot: "breakfast", cuisines: ["South Indian", "Healthy", "North Indian"], line: "Good morning. Breakfast?" },
  { until: 16, slot: "lunch", cuisines: ["Biryani", "North Indian", "Healthy"], line: "Lunch time." },
  { until: 19, slot: "evening snack", cuisines: ["Street Food", "Desserts", "South Indian"], line: "Evening snack?" },
  { until: 23, slot: "dinner", cuisines: ["North Indian", "Biryani", "Chinese"], line: "Dinner time." },
  { until: 24, slot: "late night", cuisines: ["Biryani", "Street Food", "Chinese"], line: "Late night craving?" },
];

/** Ideas for this hour in India, built only from dishes this user can really order. */
export async function suggestions(db: Db, user: User, now = new Date()) {
  const slot = SLOTS.find((s) => indiaHour(now) < s.until)!;
  const [usual] = await usuals(db, user, 1);
  const ideas: Array<{ label: string; prompt: string }> = [];
  // First the user's usual dish, if there is one.
  if (usual) ideas.push({ label: `Your usual ${usual.name}`, prompt: "my usual please" });
  const seen = new Set<string>();
  // Then one dish from each cuisine, until there are 4 ideas.
  for (const cuisine of [...slot.cuisines, "South Indian", "Healthy", "Seafood", "Desserts", "Street Food"]) {
    if (ideas.length >= 4 || seen.has(cuisine)) continue;
    seen.add(cuisine);
    const found = await search(db, user, { cuisine, limit: 1, dishes_per_restaurant: 1 });
    const r = found.restaurants[0], d = r?.matching_dishes[0];
    if (r && d) ideas.push({ label: `${d.name}, ₹${d.price}, ${d.eta_minutes} min`, prompt: `${d.name} from ${r.name}` });
  }
  return { slot: slot.slot, line: slot.line, ideas };
}
