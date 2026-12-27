/**
 * DIET RULES
 * Who may eat what. There are 4 diets and 4 kinds of dish.
 */
/** User diets, from strictest to loosest. */
export const DIETS = ["jain", "veg", "eggetarian", "nonveg"] as const;
export type Diet = (typeof DIETS)[number];

/** What a dish is. "jain" means vegetarian AND marked jain friendly. */
export type DishClass = "jain" | "veg" | "egg" | "nonveg";

// The whole rule in one table. Example: "veg" may eat jain and veg dishes, but not egg.
const ALLOWED: Record<Diet, readonly DishClass[]> = {
  jain: ["jain"],
  veg: ["jain", "veg"],
  eggetarian: ["jain", "veg", "egg"],
  nonveg: ["jain", "veg", "egg", "nonveg"],
};

// All kinds of dish this diet may eat.
export const allowedClasses = (diet: Diet): readonly DishClass[] => ALLOWED[diet];
// May this diet eat this kind of dish? Yes or no.
export const dietAllows = (diet: Diet, dish: DishClass): boolean => ALLOWED[diet].includes(dish);

/** The stricter of two diets. A request can tighten the profile, never loosen it. */
export const stricterDiet = (a: Diet, b?: Diet | null): Diet =>
  b && DIETS.indexOf(b) < DIETS.indexOf(a) ? b : a;

// Understands different spellings. If unsure it returns null, so we never guess someone's diet.
export function parseDiet(raw: unknown): Diet | null {
  const key = String(raw ?? "").trim().toLowerCase().replace(/[\s_-]+/g, "");
  if (["veg", "vegetarian", "pureveg"].includes(key)) return "veg";
  if (key === "jain") return "jain";
  if (["egg", "eggetarian", "eggitarian"].includes(key)) return "eggetarian";
  if (["nonveg", "nonvegetarian", "any", "none", "all"].includes(key)) return "nonveg";
  return null;
}

// Words that clearly mean meat or fish.
const MEAT = /\b(chicken|mutton|lamb|beef|pork|bacon|ham|keema|gosht|prawns?|shrimps?|crab|fish|rogan josh|murgh|jhinga)\b/i;
// "Soya Keema" sounds like meat but is not.
const MOCK = /\b(veg|vegan|soya|mock|plant)\b/i;

/** Labels win, except that a name which clearly says meat or egg can only make a dish stricter. */
export function classifyDish(d: { name: string; veg_type: string; jain_friendly: boolean }): DishClass {
  const label = d.veg_type.toLowerCase().replace(/[\s_-]/g, "");
  if (label === "nonveg" || (MEAT.test(d.name) && !MOCK.test(d.name))) return "nonveg";
  if (label === "egg" || (/\begg\b/i.test(d.name) && !/\begg[- ]?less\b/i.test(d.name))) return "egg";
  if (label !== "veg") return "nonveg"; // unknown label: treat as the least safe class
  return d.jain_friendly ? "jain" : "veg";
}

// How each diet is written for the user.
export const dietLabel: Record<Diet, string> = {
  jain: "Jain", veg: "vegetarian", eggetarian: "eggetarian", nonveg: "non-vegetarian",
};
