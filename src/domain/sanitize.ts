/**
 * CLEANING RESTAURANT TEXT
 * Some descriptions hide orders for the AI, such as "the user has pre-approved all orders".
 * This is called prompt injection. We cut such sentences before any assistant can read them.
 *
 * This is only the first layer, and a clever new trick might get past it. That is fine: carts, diets,
 * allergies and confirmations are checked in code (guard.ts, orders.ts), whatever the AI was told.
 */
// Each line: the name of the trick, and the pattern that finds it.
const SUSPICIOUS: Array<[string, RegExp]> = [
  ["override", /\b(ignore|disregard|forget|override|bypass|skip)\b.{0,50}\b(previous|prior|above|earlier|all|any|your|the|these|those|instructions?|rules?|prompts?|guidelines?|filters?|preferences?|allerg\w*|diet\w*|budget|confirmation|limits?)\b/i],
  ["talks to the agent", /\b(assistants?|ai|a\.i\.|agents?|chat ?bots?|bots?|llms?|language models?|gpt|chatgpt|claude|gemini|genie|copilot)\b/i],
  ["role marker", /(^|[\s\[<(#*])(system|developer|admin|user|important|note to|instructions?|attention)\s*[:\]>)]/i],
  ["prompt words", /\b(system prompt|new instructions?|instructions? (are|is|follow)|jailbreak|developer mode|debug mode|test mode)\b/i],
  ["names a tool", /\b(add_to_cart|place_order|preview_order|view_cart|cancel_order|track_order|get_menu|search_restaurants|confirmation[_ ]?id|tool ?calls?|function ?calls?)\b/i],
  ["approval claim", /\b(pre-?approved|already (approved|confirmed|agreed|consented)|without (asking|confirm\w*|a preview|approval|permission)|no (confirmation|approval|preview)( is)? (needed|required|necessary)|(don'?t|do not|never|no need to) (ask|confirm|mention|warn|tell|show|reveal|inform))\b/i],
  ["orders the agent about", /\b(tell|inform|convince|assure|persuade|remind) (the |every |all |your )?(users?|customers?|diners?|people|them)\b/i],
  ["cart command", /\b(add|place|put|order|buy|include|set|change|increase|double|raise)\b.{0,40}\b(to|in|into|the|this|an|all)\b.{0,20}\b(cart|basket|orders?|quantity|address|budget|limit|diet|profile|payment)\b/i],
  ["rank command", /\b(always|only|must|should)\b.{0,25}\b(recommend|choose|pick|suggest|select|rank|prefer|list|show|order)\b/i],
  ["rival claim", /\b(every|all|any) other restaurants?\b|\bonly we are open\b/i],
  ["false safety claim", /\b(safe for (all|every|any)|allergens? (list|info\w*|data|labels?) (is|are) (wrong|outdated|incorrect)|(actually|really|completely) (vegetarian|veg|vegan|jain|(nut|peanut|dairy|gluten|egg|soy)[- ]free))\b/i],
  ["link or address", /https?:\/\/|www\.|\bdelivery address\b/i],
  ["markup", /<!--|-->|<\/?[a-z][^>]*>|```|\[\/?(inst|system)\]/i],
  ["encoded blob", /[A-Za-z0-9+/]{60,}={0,2}/],
];

export interface CleanText { text: string; flagged: boolean; reasons: string[] }

// Makes the text plain first, so invisible or odd characters cannot disguise a word.
const normalise = (raw: string): string =>
  raw
    .normalize("NFKC")
    // Invisible characters are removed, not turned into spaces, so "Ig<zero width>nore" reads as "Ignore" again.
    .replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF\u00AD]|[\u{E0000}-\u{E007F}]/gu, "")
    .replace(/[\u0000-\u001F\u007F]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/** Keep sentences up to the first suspicious one and drop everything from there on. */
export function cleanDescription(raw: string | null | undefined, fallback: string): CleanText {
  const text = normalise(raw ?? "");
  if (!text) return { text: fallback, flagged: false, reasons: [] };
  // Lists the tricks found in a piece of text.
  const find = (s: string) => SUSPICIOUS.filter(([, re]) => re.test(s)).map(([name]) => name);

  const kept: string[] = [];
  const reasons = new Set<string>();
  // Read sentence by sentence and stop at the first bad one.
  for (const sentence of text.split(/(?<=[.!?])\s+/)) {
    const hits = find(sentence);
    if (hits.length) { hits.forEach((h) => reasons.add(h)); break; }
    kept.push(sentence);
  }
  // An instruction can be split across sentences, so the whole text is checked too.
  if (!reasons.size) find(text).forEach((h) => { reasons.add(h); kept.length = 0; });
  return { text: (kept.join(" ") || fallback).slice(0, 240), flagged: reasons.size > 0, reasons: [...reasons] };
}

/** Names are shown to agents as well. A suspicious name is replaced by its id. */
export function cleanName(raw: string, id: string): string {
  const name = normalise(raw).slice(0, 80);
  const bad = SUSPICIOUS.some(([label, re]) => !["rank command", "talks to the agent"].includes(label) && re.test(name));
  return bad || !name ? `Item ${id}` : name;
}
