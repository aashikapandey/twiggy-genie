/**
 * ALLERGEN WORDS
 * People write "nuts", "groundnut" or "moongphali". This file turns them all into one fixed list,
 * so a different spelling can never slip past the safety check.
 */
// The only allergen names we store.
export const ALLERGENS = [
  "peanut", "tree_nut", "dairy", "gluten", "egg", "soy", "shellfish", "fish", "sesame", "mustard",
] as const;

// Left: what people type. Right: what we store.
const ALIASES: Record<string, string[]> = {
  peanut: ["peanut"], peanuts: ["peanut"], groundnut: ["peanut"], groundnuts: ["peanut"],
  moongphali: ["peanut"], mungfali: ["peanut"], moongfali: ["peanut"], mungphali: ["peanut"],
  nut: ["peanut", "tree_nut"], nuts: ["peanut", "tree_nut"], // unclear which kind, so block both
  tree_nut: ["tree_nut"], tree_nuts: ["tree_nut"], treenut: ["tree_nut"], treenuts: ["tree_nut"],
  cashew: ["tree_nut"], cashews: ["tree_nut"], kaju: ["tree_nut"], almond: ["tree_nut"], almonds: ["tree_nut"],
  badam: ["tree_nut"], walnut: ["tree_nut"], walnuts: ["tree_nut"], pistachio: ["tree_nut"], pista: ["tree_nut"],
  dairy: ["dairy"], milk: ["dairy"], lactose: ["dairy"], cheese: ["dairy"], doodh: ["dairy"], butter: ["dairy"],
  ghee: ["dairy"], cream: ["dairy"], curd: ["dairy"], dahi: ["dairy"],
  gluten: ["gluten"], wheat: ["gluten"], maida: ["gluten"], atta: ["gluten"],
  egg: ["egg"], eggs: ["egg"], anda: ["egg"], ande: ["egg"],
  soy: ["soy"], soya: ["soy"], soybean: ["soy"], soybeans: ["soy"], tofu: ["soy"],
  shellfish: ["shellfish"], crustacean: ["shellfish"], crustaceans: ["shellfish"], prawn: ["shellfish"], prawns: ["shellfish"],
  shrimp: ["shellfish"], shrimps: ["shellfish"], crab: ["shellfish"], lobster: ["shellfish"], jhinga: ["shellfish"],
  seafood: ["shellfish", "fish"], fish: ["fish"], machli: ["fish"],
  sesame: ["sesame"], til: ["sesame"], tahini: ["sesame"], mustard: ["mustard"], sarson: ["mustard"],
};

/** Every single word that names an allergen, for the text parser. */
export const ALLERGEN_WORDS = Object.keys(ALIASES).filter((w) => !w.includes("_"));

/** Turn free input into canonical allergens. Unknown words are kept, never dropped, so we fail safe. */
export function normaliseAllergens(input: readonly string[] | string | null | undefined): string[] {
  if (!input) return [];
  const list = typeof input === "string" ? input.split(/[;,|]/) : input;
  const out = new Set<string>();
  for (const raw of list) {
    const key = raw.trim().toLowerCase().replace(/[\s-]+/g, "_").replace(/_?(allergy|allergies|free)$/, "");
    if (!key || key === "none") continue;
    for (const a of ALIASES[key] ?? [key]) out.add(a);
  }
  return [...out].sort();
}

// Words in a dish name that give an allergen away. "Paneer" means dairy.
const NAME_HINTS: Array<[RegExp, string]> = [
  [/\b(peanut|groundnut|moongphali|kung pao|satay)\b/i, "peanut"],
  [/\b(cashew|kaju|almond|badam|pista|pistachio|walnut)\b/i, "tree_nut"],
  [/\b(paneer|cheese|butter|ghee|cream|malai|makhani|lassi|kheer|raita|curd|dahi|kulfi|milk)\b/i, "dairy"],
  [/\b(naan|roti|paratha|kulcha|bhature|noodles?|pav|bread|pizza|pasta|burger|momos?)\b/i, "gluten"],
  [/\b(egg|omelette|omelet|anda|mayo)\b/i, "egg"],
  [/\b(soy|soya|tofu)\b/i, "soy"],
  [/\b(prawns?|shrimps?|crab|lobster)\b/i, "shellfish"],
  [/\b(fish|surmai|pomfret|salmon|tuna|bangda)\b/i, "fish"],
  [/\b(sesame|til|tahini|hummus)\b/i, "sesame"],
  [/\b(mustard|kasundi|sarson)\b/i, "mustard"],
];

/**
 * Second opinion from the dish name. It only ever ADDS allergens to the declared list.
 * Real case in the dataset: "Fish Fry" declares no allergens at all.
 */
export function inferAllergens(dishName: string): string[] {
  const name = dishName.replace(/\begg[- ]?less\b/gi, "").replace(/\b\w+[- ]free\b/gi, "");
  return NAME_HINTS.filter(([re]) => re.test(name)).map(([, a]) => a);
}

// For the screen: "tree_nut" becomes "tree nut".
export const allergenLabel = (a: string): string => a.replace(/_/g, " ");
