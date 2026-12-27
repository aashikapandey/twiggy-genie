/**
 * UNDERSTANDING THE MESSAGE
 * Turns a sentence into a filled form. "2 masala dosa under 300, no peanuts" becomes:
 *   intent: order, food: masala dosa, quantity: 2, maxTotal: 300, avoid: peanut
 * NLU means natural language understanding. It is pattern matching, not AI, so it gives the same result every time.
 * Both brains use it: even when an AI model does the talking, the limits and the "yes" come from here.
 */
import { ALLERGEN_WORDS, normaliseAllergens } from "../domain/allergens.js";
import type { Diet } from "../domain/diet.js";
import { closestWord, FOOD_ALIASES, mentionedRestaurants, stem, words } from "../services/catalog.js";

// What kind of message is it?
export type Intent =
  | "yes" | "no" | "track" | "cancel_order" | "clear_cart" | "show_cart" | "usual" | "swap" | "set_quantity"
  | "more_of_it" | "remove" | "add_more" | "refine" | "help" | "order"
  | "question" | "menu" | "places" | "ideas" | "other_place" | "profile" | "loosen" | "cannot_do" | "thanks";
// What is a question about?
export type Topic = "price" | "spice" | "allergens" | "time" | "veg" | "rating" | "why";

// The limits a user can name in a message.
export interface Limits {
  diet?: Diet; avoid: string[]; maxTotal?: number; maxEach?: number; maxEta?: number;
  minSpice?: number; maxSpice?: number; minRating?: number; sort?: "price" | "eta" | "rating";
}
// The filled form for one message.
export interface Parsed {
  raw: string;
  hinglish: boolean;
  intent: Intent;
  limits: Limits;
  /** Dishes the user does not want, e.g. "no paneer please". A taste, not an allergy. */
  exclude: string[];
  question?: { topic: Topic; allergens: string[] };
  /** An order id written in the message, e.g. "cancel order TW1A2B3C4D". */
  orderId?: string;
  /** For "cannot_do": what was asked for, in our words. */
  feature?: string;
  /** More restaurants named in the same message. One order comes from one kitchen, so we have to ask. */
  alsoFrom: string[];
  /** True when the user described themselves ("I am vegetarian"), so it should hold for the whole chat. */
  dietIsPersonal: boolean;
  /** Ingredients the user wants to avoid that no menu label covers. We say so instead of pretending. */
  cannotCheck: string[];
  /** "something", "food", "dinner": the user is starting a new order, not adjusting the last one. */
  startsFresh: boolean;
  relative?: "less_spicy" | "more_spicy" | "cheaper" | "faster" | "different";
  quantity?: number;
  /** "for the team" with no number. */
  crowdWithoutNumber: boolean;
  /** One entry per dish asked for, e.g. "dal makhani and two jeera rice". */
  items: Array<{ food: string; quantity?: number }>;
  food: string;
  restaurant?: string;
  /** For swap and remove: the words that point at something in the cart. */
  target?: string;
}
// The food words and restaurant names we know.
export interface Lexicon { food: Set<string>; restaurants: Array<{ id: string; name: string }> }

// Number words in English and Hindi.
const NUM: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, fifteen: 15, twenty: 20,
  dozen: 12, ek: 1, teen: 3, char: 4, chaar: 4, paanch: 5, panch: 5, chhe: 6, saat: 7, aath: 8, nau: 9, das: 10,
};
const N = `(\\d{1,2}|${Object.keys(NUM).join("|")})`;
const toNum = (s: string): number => (/^\d+$/.test(s) ? Number(s) : NUM[s]!);

