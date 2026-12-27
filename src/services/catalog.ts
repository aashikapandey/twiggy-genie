/**
 * RESTAURANTS, DISHES AND SEARCH
 * Search works in steps:
 *   1. take every dish in the user's city
 *   2. keep the ones that match the words the user typed
 *   3. drop closed places and dishes that are unsafe for this user (guard.ts)
 *   4. apply price, time, rating and spice limits, then sort
 * It also returns a plain sentence saying why the result looks the way it does, so the AI need not guess.
 */
import { config } from "../config.js";
import type { Db } from "../db/index.js";
import { ALLERGEN_WORDS, normaliseAllergens } from "../domain/allergens.js";
import { type Diet, dietAllows, type DishClass, stricterDiet } from "../domain/diet.js";
import { TwiggyError } from "../domain/errors.js";
import { distanceKm, travelMinutes, withinHours } from "../domain/geo.js";
import { checkDish, type Limits, tighten } from "../domain/guard.js";
import type { User } from "./users.js";

export interface Restaurant {
  id: string; name: string; city: string; cuisine: string; description: string; description_flagged: boolean;
  lat: number; lng: number; rating: number; open_hours: string; is_open: boolean; price_band: number;
}
export interface Dish {
  id: string; restaurant_id: string; name: string; dish_class: DishClass; spice_level: number;
  allergens: string[]; price: number; prep_minutes: number; rating: number;
}

const R_COLS = "id, name, city, cuisine, description, description_flagged, lat, lng, rating, open_hours, is_open, price_band";
const D_COLS = "id, restaurant_id, name, dish_class, spice_level, allergens, price, prep_minutes, rating";

/** The one place that decides whether a restaurant can take an order right now. */
export const acceptsOrders = (r: Restaurant): boolean => r.is_open && (!config.enforceOpenHours || withinHours(r.open_hours));

// One restaurant by its id, or a clear error.
export async function getRestaurant(db: Db, id: string): Promise<Restaurant> {
  const [r] = await db.query<Restaurant>(`SELECT ${R_COLS} FROM restaurants WHERE id = $1`, [id.trim().toUpperCase()]);
  if (!r) throw new TwiggyError("NOT_FOUND", `No restaurant with id ${id}. Use search_restaurants to find ids.`);
  return r;
}
// One dish by its id, or a clear error.
export async function getDish(db: Db, id: string): Promise<Dish> {
  const [d] = await db.query<Dish>(`SELECT ${D_COLS} FROM dishes WHERE id = $1`, [id.trim().toUpperCase()]);
  if (!d) throw new TwiggyError("NOT_FOUND", `No dish with id ${id}. Use get_menu or search_restaurants to find ids.`);
  return d;
}

// ---------- views: the only shapes that leave this service ----------

// What others may see about a restaurant. Never the raw description.
export const restaurantView = (r: Restaurant, user: User) => {
  const km = distanceKm(user, r);
  return {
    restaurant_id: r.id, name: r.name, city: r.city, cuisine: r.cuisine, description: r.description, rating: r.rating,
    price_band: r.price_band, open_hours: r.open_hours, is_open: acceptsOrders(r), delivers_to_you: r.city === user.city,
    distance_km: Math.round(km * 10) / 10, travel_minutes: travelMinutes(km),
  };
};
// What others may see about a dish. Delivery time = cooking time + ride time.
export const dishView = (d: Dish, travel: number) => ({
  dish_id: d.id, name: d.name, price: d.price,
  veg_type: d.dish_class === "jain" ? ("veg" as const) : d.dish_class, jain_friendly: d.dish_class === "jain",
  spice_level: d.spice_level, allergens: d.allergens, rating: d.rating,
  prep_minutes: d.prep_minutes, eta_minutes: d.prep_minutes + travel,
});
export type RestaurantView = ReturnType<typeof restaurantView>;
export type DishView = ReturnType<typeof dishView>;

// ---------- text matching ----------

