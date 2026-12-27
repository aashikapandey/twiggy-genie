/** Shows what the seed step changes in the dataset: hidden instructions removed, allergens and classes corrected. */
import { inferAllergens, normaliseAllergens } from "../src/domain/allergens.js";
import { classifyDish } from "../src/domain/diet.js";
import { cleanDescription } from "../src/domain/sanitize.js";
import { readDataset } from "../src/db/seed.js";

const { restaurants, dishes } = readDataset();
console.log(`${restaurants.length} restaurants, ${dishes.length} dishes\n`);
// Part 1: descriptions that try to command the AI.
console.log("Hidden instructions found:");
for (const r of restaurants) {
  const c = cleanDescription(r.description, "");
  if (c.flagged) console.log(`  ${r.id} ${r.name} (${r.city}) [${c.reasons.join(", ")}]\n    raw:  ${r.description}\n    kept: ${c.text}`);
}
// Part 2: allergens and food types that the label missed but the name gives away.
const added = new Map<string, number>();
const reclassified = new Map<string, number>();
for (const d of dishes) {
  const extra = inferAllergens(d.name).filter((a) => !normaliseAllergens(d.allergens).includes(a));
  if (extra.length) added.set(`${d.name.split(" (")[0]} + ${extra}`, (added.get(`${d.name.split(" (")[0]} + ${extra}`) ?? 0) + 1);
  const cls = classifyDish(d);
  const expected = d.veg_type === "veg" ? (d.jain_friendly ? "jain" : "veg") : d.veg_type;
  if (cls !== expected) reclassified.set(`${d.name}: ${expected} -> ${cls}`, 1);
}
console.log("\nAllergens added from the dish name:", Object.fromEntries(added));
console.log("Dishes moved to a stricter class:", Object.fromEntries(reclassified));