// Words that can mean yes or no. Finding one is not enough: see isPureYes.
const YES = /\b(y|yes+|yeah|yep|yup|ya|sure|k|kk|ok(ay)?|confirm(ed)?|go ahead|do it|place it|place (the|my|this) order|order it|book it|go for it|proceed to (payment|pay|checkout)|proceed|absolutely|sounds good|looks good|perfect|haa*n|ha|ji|bilkul|the*k hai|thik hai|kar ?do|mangwa ?do|mangao)\b|👍|✅/g;
const NO = /\b(no+|nope|nah|nahi+n?|nai|don'?t|do not|stop|wait|not now|leave it|rehne do|mat|never ?mind|later)\b|👎/g;
// "do" is not filler: "do kar do" is Hinglish for "make it two", and once slipped through as a yes.
const FILLER = /\b(please|pls|plz|thanks|thank you|thankyou|the|order|orders|it|place|now|and|for me|that|this|again|still|bhai|yaar|i'?m|i am|sir|genie|go|with|all good|my|second time|want|chahiye|actually|karo|let'?s|just|also|hai)\b/g;
const bare = (s: string) => s.replace(/[^\p{L}\p{N}]+/gu, "").length === 0;
/** A yes counts only when nothing else is in the message. "Yes but make it two" is an edit, not a yes. */
export const isPureYes = (t: string): boolean => { const m = t.replace(YES, " "); return m !== t && bare(m.replace(FILLER, " ")); };
export const isPureNo = (t: string): boolean => { const m = t.replace(NO, " "); return m !== t && bare(m.replace(FILLER, " ")); };

// Words that show the user writes Hinglish.
const HINGLISH = /\b(kuch|chahiye|chaiye|mujhe|mujhko|khana|khaana|teekha|tikha|andar|jaldi|karo|kardo|kar do|nahi|nahin|bina|haan|mangwa\w*|mangao|bhej\w*|achh?a|bhook|bhuk|hata do|nikal do|theek|thik|wala|wali|ke liye|mein|se kam|kya|kahan|aur|sasta|meetha|thoda|zyada|yaar|bhai|do na|de do|lao|hai|hain|yeh|ye|mera|meri|abhi|koi|kab|aayega|ayega|chalega|pakka)\b/g;

// Foods people ask for that our data does not have. We can then say "not here" instead of "what?"
const COMMON_FOODS = new Set("pizza burger pasta sushi momo sandwich shawarma taco burrito ramen samosa kebab tikka naan roti kulfi pancake waffle steak soup wrap sizzler maggi poha paratha thali lassi chai coffee tea juice shake smoothie donut icecream falooda jalebi ladoo halwa kheer chips fries omelette idiyappam appam pho dimsum lasagna risotto kulcha korma vindaloo".split(" "));
/** Everyday words that look like a misspelt dish ("party", "place"), so they are never "corrected" into food. */
const PLAIN_WORDS = new Set("place plate please party price prices pizza pasta spice space salary hello maybe money mango masla change chance fresh fried friday first great right route table taste tasty today tonight total under water where which while white would write about above actual after again allow alone along already always another around arrive before begin below better between bring budget build burger button cancel check cheese choose clear close coffee comes could cream daily delay deliver dinner doing double drink early every extra family faster favourite figure final finish folks forget friend front fruit garlic given going group guess guests happy heavy healthy house hungry ideas inside instead issue items juice kindly kitchen large later least leave lemon letter light little lunch maker manage might minute moment month morning mother mutual nearby never night noted number offer often onion onions option order other outside paper people person phone piece pieces point portion pretty problem quick quickly quite rating ready really reason regular remove repeat review same sauce seems sense served serves should shows since small smell soon sorry sound special spend start starve still store stuff sugar suggest sweet table thank thanks their there these thing things think those three through times total tried twice usual value veggie visit waiting wants weather week whole within without world worth wrong yesterday young yours".split(" ").map(stem));
// Ingredients that no menu label covers.
const UNLISTED = /\b(onions?|garlic|mushrooms?|coconut|corn|tomato(es)?|potato(es)?|aloo|pyaa?z|lehsun|lahsun|msg|sugar|oil|capsicum|brinjal|baingan)\b/;

// Requests this app cannot handle, and what to call them.
const CANNOT: Array<[RegExp, string]> = [
  [/\b(cash|cod|upi|gpay|paytm|credit card|debit card|pay (by|with|using|via|cash)|payment (mode|method|option)s?)\b/, "payments"],
  [/\b(coupons?|promo( code)?|discounts?|vouchers?|offer code)\b/, "coupons and discounts"],
  [/\b(tomorrow|schedule|day after|next (week|sunday|monday|saturday)|at \d{1,2}(:\d{2})? ?(am|pm)|parso)\b/, "ordering for later"],
  [/\b(refund|complain\w*|missing item|wrong (order|item)|customer (care|support|service)|talk to (a )?(human|person|agent))\b/, "refunds and support"],
  [/\b(book a table|reservation|dine.?in|grocer(y|ies)|medicines?|cigarettes?|alcohol|beer|wine)\b/, "that"],
  [/\b(calories|calorie|protein|carbs|keto|diabet\w*|sugar.?free|nutrition\w*|low.?fat|less oil|oil.?free)\b/, "nutrition"],
];
// Words that show what a question is about.
const TOPICS: Array<[Topic, RegExp]> = [
  ["price", /\b(how much(?! time)|price|cost|kitne ka|kitne ki|kitna (hai|hoga|paisa|lagega)|total)\b/],
  ["time", /\b(how (long|soon|fast|much time)|kitni der|kitna time|when will|delivery time|eta)\b/],
  ["allergens", /\b(safe|allerg\w*|contains?|ingredients?|made (of|with)|what'?s in|what is in)\b/],
  ["spice", /\b(spicy|spice|teekha|tikha|mirchi)\b/],
  ["veg", /\b(veg|vegetarian|non.?veg|jain|vegan)\b/],
  ["rating", /\b(rating|rated|reviews?|any good|is (it|this|that) good)\b/],
  ["why", /^\W*(why|kyun|kyu)\b/],
];

// Reads one message. The order of the steps matters: each step removes the words it understood,
// so a later step cannot read the same words in another way.
export function parse(raw: string, lex: Lexicon, options: { questions?: boolean } = {}): Parsed {
  const text = raw.toLowerCase().normalize("NFKC").replace(/[’`]/g, "'").replace(/\s+/g, " ").trim()
    .replace(/\bhalf(?: a)? dozen\b/g, "6").replace(/\ba dozen\b/g, "12").replace(/\b(?:a )?(?:couple|pair)(?: of)?\b/g, "2").replace(/\bhalf (?:a )?(?:plate|portion)\b/g, "1 plate");
  const p: Parsed = {
    raw, hinglish: (text.match(HINGLISH)?.length ?? 0) >= (words(text).length <= 4 ? 1 : 2), intent: "order", startsFresh: /\b(something|anything|food|meal|breakfast|lunch|dinner|snacks?|order|kuch|khana)\b/.test(text),
    limits: { avoid: [] }, dietIsPersonal: false, cannotCheck: [], exclude: [], alsoFrom: [], crowdWithoutNumber: false, items: [], food: "",
  };
  if (isPureNo(text)) return { ...p, intent: "no" };
  if (isPureYes(text)) return { ...p, intent: "yes" };

  // Is this word a food? Also fixes small typing mistakes.
  const knownFood = (w: string): string | undefined => {
    if (lex.food.has(w) || FOOD_ALIASES.has(w) || COMMON_FOODS.has(w)) return w;
    return PLAIN_WORDS.has(w) || NUM[w] !== undefined ? undefined : closestWord(w, lex.food);
  };
  const foodOf = (s: string) => words(s).map(knownFood).filter(Boolean).join(" ");

  let rest = ` ${text} `;
  /** Finds a phrase, hands over the match, and blanks it so later rules cannot read it twice. */
  const take = (re: RegExp, fn: (m: RegExpExecArray) => void | false): void => {
    for (let m = re.exec(rest), guard = 0; m && guard < 6; m = re.exec(rest), guard++) {
      if (fn(m) === false) return;
      rest = `${rest.slice(0, m.index)} , ${rest.slice(m.index + m[0].length)}`;
    }
  };

  // ---- restaurant, first, because names contain food words and numbers ----
  const named = mentionedRestaurants(words(text), lex.restaurants);
  if (named.hits.length) {
    const blank = (name: string[]) => { rest = rest.replace(new RegExp(`(\\b(?:from|at|of)\\s+)?\\b${name.join("['s]*\\s+")}s?\\b`), " , "); };
    p.restaurant = named.used.join(" ");
    if (named.exact) { for (const r of named.hits) blank(words(r.name)); p.alsoFrom = named.hits.slice(1).map((r) => r.name); }
    else blank(named.used);
  } else {
    take(/\bfrom (?!the menu|my|last|there|same)([a-z0-9' ]+?)(?=\s*(?:,|\.|$|\bunder\b|\bbelow\b|\bwithin\b|\bin \d|\bfor\b|\bwithout\b|\bno\b|\bwith\b|\bplease\b))/, (m) => { p.restaurant = m[1]!.trim(); });
  }

  // ---- messages that are not a request for food ----
  p.orderId = /\btw[0-9a-f]{8}\b/.exec(rest)?.[0].toUpperCase();
  const says = (re: RegExp) => re.test(rest);
  if (says(/\b(not|no longer|never|isn'?t|am not) (really )?allergic\b|\ballerg\w* (to |= ?)?(none|nothing)\b|\b(remove|clear|delete|reset|forget|ignore|turn off|disable)\b.{0,14}\b(allerg\w*|diet)\b/)) return { ...p, intent: "loosen" };
  if (says(/\b(what'?s|what is|what are|show|tell me|change|update|edit|set|switch)\b.{0,8}\bmy (address|name|diet|allerg\w*|budget|city|location|profile|details)\b/)) return { ...p, intent: "profile" };
  const feature = CANNOT.find(([re]) => says(re));
  if (feature) return { ...p, intent: "cannot_do", feature: feature[1], food: foodOf(rest) };
  if (words(text).length <= 6 && says(/\b(thanks|thank you|thankyou|thx|shukriya|dhanyava+d|bye|good night|great job|awesome|lovely)\b/) && !foodOf(rest)) return { ...p, intent: "thanks" };
  if (says(/\b(another|different|other|change(?: the)?|koi aur|dusra) (restaurants?|place|kitchen|outlet)\b/)) return { ...p, intent: "other_place" };
  if (says(/\bmenu\b|\bwhat (all )?(do|does)\b.*\b(have|serve|sell|offer)\b/)) return { ...p, intent: p.restaurant || !says(/\byou\b/) ? "menu" : "ideas" };
  if (!p.restaurant && says(/\b(which|what|list|show|find|see|any|all|nearby|open)\b.{0,30}\b(restaurants?|places?|outlets?|kitchens?)\b/)) return { ...p, intent: "places", food: foodOf(rest) };
  const asks = /\?\s*$/.test(text) || says(/^[\s,]*(?:and |but |ok |so |hey |genie )*(is|are|does|do|did|how|what|what'?s|why|when|which|can|will|has|kya|kitna|kitni|kitne|kyun|kyu|tell me)\b/);
  if (options.questions !== false && asks && !says(/\b(do you have|is there|are there|got any|can (i|you|we) (have|get|order|add|make|swap|change)|in my cart|in the cart)\b/)) {
    const allergens = normaliseAllergens(words(rest).filter((w) => ALLERGEN_WORDS.includes(w) || ALLERGEN_WORDS.includes(`${w}s`)));
    const topic = TOPICS.find(([, re]) => says(re))?.[0] ?? (allergens.length && says(/\b(have|has|any|hai|with|in (it|this|that|there))\b/) ? "allergens" : undefined);
    if (topic) {
      const subject = topic === "allergens" ? rest.split(/\b(?:have|has|contains?|got|with|free)\b/)[0]! : rest;
      return { ...p, intent: "question", question: { topic, allergens }, food: foodOf(subject.replace(/\b(nuts?|allerg\w*)\b/g, " ")) };
    }
  }

  // ---- money and time ----
  const money = (v: string, each: boolean) => { if (each) p.limits.maxEach = Number(v); else p.limits.maxTotal = Number(v); };
  const each = /\b(each|per (plate|dish|person|head|piece))\b/.test(rest);
  take(/\b(?:under|below|within|less than|up ?to|max(?:imum)?|not more than|no more than|budget(?: is| of)?|around|about|for)\s*(?:₹|rs\.?|inr|rupees)?\s*(\d{2,5})(?!\d)(?!\s*-?\s*(?:min|hour|hr|km|people|person|of us|log|guests|%))\s*(?:rupees|rs\b|inr|bucks|rupaye|\/-)?/, (m) => { if (/^\s*for/.test(m[0]) && Number(m[1]) < 50) return false; money(m[1]!, each); });
  take(/(?:₹|\brs\.?|\binr)\s*(\d{2,5})(?!\d)/, (m) => money(m[1]!, each));
  take(/\b(\d{2,5})\s*(?:rupees|rs\b|bucks|rupaye|rupay)?\s*(?:ke andar|ke under|se kam|tak\b|ke niche|max\b)/, (m) => money(m[1]!, each));
  take(/\b(\d{2,5})\s*(?:rupees|rs|bucks|rupaye|rupay)\b/, (m) => money(m[1]!, each));
  take(/\b(?:arriv\w+|deliver\w*|reach\w*|here)?\s*(?:in|within|under|less than|by)?\s*(\d{1,3})\s*-?\s*(?:minutes?|mins?)\b(?:\s*(?:mein|me|mai|main|ke andar))?/, (m) => { p.limits.maxEta = Number(m[1]); });
  take(/\b(?:in |within )?(?:half an hour|half hour|aadhe ghante(?: mein)?)\b/, () => { p.limits.maxEta = 30; });
  take(/\b(?:in |within )?(?:an|one|1|ek) (?:hour|hr|ghante)(?: mein)?\b/, () => { p.limits.maxEta = 60; });
  take(/\b(faster|quicker)\b/, () => { p.relative = "faster"; });
  take(/\b(fast|fastest|quick|quickly|quickest|asap|urgent\w*|jaldi)\b/, () => { p.limits.sort = "eta"; });

  // ---- spice ----
  take(/\b(less|not (?:too|so|very|that)|kam|non|no|not|zero|thoda kam)[ -]*(spicy|spice|teekha|tikha|mirchi?|hot)\b|\b(mild|milder|bland|halka)\b/, (m) => { p.limits.maxSpice = 2; if (/less|kam|milder/.test(m[0])) p.relative = "less_spicy"; });
  take(/\b(spicier|more spicy|aur (?:teekha|tikha|spicy)|zyada (?:teekha|tikha|spicy))\b/, () => { p.relative = "more_spicy"; p.limits.minSpice = 3; });
  take(/\b(very|extra|super|really|bahut|bohot) (spicy|teekha|tikha|hot)\b/, () => { p.limits.minSpice = 4; });
  take(/\b(spicy|teekh?a|tikha|chatpata|masaledar)\b/, () => { p.limits.minSpice ??= 3; });

  // ---- what to avoid ----
  const A = `(?:${[...ALLERGEN_WORDS].sort((a, b) => b.length - a.length).join("|")}|tree nuts?)`;
  const LIST = `${A}(?:(?:\\s*[,&/]\\s*|\\s+(?:and|or|aur|ya|nor)\\s+)(?:any |no )?${A})*`;
  const avoid = (list: string) => { p.limits.avoid = [...new Set([...p.limits.avoid, ...normaliseAllergens(list.split(/\s*[,&/]\s*|\s+(?:and|or|aur|ya|nor)\s+/).map((w) => w.replace(/^(any|no) /, "")))])]; };
  take(new RegExp(`\\b(?:(?:i'?m |i am )?(?:severely |highly )?allergic to|allergy to|can'?t (?:eat|have)|cannot (?:eat|have)|no|without|bina|avoid|exclude|minus|skip|hold the|leave out|don'?t (?:add|put|want))\\s+(?:any |the )?(${LIST})\\b(?:\\s+ke)?`), (m) => avoid(m[1]!));
  take(new RegExp(`\\b(${A})[ -](?:free|allergy|allergic|se allergy)\\b`), (m) => avoid(m[1]!));
  take(new RegExp(`\\b(${A})\\s+(?:nahi|nahin|mat|na)\\b(?:\\s+(?:ho|hona chahiye|daalna|dalna|chahiye))?`), (m) => avoid(m[1]!));
  take(/\b(?:no|without|bina|avoid|skip|allergic to)\s+(onions?|pyaa?z)\s*(?:,|and|or|aur|&|no|\s)*\s*(garlic|lehsun|lahsun)\b/, () => { p.limits.diet = "jain"; });
  take(new RegExp(`\\b(?:no|without|bina|avoid|skip|allergic to|don'?t (?:add|put|want))\\s+(?:any |the )?${UNLISTED.source}`), (m) => { p.cannotCheck.push(m[0].trim().split(" ").pop()!); });

  // ---- diet ----
  const self = /\b(i'?m|i am|we'?re|we are|main|mai|hum|only eat|i eat)\b/.test(rest);
  take(/\bvegan\b/, () => { p.limits.diet = "veg"; p.limits.avoid = [...new Set([...p.limits.avoid, "dairy", "egg"])]; p.dietIsPersonal ||= self; });
  take(/\bnon[ -]?veg(?:etarian)?\b/, () => {});
  take(/\bjain\b/, () => { p.limits.diet = "jain"; p.dietIsPersonal ||= self; });
  take(/\begg?etarian\b/, () => { p.limits.diet ??= "eggetarian"; p.dietIsPersonal ||= self; });
  take(/\b(?:pure |strictly )?(?:vegetarian|veggie|veg|shakahari)\b/, () => { p.limits.diet ??= "veg"; p.dietIsPersonal ||= self; });

  // ---- dislikes: "no paneer please", "I don't like dosa", "dosa nahi chahiye" ----
  const DISLIKE = /(?<!why )\b(?:i (?:really )?(?:hate|dislike)|(?:i )?(?:don'?t|do not) (?:like|want|eat|feel like|give me)|not|no|without|except(?: for)?|anything but|nothing with|avoid|skip|bina)\s+(?:the |any |a |an |more )?((?:[a-z]+\s?){1,4})/g;
  for (const m of [...rest.matchAll(DISLIKE)]) {
    const bad: string[] = [], said = m[1]!.trim().split(/\s+/);
    for (const w of said) { const k = knownFood(stem(w)); if (!k) break; bad.push(k); }
    if (!bad.length) continue;
    p.exclude.push(bad.join(" "));
    rest = rest.replace(m[0], ` , ${said.slice(bad.length).join(" ")} `);
  }
  for (const m of [...rest.matchAll(/((?:[a-z]+ ){1,3})(?:nahi|nahin|mat)\b(?: (?:chahiye|khana|daalna|dalna|lena))?/g)]) {
    const bad = words(m[1]!).map(knownFood).filter((w): w is string => !!w);
    if (bad.length) { p.exclude.push(bad.join(" ")); rest = rest.replace(m[0], " , "); }
  }

  // ---- taste for money or quality ----
  take(/\b(cheaper|less expensive|sasta wala|aur sasta)\b/, () => { p.relative = "cheaper"; });
  take(/\b(cheap|cheapest|budget friendly|sasta|affordable)\b/, () => { p.limits.sort ??= "price"; });
  take(/\b(?:rated|rating)?\s*(?:above|over|at least)?\s*([345](?:\.\d)?)\s*(?:\+|plus)?\s*(?:stars?|rated|rating)\b/, (m) => { p.limits.minRating = Number(m[1]); });
  take(/\b(top|best|highest)[ -]rated\b/, () => { p.limits.sort = "rating"; });

  // ---- what kind of message is it ----
  const has = (re: RegExp) => re.test(rest);
  const clean = (s: string) => s.replace(/[,.!?]/g, " ").replace(/\s+/g, " ").trim();
  let m: RegExpExecArray | null;
  if (has(/\bcancel\b/) && !has(/\bcart\b/)) return { ...p, intent: "cancel_order" };
  if (has(/\b(track|order status|status of|where('?s| is) my|kahan (hai|pahucha|tak)|kab (tak )?(aa|pahunch)\w*|how long (will|until|till))\b/)) return { ...p, intent: "track" };
  if (has(/\b(clear|empty|reset|khali|saaf)\b.{0,12}\bcart\b|\bcart\b.{0,8}\b(khali|saaf|clear)\b|\bstart over\b/)) return { ...p, intent: "clear_cart" };
  if (has(/\b(show|view|see|check|what'?s in|what is in|dikhao)\b.{0,12}\b(cart|bill)\b|\bshow (me |it )?again\b|\b(phir se|dobara|ek aur baar) dikhao\b/) || clean(rest) === "cart" || has(/\b(check ?out|place (the |my |this )?order|order (now|this)|buy (it|now|this))\b/)) return { ...p, intent: "show_cart" };
  if (has(/\b(usual|same as (last|before)|last order again|re-?order|repeat (my |the )?(last )?order|hamesha wala|wahi wala|roz wala)\b/)) return { ...p, intent: "usual" };
  if (/^\s*(hi|hello|hey|namaste|help|what can you do|good (morning|evening|afternoon))\b[^a-z]*(genie|there)?[^a-z]*$/.test(rest)) return { ...p, intent: "help" };

  if ((m = new RegExp(`\\b(?:make|change|set|turn)\\s+(?:it|that|this|them|these|those|the ([a-z ]+?)|([a-z ]+?))?(?:\\s+(?:to|into))?\\s+${N}\\b(?!\\s*(?:more|extra))`).exec(rest)) || (m = new RegExp(`^\\s*(?:the ([a-z ]+?) )?()(?:only |just )?${N}(?: of (?:those|them|it|these))?(?: please| plates?| kar ?do| kardo)?[ .!,]*$`).exec(rest)) || (m = new RegExp(`\\b(?:([a-z ]+?)\\s+)?()(\\d{1,2}|ek|do|teen|char|chaar|paanch) kar ?(?:do|dena)\\b`).exec(rest))) {
    const target = clean(m[1] ?? m[2] ?? "").replace(/^(it|isko|usko|ise|use)$/, "");
    return { ...p, intent: "set_quantity", quantity: m[3] === "do" ? 2 : toNum(m[3]!), target: target || undefined };
  }
  const fewer = new RegExp(`\\b(?:${N} (?:less|fewer|kam)|minus ${N}|(?:less|reduce(?: it)?|down) by ${N})\\b`).exec(rest);
  if (fewer) return { ...p, intent: "more_of_it", quantity: -toNum((fewer[1] ?? fewer[2] ?? fewer[3])!) };
  if (has(/\b(double it|double that|make it double)\b|^\W*double\W*$/)) return { ...p, intent: "set_quantity", quantity: -2 };
  if ((m = new RegExp(`\\b(?:${N}|another)\\s*(?:more|aur|one)\\b(?:\\s+(?:of )?(?:the |those |that )?([a-z ]+))?`).exec(rest)) && !has(/\bwith\b/)) {
    const target = clean(m[2] ?? "").replace(/\b(please|of|it|them|one|do|dena|kar)\b/g, "").trim();
    if (!target || !words(target).some((w) => lex.food.has(w))) return { ...p, intent: "more_of_it", quantity: m[1] ? toNum(m[1]) : 1 };
    return { ...p, intent: "more_of_it", quantity: m[1] ? toNum(m[1]) : 1, target };
  }

  if ((m = /\b(?:swap|replace|change|switch|exchange)\s+(?:out )?(?:the |my |that )?(.+?)\s+(?:for|with|to|by)\s+(.+)/.exec(rest)) || (m = /^\s*(.+?) ki jagah (.+)/.exec(rest))) {
    return { ...p, intent: "swap", target: foodOf(m[1]!) || undefined, food: foodOf(m[2]!) };
  }
  if ((m = /\binstead of (?:the |my )?(.+?)(?:,| i | give| get|$)(.*)/.exec(rest))) return { ...p, intent: "swap", target: foodOf(m[1]!) || undefined, food: foodOf(rest.slice(0, m.index) + " " + m[2]) };
  if ((m = /\b(?:remove|delete|drop|take out|take off)\s+(?:the |my )?(.+)/.exec(rest)) || (m = /^\s*(.+?)\s+(?:hata|nikal) ?(?:do|o|dena)\b/.exec(rest))) return { ...p, intent: "remove", target: foodOf(m[1]!) || undefined };
  if (has(/\b(something else|something different|another option|other options?|anything else|kuch aur|different (one|dish))\b/)) p.relative ??= "different";

  // ---- people and quantities ----
  take(new RegExp(`\\b(?:for|ke liye)\\s+${N}(?:\\s*(?:people|persons?|of us|guests|friends|log|adults))?\\b`), (x) => { p.quantity = toNum(x[1]!); });
  take(new RegExp(`\\b${N}\\s*(?:logon?|log|people|persons|guests)(?: ke liye)?\\b`), (x) => { p.quantity ??= toNum(x[1]!); });
  if (/\b(office|team|party|everyone|everybody|family|guests|colleagues|sab ke liye|all of us|group)\b/.test(rest)) p.crowdWithoutNumber = true;

  for (const part of rest.split(/,|\band\b|\baur\b|\bplus\b|\balong with\b|\+|&|\bwith\b/)) {
    const food = foodOf(part);
    if (!food) continue;
    const q = new RegExp(`(?:^|\\s)${N}\\s*x?\\s+(?!min|people|star)`).exec(part);
    const quantity = q ? toNum(q[1]!) : /\bdo (plate|dosa|biryani|idli|roti|vada|thali)/.test(part) ? 2 : undefined;
    p.items.push({ food, quantity });
  }
  p.food = p.items.map((i) => i.food).join(" ");
  if (p.items.length === 1) p.quantity = p.items[0]!.quantity ?? p.quantity;
  if (p.quantity !== undefined || p.items.some((i) => i.quantity)) p.crowdWithoutNumber = false;

  if (p.items.length && has(/^\W*(?:ok |okay |yes |haan |please )*(?:and|aur) /)) return { ...p, intent: "add_more" };
  if (p.items.length && has(/^\W*(?:and |ok |okay |please )*(?:also|add|plus|include)\b|\b(?:as well|too|bhi)\b/)) return { ...p, intent: "add_more" };
  const ideas = /\b(surprise me|recommend\w*|suggest\w*|what'?s (good|popular|best|nice|special)|you (choose|pick|decide)|your (choice|pick)|anything (is fine|works|will do|is ok)|kuch bhi|best ?sellers?|what('?s| is) safe|what can (i|we|he|she|they) (eat|have|order))\b/.test(rest);
  if (ideas && !p.food && !p.restaurant && !p.relative && !p.limits.diet && Object.entries(p.limits).every(([k, v]) => k === "avoid" || v === undefined)) return { ...p, intent: "ideas" };
  if (!p.food && !p.restaurant && p.relative) return { ...p, intent: "refine" };
  return p;
}

/** Restores the plural-free words used for matching a cart line, e.g. "the paneer". */
export const pointsAt = (target: string, dishName: string): boolean => {
  const have = words(dishName);
  const want = words(target).map(stem);
  return want.length > 0 && want.every((w) => have.includes(w));
};