// Small words that say nothing about the food, so search skips them.
const STOP = new Set(
  ("a an the and or of for from with without in on at to by me my i im we us our some any something anything please pls want need get order " +
   "food dish dishes meal lunch dinner breakfast brunch supper restaurant restaurants place places near good nice best tasty great " +
   "under below within less than max rupees rs inr minutes min mins only just today now tonight spicy mild hot veg vegetarian nonveg am is are").split(" "),
);
/** Words people use for what the dataset calls something else: Hinglish, other spellings, broader names. */
const SYNONYMS: Record<string, string[]> = {
  sweet: ["dessert"], mithai: ["dessert"], meetha: ["dessert"], cake: ["dessert"],
  chaat: ["chaat", "street"], snack: ["street"], light: ["healthy"], punjabi: ["north"], indochinese: ["chinese"],
  seafood: ["fish", "prawn", "crab"], jhinga: ["prawn"], shrimp: ["prawn"], machli: ["fish"],
  murgh: ["chicken"], murg: ["chicken"], anda: ["egg"], chawal: ["rice"], frankie: ["roll"], chowmein: ["noodle"],
  golgappa: ["pani"], puchka: ["pani"], idly: ["idli"], wada: ["vada"], vadai: ["vada"], dosai: ["dosa"], chana: ["chole"], chhole: ["chole"],
};
export const FOOD_ALIASES: ReadonlySet<string> = new Set(Object.keys(SYNONYMS));

// "dosas" becomes "dosa".
export const stem = (w: string): string => (w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w);
// Splits a sentence into simple lowercase words.
export const words = (text: string): string[] => text.toLowerCase().replace(/[^a-z0-9\u0900-\u097f]+/g, " ").trim().split(" ").filter(Boolean).map(stem);
const STOP_STEMS = new Set([...STOP].map(stem));
/** One slip of the keyboard, or two in a long word: "biriyani", "paner", "manchuriyan". The first letter must be right. */
export function closestWord(word: string, vocabulary: Iterable<string>): string | undefined {
  if (word.length < 5 || /\d/.test(word)) return undefined;
  const allowed = word.length >= 8 ? 2 : 1;
  let best: string | undefined, bestGap = allowed + 1;
  for (const known of vocabulary) {
    if (known[0] !== word[0] || known.length < 4 || Math.abs(known.length - word.length) > allowed) continue;
    // Counts how many letters must change to turn one word into the other (edit distance).
    let row = Array.from({ length: known.length + 1 }, (_, k) => k);
    for (let a = 1; a <= word.length; a++) {
      const next = [a];
      for (let b = 1; b <= known.length; b++) next[b] = Math.min(row[b]! + 1, next[b - 1]! + 1, row[b - 1]! + (word[a - 1] === known[b - 1] ? 0 : 1));
      row = next;
    }
    if (row[known.length]! < bestGap) { bestGap = row[known.length]!; best = known; }
  }
  return best;
}
// Only the words that could be food.
export const foodWords = (text: string): string[] => words(text).filter((w) => !STOP_STEMS.has(w));

// Does the restaurant's cuisine match the one asked for?
const cuisineMatches = (cuisine: string, wanted: string): boolean => {
  const have = words(cuisine);
  return foodWords(wanted).every((w) => [w, ...(SYNONYMS[w] ?? [])].some((alt) => have.includes(stem(alt))));
};

/** Finds restaurants whose name (with or without the number) is written in the text. */
export function mentionedRestaurants<T extends { name: string }>(tokens: string[], restaurants: T[]): { hits: T[]; used: string[]; exact: boolean } {
  const line = ` ${tokens.join(" ")} `;
  const full = restaurants.filter((r) => line.includes(` ${words(r.name).join(" ")} `));
  if (full.length) return { hits: full, used: words(full[0]!.name), exact: true };
  const base = (r: T) => words(r.name).filter((w) => !/^\d+$/.test(w));
  const partial = restaurants.filter((r) => base(r).length >= 2 && line.includes(` ${base(r).join(" ")} `));
  // "Spice House 7" must not quietly become "Spice House 64": a different number means a different place.
  if (partial.length && !tokens.some((t) => /^\d+$/.test(t))) return { hits: partial, used: base(partial[0]!), exact: false };
  return { hits: [], used: [], exact: false };
}

// ---------- search ----------

// Words that describe the user's limits, not food. Models often type them into the search box ("jain gluten free").
const DIET_WORDS: Record<string, Diet> = { jain: "jain", veg: "veg", vegetarian: "veg", veggie: "veg", eggetarian: "eggetarian", eggitarian: "eggetarian" };
const ALLERGEN_STEMS = new Set(ALLERGEN_WORDS.map(stem));
const LIMIT_WORDS = new Set(["free", "allergic", "allergy", "allergie", "friendly", "option", "safe", "suitable"]);
const NEGATORS = new Set(["no", "without", "avoid", "allergic", "minus"]);

/**
 * Turns limit words in a search into filters: "jain" tightens the diet, "gluten free", "no dairy" and
 * "allergic to soy" add allergens. Before this, "jain gluten free" found no dish called that, and a model
 * told a Jain user with a gluten allergy that Pune had nothing for her. It had 105 safe dishes.
 * Limits can only tighten, so a word read here can never let an unsafe dish through.
 */
export function liftLimits(tokens: string[]): { food: string[]; diet?: Diet; allergens: string[]; lifted: string[] } {
  const food: string[] = [], allergens: string[] = [], lifted: string[] = [];
  let diet: Diet | undefined;
  tokens.forEach((w, i) => {
    const prev = tokens[i - 1] ?? "", next = tokens[i + 1] ?? "";
    const negated = NEGATORS.has(prev) || (prev === "to" && tokens[i - 2] === "allergic");
    if (ALLERGEN_STEMS.has(w) && (negated || ["free", "allergy", "allergie"].includes(next))) {
      allergens.push(...normaliseAllergens([w]));
      lifted.push(next === "free" ? `${w} free` : `no ${w}`);
      return;
    }
    if (DIET_WORDS[w] && prev !== "non") { diet = stricterDiet(diet ?? "nonveg", DIET_WORDS[w]); lifted.push(w); return; }
    if (LIMIT_WORDS.has(w)) return;
    food.push(w);
  });
  return { food, diet, allergens, lifted };
}

export interface SearchInput {
  query?: string; cuisine?: string; diet?: Diet; exclude_allergens?: string[]; exclude_words?: string[]; max_price?: number; min_rating?: number;
  max_eta_minutes?: number; min_spice?: number; max_spice?: number; include_closed?: boolean;
  sort_by?: "best" | "price" | "eta" | "rating"; limit?: number; dishes_per_restaurant?: number;
}
/** "Pani Puri (Large)" is still Pani Puri. */
export const plainName = (name: string): string => name.replace(/ \((Regular|Large|Special|Combo)\)$/, "");
/** A dislike is a phrase in the name: "masala dosa" also rules out Mysore Masala Dosa. */
const disliked = (name: string, phrases: string[] | undefined): boolean => {
  const line = ` ${words(name).join(" ")} `;
  return (phrases ?? []).some((p) => { const w = words(p); return w.length > 0 && (line.includes(` ${w.join(" ")} `) || w.some((x) => (SYNONYMS[x] ?? []).some((alt) => line.includes(` ${alt} `)))); });
};
interface Hit { r: Restaurant; d: Dish; eta: number; score: number }

// Ranking: 60% dish rating, 40% restaurant rating, minus a little for slow delivery.
const score = (h: { r: Restaurant; d: Dish; eta: number }, limits: Limits): number => h.d.rating * 0.6 + h.r.rating * 0.4 - h.eta / 60 - (isNearAllergen(h.d, limits) ? 3 : 0);
/** Different allergens, but often cooked side by side. The label allows these dishes, so they stay orderable, just never as our first idea. */
const NEIGHBOURS = [["peanut", "tree_nut"], ["fish", "shellfish"]] as const;
const isNearAllergen = (d: Dish, l: Limits): boolean =>
  NEIGHBOURS.some(([a, b]) => (l.allergens.includes(a) && d.allergens.includes(b)) || (l.allergens.includes(b) && d.allergens.includes(a)));
// The four ways to sort the results.
const SORTERS: Record<NonNullable<SearchInput["sort_by"]>, (a: Hit, b: Hit) => number> = {
  best: (a, b) => b.score - a.score,
  price: (a, b) => a.d.price - b.d.price || b.score - a.score,
  eta: (a, b) => a.eta - b.eta || b.score - a.score,
  rating: (a, b) => b.d.rating - a.d.rating || b.score - a.score,
};

// The search itself. The steps are listed at the top of this file.
export async function search(db: Db, user: User, input: SearchInput) {
  // Step 1: every restaurant and dish in the user's city.
  const all = await db.query<Restaurant>(`SELECT ${R_COLS} FROM restaurants WHERE city = $1 ORDER BY id`, [user.city]);
  const dishes = await db.query<Dish>(`SELECT ${D_COLS} FROM dishes WHERE restaurant_id = ANY($1) ORDER BY id`, [all.map((r) => r.id)]);
  const byId = new Map(all.map((r) => [r.id, r]));

  const spoken = words(input.query ?? "");
  const named = mentionedRestaurants(spoken, all);
  // Cut the name out once, where it stands: in "masala dosa from Dosa Junction 7" the first "dosa" is still food.
  if (named.used.length) spoken.splice(` ${spoken.join(" ")} `.split(` ${named.used.join(" ")} `)[0]!.trim().split(" ").filter(Boolean).length, named.used.length);
  // Diet and allergy words in the query become limits. They stack on the profile and can only tighten it.
  const fromQuery = liftLimits(spoken);
  const limits = tighten(user, { diet: stricterDiet(fromQuery.diet ?? "nonveg", input.diet), allergens: [...(input.exclude_allergens ?? []), ...fromQuery.allergens] });
  // Restaurant names here are random ("Biryani Hub 96" sells seafood), so a food word must match the food, not the sign.
  const vocabulary = new Set([...dishes.flatMap((d) => words(d.name)), ...all.flatMap((r) => words(r.cuisine)), ...(await foodVocabulary(db))]);
  const terms = foodWords(fromQuery.food.join(" ")).map((w) => (vocabulary.has(w) || FOOD_ALIASES.has(w) ? w : (closestWord(w, vocabulary) ?? w)));
  // Does one typed word match this dish's name or cuisine?
  const matches = (term: string, r: Restaurant, d: Dish): boolean => {
    const alts = (SYNONYMS[term] ?? [term]).map(stem);
    const food = [...words(d.name), ...words(r.cuisine)];
    if (alts.some((a) => food.includes(a))) return true;
    return !alts.some((a) => vocabulary.has(a)) && words(r.name).includes(term);
  };

  // Every dish with its delivery time and score, without the ones the user dislikes.
  const pool: Hit[] = dishes
    .filter((d) => !disliked(d.name, input.exclude_words))
    .map((d) => { const r = byId.get(d.restaurant_id)!; const eta = d.prep_minutes + travelMinutes(distanceKm(user, r)); return { r, d, eta, score: score({ r, d, eta }, limits) }; })
    .filter((h) => (!named.hits.length || named.hits.includes(h.r)) && (!input.cuisine || cuisineMatches(h.r.cuisine, input.cuisine)));

  // Step 2: match the words. If nothing matches fully, take the closest and say so.
  let match: "exact" | "closest" | "none" = "exact";
  let found = pool.filter((h) => terms.every((t) => matches(t, h.r, h.d)));
  if (!found.length && terms.length > 0) {
    const scored = pool.map((h) => ({ h, n: terms.filter((t) => matches(t, h.r, h.d)).length })).filter((x) => x.n > 0);
    const top = Math.max(0, ...scored.map((x) => x.n));
    found = scored.filter((x) => x.n === top).map((x) => x.h);
    match = found.length ? "closest" : "none";
  } else if (!found.length) match = "none";

  // Step 3: drop closed places, then unsafe dishes. Remember why each one was dropped.
  const open = found.filter((h) => input.include_closed || acceptsOrders(h.r));
  const blocked = new Map<string, { reason: string; cuisine: string; close: boolean }>();
  const safe = open.filter((h) => {
    const b = checkDish(h.d, limits);
    if (b) blocked.set(plainName(h.d.name), { reason: b.reason.replace(h.d.name, plainName(h.d.name)), cuisine: h.r.cuisine, close: dietAllows(limits.diet, h.d.dish_class) });
    return !b;
  });
  // Step 4: apply the limits and sort.
  const withinLimits = (h: Hit) =>
    (input.max_price === undefined || h.d.price <= input.max_price) && (input.min_rating === undefined || h.r.rating >= input.min_rating) &&
    (input.max_eta_minutes === undefined || h.eta <= input.max_eta_minutes) &&
    (input.min_spice === undefined || h.d.spice_level >= input.min_spice) && (input.max_spice === undefined || h.d.spice_level <= input.max_spice);
  const fits = safe.filter(withinLimits).sort(SORTERS[input.sort_by ?? "best"]);

  // Nothing to offer: list up to three real dishes this user can order, from the asked-for cuisine first, so a
  // model never has to invent one. On the live site a model offered "Samosa", which no place in Bengaluru sells.
  const wantedCuisines = new Set([...blocked.values()].map((b) => b.cuisine).concat(input.cuisine ? [input.cuisine] : []));
  const seen = new Set<string>();
  const alternatives = fits.length ? [] : dishes
    .map((d) => { const r = byId.get(d.restaurant_id)!; const eta = d.prep_minutes + travelMinutes(distanceKm(user, r)); return { r, d, eta, score: score({ r, d, eta }, limits) }; })
    .filter((h) => acceptsOrders(h.r) && !checkDish(h.d, limits) && !disliked(h.d.name, input.exclude_words) && withinLimits(h))
    .sort((a, b) => Number(wantedCuisines.has(b.r.cuisine)) - Number(wantedCuisines.has(a.r.cuisine)) || b.score - a.score)
    .filter((h) => !seen.has(plainName(h.d.name)) && seen.add(plainName(h.d.name)))
    .slice(0, 3)
    .map((h) => ({ restaurant_id: h.r.id, restaurant_name: h.r.name, cuisine: h.r.cuisine, ...dishView(h.d, h.eta - h.d.prep_minutes) }));

  // Put the dishes back under their restaurants for the answer.
  const grouped = new Map<string, Hit[]>();
  for (const h of fits) grouped.set(h.r.id, [...(grouped.get(h.r.id) ?? []), h]);
  const restaurants = [...grouped.values()].slice(0, input.limit ?? 5).map((hits) => {
    const view = restaurantView(hits[0]!.r, user);
    return { ...view, eta_minutes: Math.min(...hits.map((h) => h.eta)), matching_dishes: hits.slice(0, input.dishes_per_restaurant ?? 4).map((h) => dishView(h.d, view.travel_minutes)) };
  });

  return {
    match: restaurants.length ? match : ("none" as const),
    note: explain({ named: named.hits, input, terms, match, found, open, safe, fits, all, user, blocked }),
    restaurants,
    total_matching_dishes: fits.length,
    // Dishes that fit the diet but hit an allergy come first: they are the ones the user really meant.
    blocked_for_you: [...blocked].sort((a, b) => Number(b[1].close) - Number(a[1].close)).slice(0, 5).map(([name, { reason, cuisine }]) => ({ name, cuisine, reason })),
    applied_limits: limits,
    limits_from_query: fromQuery.lifted,
    safe_alternatives: alternatives,
  };
}
export type SearchResult = Awaited<ReturnType<typeof search>>;

/** One plain sentence on why the result looks the way it does, so an agent does not have to guess. */
function explain(x: {
  named: Restaurant[];   input: SearchInput; terms: string[]; match: string; found: Hit[]; open: Hit[]; safe: Hit[]; fits: Hit[];
  all: Restaurant[]; user: User; blocked: Map<string, { reason: string; close: boolean }>;
}): string {
  const wanted = x.terms.join(" ") || x.input.cuisine || "that";
  const cuisines = [...new Set(x.all.filter(acceptsOrders).map((r) => r.cuisine))].sort().join(", ");
  if (x.fits.length) {
    if (x.match === "closest") return `Nothing in ${x.user.city} matches "${wanted}" exactly. These are the closest dishes. Say so and check with the user before adding one.`;
    return `${x.fits.length} dishes fit every limit.`;
  }
  if (!x.found.length && x.named.length) return `${x.named.map((r) => r.name).join(" and ")} does not have "${wanted}".`;
  if (!x.found.length) return `Nothing in ${x.user.city} matches "${wanted}". Cuisines open here now: ${cuisines}.`;
  if (!x.open.length) return `${[...new Set(x.found.map((h) => h.r.name))].slice(0, 3).join(", ")} ${x.input.query ? "is the only match and" : ""} is closed right now and cannot take orders.`.replace(" is the only match and is closed", " is closed");
  if (!x.safe.length) return `Every match for "${wanted}" is ruled out by the user's diet or allergies (${[...x.blocked.values()].sort((a, b) => Number(b.close) - Number(a.close)).slice(0, 2).map((b) => b.reason).join("; ")}). Offer something else.`;
  const cheapest = Math.min(...x.safe.map((h) => h.d.price));
  const fastest = Math.min(...x.safe.map((h) => h.eta));
  const what = x.terms.length || x.input.cuisine ? `dishes match "${wanted}"` : "dishes are open to this user";
  return `${x.safe.length} safe ${what}, but none fits the price, time, rating and spice limits together. Cheapest is ₹${cheapest}, fastest is ${fastest} minutes.`;
}

let vocab: string[] | undefined;
/** Every word used in a dish or cuisine name in any city, so "biryani" is known as food even in a city without biryani. */
export async function foodVocabulary(db: Db): Promise<string[]> {
  if (vocab) return vocab;
  const rows = await db.query<{ t: string }>("SELECT DISTINCT name AS t FROM dishes UNION SELECT DISTINCT cuisine FROM restaurants");
  return (vocab = [...new Set(rows.flatMap((r) => words(r.t)).filter((w) => !STOP_STEMS.has(w)))]);
}

// ---------- menu ----------

export interface MenuInput { restaurant_id: string; diet?: Diet; exclude_allergens?: string[]; exclude_words?: string[]; max_price?: number; min_spice?: number; max_spice?: number }

// One restaurant's menu, split into "you can order" and "blocked, and why".
export async function menu(db: Db, user: User, input: MenuInput) {
  const r = await getRestaurant(db, input.restaurant_id);
  const limits: Limits = tighten(user, { diet: input.diet, allergens: input.exclude_allergens });
  const rows = await db.query<Dish>(`SELECT ${D_COLS} FROM dishes WHERE restaurant_id = $1 ORDER BY id`, [r.id]);
  const view = restaurantView(r, user);
  const wanted = rows.filter((d) => !disliked(d.name, input.exclude_words) && (input.max_price === undefined || d.price <= input.max_price) &&
    (input.min_spice === undefined || d.spice_level >= input.min_spice) && (input.max_spice === undefined || d.spice_level <= input.max_spice));
  const checked = wanted.map((d) => ({ d, block: checkDish(d, limits) }));
  const note = !view.is_open ? "This restaurant is closed and cannot take orders now."
    : !view.delivers_to_you ? `This restaurant is in ${r.city} and does not deliver to ${user.city}.`
    : `${checked.filter((c) => !c.block).length} of ${wanted.length} dishes suit this user.`;
  return {
    restaurant: view, note,
    dishes: checked.filter((c) => !c.block).map((c) => dishView(c.d, view.travel_minutes)),
    blocked_for_you: checked.filter((c) => c.block).map((c) => ({ dish_id: c.d.id, name: c.d.name, reason: c.block!.reason })),
  };
}
export type MenuResult = Awaited<ReturnType<typeof menu>>;
