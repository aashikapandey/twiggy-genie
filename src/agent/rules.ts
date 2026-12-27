/**
 * BRAIN 2: THE BUILT-IN RULES
 * No AI model, no cost, same answer every time. Runs when no model is set up, when the model is down or
 * over its limit, and in the evals.
 *
 * rulesBrain() reads like a checklist, from top to bottom: yes or no, then tracking and cancelling,
 * then questions, then changes to the cart, and last a new food request.
 * L(english, hinglish) says one line in the user's language.
 */
import type { Cart } from "../services/cart.js";
import type { DishView, MenuResult, SearchResult } from "../services/catalog.js";
import type { Usual } from "../services/orders.js";
import { plainName as base, stem, words } from "../services/catalog.js";
import type { User } from "../services/users.js";
import type { GatedTools } from "./gate.js";
import type { Outcome } from "./mcpClient.js";
import type { Memory, Option } from "./memory.js";
import { type Parsed, pointsAt } from "./nlu.js";
import { askOrAct, type Decision, isAboutMe } from "./policy.js";
import { answerAbout, type Both, cannotDo, type Facts, LOOSEN, profileText, THANKS } from "./talk.js";

// Everything the brain needs for one message.
export interface Turn { user: User; tools: GatedTools; memory: Memory; parsed: Parsed; say: (text: string) => void; decided: (d: Decision) => void; usuals: () => Promise<Usual[]>; reparse: (text: string, options?: { questions?: boolean }) => Parsed; remember: (p: Parsed) => void;
  /** Set while several edits run from one message: bills are held back and their opening lines collected. */
  batch?: Both[];
}

// 1500 becomes "₹1,500".
const rupees = (n: number) => `₹${n.toLocaleString("en-IN")}`;
// [a, b, c] becomes "a, b or c".
const list = (items: string[], or = "or") => (items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} ${or} ${items.at(-1)}`);

export async function rulesBrain(turn: Turn): Promise<void> {
  // Tool messages are written for any assistant, so they say "the avoid list". Genie is talking to the person.
  const t: Turn = { ...turn, say: (text) => turn.say(text.replaceAll("which is on the avoid list", "which you avoid").replaceAll("does not fit a ", "does not fit your ")) };
  const { memory: m, parsed: p, tools } = t;
  const L = (en: string, hi: string) => t.say(p.hinglish ? hi : en);

  // ---- short answers: yes, no, help, thanks ----
  if (p.intent === "yes") return onYes(t, L);
  if (p.intent === "no") {
    const had = m.pending ?? m.awaiting;
    m.pending = undefined; m.awaiting = undefined;
    return had ? L("Okay, nothing was ordered. Tell me what to change, or say \"clear the cart\" to start over.", "Theek hai, kuch order nahi hua. Kya badalna hai batao, ya bolo \"cart khali karo\".")
      : L("Okay. Tell me when you are hungry.", "Theek hai. Bhook lage to batana.");
  }
  if (p.intent === "help") return L("Hi, I'm Genie. Tell me what you feel like eating, for example \"something spicy under ₹300 in 30 minutes\". I'll show you the bill and wait for your yes before ordering.", "Namaste, main Genie. Batao kya khana hai, jaise \"kuch teekha 300 ke andar, 30 minute mein\". Bill dikhaunga, aur aapke haan ke bina order nahi karunga.");
  if (p.intent === "loosen") return L(...LOOSEN);
  if (p.intent === "profile") return L(...profileText(t.user, m));
  if (["thanks", "cannot_do"].includes(p.intent)) {
    const [en, hi] = p.intent === "thanks" ? THANKS : cannotDo(p.feature!);
    const { items } = await current(t);
    return items.length ? preview(t, L, p.intent === "thanks" ? "Happy to help." : en, p.intent === "thanks" ? "Koi baat nahi." : hi) : L(en, hi);
  }
  // ---- "where is my order?" ----
  if (p.intent === "track") {
    const o = await tools.call("track_order", { order_id: p.orderId });
    if (!o.ok && !p.orderId && (await current(t)).items.length) { p.question = { topic: "time", allergens: [] }; p.food = ""; return void (await onQuestion(t, L)); }
    if (!o.ok) return L(p.orderId ? `I can't find order ${p.orderId} on your account.` : "You have no orders yet.", "Abhi tak koi order nahi hai.");
    const s = o.data.status as string;
    const text: Record<string, [string, string]> = {
      PLACED: ["is placed and waiting for the restaurant", "place ho gaya, restaurant ka wait hai"], ACCEPTED: ["was accepted by the restaurant", "restaurant ne accept kar liya"],
      PREPARING: ["is being cooked", "ban raha hai"], OUT_FOR_DELIVERY: ["is on the way", "raste mein hai"], DELIVERED: ["was delivered", "deliver ho gaya"], CANCELLED: ["was cancelled", "cancel ho gaya"],
    };
    return L(`Order ${o.data.order_id} from ${o.data.restaurant.name} ${text[s]![0]}.`, `Order ${o.data.order_id} (${o.data.restaurant.name}) ${text[s]![1]}.`);
  }
  // ---- "cancel my order" ----
  if (p.intent === "cancel_order") {
    if (m.pending && !p.orderId) {
      m.pending = undefined;
      // Two things could be meant: the bill on screen, or an order already on its way. Drop the harmless one and say how to do the other.
      const placed = /\border\b/i.test(p.raw) ? await tools.call("track_order") : undefined;
      const also: Both = placed?.ok && placed.data.can_cancel ? [` If you meant ${placed.data.order_id}, which is already placed, say "cancel order ${placed.data.order_id}".`, ` Agar ${placed.data.order_id} cancel karna hai, jo place ho chuka hai, to bolo "cancel order ${placed.data.order_id}".`] : ["", ""];
      return L(`Okay, I won't place this new order. Your cart is still here.${also[0]}`, `Theek hai, naya order nahi kar raha. Cart waise hi hai.${also[1]}`);
    }
    const o = await tools.call("cancel_order", { order_id: p.orderId });
    return o.ok ? L(`Order ${o.data.order_id} is cancelled.`, `Order ${o.data.order_id} cancel ho gaya.`) : o.code === "NOT_FOUND" && !p.orderId ? L("You have no order to cancel.", "Cancel karne ke liye koi order nahi hai.") : t.say(o.message!);
  }
  // ---- show or empty the cart ----
  if (p.intent === "show_cart") {
    const c = await tools.call("view_cart");
    if (!c.data.items.length) return L("Your cart is empty.", "Cart khali hai.");
    return preview(t, L);
  }
  if (p.intent === "clear_cart") {
    const c = (await tools.call("view_cart")).data as Cart;
    for (const i of c.items) await tools.call("add_to_cart", { dish_id: i.dish_id, quantity: 0, mode: "set" });
    m.pending = undefined; m.awaiting = undefined; m.request = undefined;
    return L("Your cart is empty now. What would you like?", "Cart khali kar diya. Ab kya chahiye?");
  }
  if (p.intent === "usual") return onUsual(t, L);

  // ---- questions and browsing ----
  if (p.intent === "question") {
    if (await onQuestion(t, L)) return;
    // "What is spicy here?" has no dish to talk about, so it is a request after all.
    const again = { ...t.reparse(p.raw, { questions: false }), hinglish: p.hinglish };
    t.remember(again);
    return rulesBrain({ ...turn, parsed: again });
  }
  if (p.intent === "menu" || p.intent === "places") return onBrowse(t, L);
  if (p.intent === "ideas") return offer(t, L, await alternatives(t, null), 1, "Here are good ones near you right now.", "Abhi aapke paas yeh acche options hain.", false);

  // An answer to "which of these?" can be a number, an ordinal or a dish name.
  if (m.awaiting?.kind === "options") {
    const chosen = chooseOption(p, m.awaiting.options);
    if (chosen) return take(t, L, chosen, m.awaiting.quantity, m.awaiting.replace, true);
    if (p.intent === "set_quantity" && p.quantity! > 0) return take(t, L, m.awaiting.options[0]!, p.quantity!, m.awaiting.replace, true);
  }

  // "97" or "the first one" answers "Dosa Junction 7 or Dosa Junction 97?"
  if (m.awaiting?.kind === "restaurant" && m.request && !p.restaurant && !p.food) {
    const said = words(p.raw), names = m.awaiting.names;
    const name = names.find((n) => said.some((w) => /^\d+$/.test(w) && words(n).includes(w))) ?? pointed(p.raw, names);
    if (name) { const { browsing } = m.awaiting; m.request.restaurant = name.toLowerCase(); m.awaiting = undefined; return browsing ? showMenu(t, L, name) : onOrder(t, L); }
  }
  if (m.awaiting?.kind === "restaurant" && m.awaiting.browsing && p.restaurant && !p.food) {
    const name = m.awaiting.names.find((n) => words(p.restaurant!).every((w) => words(n).includes(w)));
    if (name) { m.awaiting = undefined; return showMenu(t, L, name); }
  }
  if (p.alsoFrom.length) {
    const names = [title(m.request ?? {}, p), ...p.alsoFrom];
    if (m.request) m.request.restaurant = undefined;
    m.awaiting = { kind: "restaurant", names };
    return L(`One order comes from one restaurant. Which one first: ${list(names)}?`, `Ek order ek hi restaurant se hota hai. Pehle kaunsa: ${list(names, "ya")}?`);
  }

  // ---- from here on we need to know what is in the cart ----
  const cart = (await tools.call("view_cart")).data as Cart;
  if (m.awaiting?.kind === "which_line") {
    const w = m.awaiting;
    const line = cart.items.find((i) => pointsAt(p.food || p.target || "", i.name)) ?? pointed(p.raw, cart.items);
    if (line) return setQuantity(t, L, line, w.mode === "add" ? Math.max(0, line.quantity + w.quantity) : w.quantity === -2 ? line.quantity * 2 : w.quantity);
  }
  // Two words like "for 6" after "how many people?" belong to the earlier request.
  if (m.awaiting?.kind === "detail" && m.request && p.intent !== "order" && ["nothing to search for", "a group with no head count"].includes(m.awaiting.reason) && (p.quantity ?? 0) > 0) { p.intent = "order"; m.request.quantity = p.quantity; m.request.crowdWithoutNumber = false; }

  if (isAboutMe(p) && !p.exclude.length && cart.items.length && !cart.items.some((i) => i.allergens.some((a) => m.avoid.includes(a))) && !p.dietIsPersonal) {
    return preview(t, L, "Noted, and what you have in the cart is already fine.", "Theek hai, cart mein jo hai woh pehle se safe hai.");
  }

  // Several changes in one message, such as "make it two and add idli".
  const edits = cart.items.length ? splitEdits(p.raw).map((x) => ({ ...t.reparse(x), hinglish: p.hinglish })) : [];
  if (edits.length > 1 && edits.every((e) => ["set_quantity", "more_of_it", "remove", "swap", "add_more"].includes(e.intent))) return onSeveralEdits(t, L, edits);

  // Ask first, or act? policy.ts decides.
  const decision = askOrAct(p, m, { lines: cart.items });
  if (decision.action === "ask" && decision.reason === "nothing to search for" && cart.items.length && !p.startsFresh) {
    t.decided({ action: "act", reason: "nothing new in that message, so the bill is shown again" });
    return p.cannotCheck.length ? preview(t, L, "", "") : preview(t, L, "I didn't catch a change in that, so here is your bill again.", "Samajh nahi aaya kya badalna hai, isliye bill dobara dekho.");
  }
  t.decided(decision);
  if (decision.action === "ask") {
    m.awaiting = (p.intent === "set_quantity" || p.intent === "more_of_it") && cart.items.length > 1
      ? { kind: "which_line", quantity: p.quantity ?? 1, mode: p.intent === "set_quantity" ? "set" : "add" }
      : { kind: "detail", reason: decision.reason };
    return L(decision.question, decision.questionHi);
  }

  // Act: a change, something different, one more dish, or a new order.
  if (["set_quantity", "more_of_it", "remove", "swap"].includes(p.intent)) return runEdit(t, L, cart);
  if (p.intent === "other_place" || (p.intent === "refine" && p.relative === "different") || (p.exclude.length && !p.food && cart.items.length === 1 && p.exclude.some((x) => pointsAt(x, cart.items[0]!.name)))) return onDifferent(t, L, cart);
  if (p.intent === "refine" && cart.items.length) return onSwap(t, L, cart);
  if (p.intent === "add_more" && cart.items.length && p.items.length) return onAddMore(t, L, cart);
  // With several dishes in the cart, a new dish from the same kitchen joins them.
  if (cart.items.length > 1 && p.intent === "order" && p.items.length && !p.restaurant) {
    const menu = (await tools.call("get_menu", { restaurant_id: cart.restaurant!.restaurant_id })).data as MenuResult;
    if (p.items.every((i) => menu.dishes.some((d) => pointsAt(i.food, d.name)))) return onAddMore(t, L, cart);
  }
  return onOrder(t, L);
}

/** One change to one line of the cart. */
async function runEdit(t: Turn, L: Say, cart: Cart): Promise<void> {
  const { parsed: p, tools } = t;
  if (p.intent === "swap") return onSwap(t, L, cart);
  const line = findLine(cart, p.target);
  if (!line) {
    if (p.intent === "remove" && !p.target) return L("Which dish should I remove?", "Kaunsi dish hatani hai?");
    return L(`I can't see ${p.target ?? "that"} in your cart. It has ${list(cart.items.map((i) => i.name), "and")}.`, `${p.target ?? "Woh"} cart mein nahi hai. Cart mein ${list(cart.items.map((i) => i.name), "aur")} hai.`);
  }
  if (p.intent === "remove") return setQuantity(t, L, line, 0);
  return setQuantity(t, L, line, p.intent === "more_of_it" ? Math.max(0, line.quantity + p.quantity!) : p.quantity === -2 ? line.quantity * 2 : p.quantity!);
}

/** "Make it two and add a jeera rice" is two edits and one bill. */
const splitEdits = (raw: string): string[] => raw.split(/\s*(?:,|\band then\b|\bthen\b|\band\b|\baur\b)\s*|\s+(?=(?:add|remove|swap|replace)\b)/i).map((x) => x.trim()).filter(Boolean);
async function onSeveralEdits(t: Turn, L: Say, edits: Parsed[]): Promise<void> {
  t.decided({ action: "act", reason: `${edits.length} changes in one message` });
  const batch: Both[] = [];
  // "It" means the dish that was there before any of these edits ran.
  const [only, ...others] = (await current(t)).items;
  if (only && !others.length) for (const e of edits) if (e.intent !== "add_more") e.target ??= base(only.name).toLowerCase();
  // Removals last: "remove the dosa, add a vada" must not empty the cart in between and lose the kitchen.
  for (const parsed of [...edits].sort((a, b) => Number(a.intent === "remove") - Number(b.intent === "remove"))) {
    const step: Turn = { ...t, parsed, batch, say: (text) => void batch.push([text, text]) };
    const cart = await current(t, true);
    if (parsed.intent === "add_more") { if (cart.items.length) await onAddMore(step, (en, hi) => void batch.push([en, hi]), cart); }
    else if (cart.items.length) await runEdit(step, (en, hi) => void batch.push([en, hi]), cart);
  }
  const lead = (k: 0 | 1) => batch.map((b) => b[k]).filter(Boolean).join(" ");
  return (await current(t, true)).items.length ? preview(t, L, lead(0), lead(1)) : L(`${lead(0)} Your cart is empty now.`, `${lead(1)} Cart ab khali hai.`);
}

// The cart. Read once and reused, unless a fresh copy is asked for.
const current = async (t: Turn, fresh = false): Promise<Cart> => (!fresh && t.tools.cart) || ((await t.tools.call("view_cart")).data as Cart);

// ---------- questions and browsing ----------

/** Answers from tool data. Returns false when there is no dish the question could be about. */
async function onQuestion(t: Turn, L: Say): Promise<boolean> {
  const { parsed: p, memory: m, tools, user } = t;
  const { topic, allergens } = p.question!;
  const cart = await current(t);
  const inCart = cart.items.filter((i) => !p.food || pointsAt(p.food, i.name));
  let about: Facts[] = [];
  if (inCart.length) {
    const menu = (await tools.call("get_menu", { restaurant_id: cart.restaurant!.restaurant_id })).data as MenuResult;
    about = inCart.map((i) => ({ ...i, price: i.unit_price, eta_minutes: cart.eta_minutes, ...menu.dishes.find((d) => d.dish_id === i.dish_id) }));
  } else if (m.awaiting?.kind === "options" && !p.food) {
    about = m.awaiting.options.map((o) => ({ spice_level: 0, allergens: [], veg_type: "veg", ...o }));
  } else if (p.food) {
    const found = (await tools.call("search_restaurants", { query: [p.food, p.restaurant].filter(Boolean).join(" "), limit: 1 })).data as SearchResult;
    const blocked = found.blocked_for_you.find((b) => pointsAt(p.food, b.name));
    const dish = found.match === "exact" ? found.restaurants[0]?.matching_dishes.find((d) => pointsAt(p.food, d.name)) : undefined;
    if (!dish) {
      if (blocked) L(`${blocked.reason}.`, `${blocked.reason}.`);
      else L(`No open restaurant in ${user.city} serves ${nice(p.food)}.`, `${user.city} mein ${nice(p.food)} kahin nahi mila.`);
      return true;
    }
    about = [dish];
  }
  if (!about.length) {
    if (topic !== "time") return false;
    const o = await tools.call("track_order");
    if (!o.ok) return false;
    L(`Your order ${o.data.order_id} was estimated at ${o.data.eta_minutes} minutes and is now ${String(o.data.status).toLowerCase().replaceAll("_", " ")}.`, `Order ${o.data.order_id} ka andaza ${o.data.eta_minutes} minute tha, abhi status: ${String(o.data.status).toLowerCase().replaceAll("_", " ")}.`);
    return true;
  }
  const answers = about.slice(0, 5).map((d) => answerAbout(d, topic, allergens, user));
  const [en, hi] = [answers.map((a) => a[0]).join(" "), answers.map((a) => a[1]).join(" ")];
  if (inCart.length) await preview(t, L, en, hi); else L(en, hi);
  return true;
}

// "Which restaurants are open?" and "show me the menu".
async function onBrowse(t: Turn, L: Say): Promise<void> {
  const { parsed: p, memory: m, tools, user } = t;
  const cart = await current(t);
  m.request = { items: [], food: "", limits: { avoid: m.avoid }, crowdWithoutNumber: false };
  if (p.intent === "menu" && (p.restaurant || cart.restaurant)) return showMenu(t, L, p.restaurant ?? cart.restaurant!.name);
  const found = (await tools.call("search_restaurants", { query: p.food || undefined, limit: 6 })).data as SearchResult;
  if (!found.restaurants.length) return L(found.note, found.note);
  m.awaiting = { kind: "restaurant", names: found.restaurants.map((r) => r.name), browsing: true };
  const places = found.restaurants.map((r) => `${r.name} (${r.cuisine}, rated ${r.rating}, from ${r.eta_minutes} min)`);
  return L(`Open now in ${user.city}: ${list(places, "and")}. Whose menu would you like to see?`, `${user.city} mein abhi khule hain: ${list(places, "aur")}. Kiska menu dekhna hai?`);
}

// The best rated dishes of one restaurant.
async function showMenu(t: Turn, L: Say, name: string): Promise<void> {
  const { memory: m, tools, user } = t;
  const place = ((await tools.call("search_restaurants", { query: name, limit: 1, include_closed: true })).data as SearchResult).restaurants[0];
  if (!place) return L(`I can't find ${name} in ${user.city}.`, `${name} ${user.city} mein nahi mila.`);
  const menu = (await tools.call("get_menu", { restaurant_id: place.restaurant_id })).data as MenuResult;
  if (!menu.restaurant.is_open) return L(`${place.name} is closed right now.`, `${place.name} abhi band hai.`);
  const seen = new Set<string>();
  const top = [...menu.dishes].sort((a, b) => b.rating - a.rating).filter((d) => !seen.has(base(d.name)) && seen.add(base(d.name))).slice(0, 5);
  if (!top.length) return L(`${place.name} has nothing that suits your diet and allergies.`, `${place.name} mein aapke diet aur allergy ke hisaab se kuch nahi hai.`);
  m.awaiting = { kind: "options", options: top.map((d) => option(d, place)), quantity: 1 };
  const lines = top.map((d) => `${d.name} (${rupees(d.price)})`);
  return L(`${place.name} has ${menu.dishes.length} dishes that suit you. The best rated are ${list(lines, "and")}. Which one would you like?`, `${place.name} mein aapke liye ${menu.dishes.length} dishes hain. Sabse acchi: ${list(lines, "aur")}. Kaunsi chahiye?`);
}

/** "Something else", "another restaurant", or "I don't like dosa" while a dosa is on the bill. */
async function onDifferent(t: Turn, L: Say, cart: Cart): Promise<void> {
  const { parsed: p, memory: m, tools } = t;
  const line = cart.items.at(-1);
  const shown = m.awaiting?.kind === "options" ? m.awaiting.options.map((o) => base(o.name)) : [];
  const lim = m.request?.limits;
  const fits = { max_eta_minutes: lim?.maxEta, min_spice: lim?.minSpice, max_spice: lim?.maxSpice, max_price: lim?.maxTotal, limit: 10 };
  const samePlace = p.intent === "other_place";
  const query = samePlace ? (line ? base(line.name) : m.request?.food) : undefined;
  const { data } = await tools.call("search_restaurants", { ...fits, query: query || undefined, exclude_words: samePlace ? undefined : [...shown, ...(line ? [base(line.name)] : [])] });
  const found = data as SearchResult;
  const others = { ...found, restaurants: found.restaurants.filter((r) => !samePlace || r.restaurant_id !== cart.restaurant?.restaurant_id) };
  if (samePlace && found.match !== "exact") others.restaurants = [];
  return offer(t, L, optionsFrom(others), line?.quantity ?? 1, samePlace ? "Here is where else you can get it." : "Sure.", samePlace ? "Yeh aur jagah bhi milta hai." : "Theek hai.", false);
}

type Say = (en: string, hi: string) => void;

// ---------- ordering ----------

// A new food request: search, take the best match, put it in the cart, show the bill.
async function onOrder(t: Turn, L: Say): Promise<void> {
  const { tools, memory: m, user } = t;
  const r = m.request!;
  const quantity = r.quantity ?? 1;
  if (r.items.length > 1) return onSeveral(t, L);

  const limits = r.limits;
  // Asked once, still nothing to go on: show real choices instead of asking again or picking blindly.
  if (!r.food && !r.restaurant && Object.entries(limits).every(([k, v]) => (k === "avoid" ? !(v as string[]).length : v === undefined))) {
    return offer(t, L, await alternatives(t, null), quantity, "Here are three good ones near you right now.", "Abhi aapke paas yeh acche options hain.", false);
  }
  // "Under 300" for two plates means at most 150 for each.
  const budget = limits.maxTotal ?? user.budget ?? undefined;
  const perDish = limits.maxEach ?? (budget !== undefined ? Math.floor(budget / quantity) : undefined);
  const args = {
    query: [r.food, r.restaurant].filter(Boolean).join(" ") || undefined, max_price: perDish, max_eta_minutes: limits.maxEta,
    min_spice: limits.minSpice, max_spice: limits.maxSpice, min_rating: limits.minRating, sort_by: limits.sort,
  };
  let out = await tools.call("search_restaurants", args);
  // The usual budget from the profile is a wish, not a wall. A limit typed in this chat is a wall.
  if (!out.data.restaurants?.length && limits.maxTotal === undefined && limits.maxEach === undefined && perDish !== undefined) out = await tools.call("search_restaurants", { ...args, max_price: undefined });
  const found = out.data as SearchResult;

  // The user named a restaurant: does it exist, and does it have the dish?
  if (r.restaurant) {
    const places = found.restaurants;
    const exists = places.some((x) => words(r.restaurant!).every((w) => words(x.name).includes(w)));
    if (found.match === "closest" && exists) {
      const reason = `${places[0]!.name} does not have ${nice(r.food)}.`;
      return offer(t, L, await alternatives(t, null, perDish), quantity, reason, reason);
    }
    if (found.match === "closest") {
      const closest = [...places].sort((a, b) => overlap(b.name, r.restaurant!) - overlap(a.name, r.restaurant!)).slice(0, 3);
      m.awaiting = { kind: "restaurant", names: closest.map((x) => x.name) };
      const near = closest.map((x) => `${x.name} (${x.cuisine})`);
      r.restaurant = undefined;
      return L(`There is no restaurant called ${title(r, t.parsed)} in ${user.city}. The closest names are ${list(near)}. Which one did you mean?`, `${user.city} mein ${title(r, t.parsed)} naam ka restaurant nahi mila. Milte julte naam: ${list(near, "ya")}. Kaunsa?`);
    }
    if (places.length > 1 && places.every((x) => words(x.name).slice(0, 2).join() === words(places[0]!.name).slice(0, 2).join())) {
      m.awaiting = { kind: "restaurant", names: places.map((x) => x.name) };
      return L(`${user.city} has ${places.length} of those: ${list(places.map((x) => x.name))}. Which one?`, `${user.city} mein aise ${places.length} hain: ${list(places.map((x) => x.name), "ya")}. Kaunsa?`);
    }
  }
  // Found it: take the best one.
  if (found.match === "exact" && found.restaurants.length) {
    const top = found.restaurants[0]!;
    return take(t, L, option(top.matching_dishes[0]!, top), quantity);
  }
  if (found.match === "closest") {
    return offer(t, L, optionsFrom(found), quantity, `Nobody delivering in ${user.city} has ${nice(r.food)}.`, `${user.city} mein ${nice(r.food)} kahin nahi mila.`);
  }
  return offer(t, L, await alternatives(t, found, perDish), quantity, why(found, r.food), why(found, r.food));
}

/** Several dishes in one message: find one restaurant that has them all. */
async function onSeveral(t: Turn, L: Say): Promise<void> {
  const { tools, memory: m } = t;
  const r = m.request!;
  const results: SearchResult[] = [];
  for (const i of r.items) results.push((await tools.call("search_restaurants", { query: [i.food, r.restaurant].filter(Boolean).join(" "), limit: 20, max_eta_minutes: r.limits.maxEta })).data);
  const missing = r.items.filter((_, k) => results[k]!.match !== "exact");
  const shared = results[0]!.restaurants.find((x) => results.every((res) => res.match === "exact" && res.restaurants.some((y) => y.restaurant_id === x.restaurant_id)));
  if (missing.length === r.items.length) { // nothing on the list exists here, so treat the first dish as the request
    r.items = r.items.slice(0, 1);
    r.food = r.items[0]!.food;
    r.quantity = r.items[0]!.quantity ?? r.quantity;
    return onOrder(t, L);
  }
  if (!shared) {
    const names = r.items.map((i) => i.food);
    if (missing.length && missing.length < r.items.length) {
      const reason = why(results[r.items.indexOf(missing[0]!)]!, missing[0]!.food);
      t.say(reason);
      r.items = r.items.filter((i) => !missing.includes(i));
      r.food = r.items.map((i) => i.food).join(" ");
      r.quantity = r.items[0]!.quantity ?? r.quantity;
      return r.items.length > 1 ? onSeveral(t, L) : onOrder(t, L);
    }
    m.awaiting = { kind: "detail", reason: "no single restaurant has everything" };
    return L(`No single restaurant near you has both ${list(names, "and")}, and one order comes from one kitchen. Which one should I get first?`, `Ek hi restaurant mein ${list(names, "aur")} dono nahi mile. Pehle kaunsa mangwau?`);
  }
  const before = await current(t);
  if (before.items.some((i) => i.added_by)) { m.awaiting = { kind: "detail", reason: "a friend's dish is in the cart" }; return L("Your friends' dishes are in this cart, so I won't replace it. Say \"add\" and a dish to add to it, or \"clear the cart\" to start over.", "Cart mein doston ki dishes hain, isliye replace nahi kar raha. \"Add\" bolo ya \"cart khali karo\"."); }
  if (before.restaurant?.restaurant_id === shared.restaurant_id) for (const i of before.items) await tools.call("add_to_cart", { dish_id: i.dish_id, quantity: 0, mode: "set" });
  for (const [k, item] of r.items.entries()) {
    const dish = results[k]!.restaurants.find((x) => x.restaurant_id === shared.restaurant_id)!.matching_dishes[0]!;
    const quantity = item.quantity ?? r.quantity ?? 1;
    const out = await tools.call("add_to_cart", { dish_id: dish.dish_id, quantity, start_new_cart: k === 0 });
    if (!out.ok) return t.say(out.message!);
  }
  return before.items.length ? preview(t, L, `Instead of ${list(before.items.map((i) => i.name), "and")}:`, `${list(before.items.map((i) => i.name), "aur")} ki jagah:`) : preview(t, L, "One kitchen has everything.", "Sab ek hi jagah mil gaya.");
}

/**
 * Puts one dish in the cart and shows the bill. A single dish that is not ordered yet is replaced, and we say so.
 * A cart with several dishes, or a friend's dish, is never dropped without asking.
 */
async function take(t: Turn, L: Say, o: Option, quantity: number, replace?: string, picked = false, startOver = false): Promise<void> {
  const { tools, memory: m } = t;
  const cart = await current(t);
  const [only] = cart.items;
  const sameKitchen = cart.restaurant?.name === o.restaurant;
  const alone = cart.items.length === 1 && !only!.added_by;
  m.awaiting = undefined;
  if (cart.items.length && !alone && !sameKitchen && !startOver) {
    m.awaiting = { kind: "start_over", option: o, quantity };
    const now = list(cart.items.map((i) => i.name), "and");
    return L(`Your cart has ${now} from ${cart.restaurant!.name}, and one order comes from one kitchen. Shall I drop that and get ${o.name} from ${o.restaurant} instead?`, `Cart mein ${cart.restaurant!.name} se ${now} hai, aur ek order ek hi kitchen se hota hai. Usse hata ke ${o.restaurant} se ${o.name} lu?`);
  }
  const swapped = alone && only!.dish_id !== o.dish_id ? only! : undefined;
  const out = await tools.call("add_to_cart", { dish_id: o.dish_id, quantity, mode: "set", replace_dish_id: replace ?? (swapped && sameKitchen ? swapped.dish_id : undefined), start_new_cart: sameKitchen || !cart.items.length ? undefined : true });
  if (!out.ok) return offer(t, L, await alternatives(t, null), quantity, out.message!, out.message!);
  if (swapped) return preview(t, L, `Instead of ${swapped.name}:`, `${swapped.name} ki jagah:`);
  return picked || cart.items.length ? preview(t, L, "Added.", "Add kar diya.") : preview(t, L, "", "");
}

const DEFAULT_LEAD = "Here is your cart.";
/** The bill, in words. The app also draws it as a card. Nothing is ordered here. */
async function preview(t: Turn, L: Say, leadEn = DEFAULT_LEAD, leadHi = "Yeh raha aapka cart."): Promise<void> {
  const { tools, memory: m, user } = t;
  if (t.batch) return void t.batch.push([leadEn, leadHi]);
  const out: Outcome = await tools.call("preview_order");
  if (!out.ok) {
    if (out.code === "OVER_ORDER_LIMIT") {
      m.awaiting = { kind: "raise_limit", total: out.data.total };
      return L(`${leadEn === DEFAULT_LEAD ? "" : `${leadEn} `}That comes to ${rupees(out.data.total)}, above your ${rupees(m.request!.limits.maxTotal!)} limit. Shall I raise the limit to ${rupees(out.data.total)}, or would you like to change something?`, `Total ${rupees(out.data.total)} ho raha hai, aapki limit ${rupees(m.request!.limits.maxTotal!)} se zyada. Limit badhau, ya kuch badalna hai?`);
    }
    return t.say(out.message!);
  }
  const d = out.data;
  const items = (d.cart as Cart).items.map((i) => `${i.quantity} × ${i.name}`).join(", ") + ` from ${(d.cart as Cart).restaurant!.name}`;
  const itemsHi = items.replace(/^(.*) from (.+)$/, "$2 se $1");
  const over = d.over_budget ? [` That is ${rupees(d.total - user.budget!)} over your usual ${rupees(user.budget!)}.`, ` Yeh aapke ${rupees(user.budget!)} budget se ${rupees(d.total - user.budget!)} zyada hai.`] : ["", ""];
  const high = d.total > 2000 ? [" It is above ₹2,000, so I will ask you twice.", " ₹2,000 se upar hai, isliye do baar puchhunga."] : d.over_budget ? [" I will ask you twice to be sure.", " Isliye do baar puchhunga."] : ["", ""];
  L(`${leadEn && `${leadEn} `}${items}: ${rupees(d.total)}, about ${d.eta_minutes} minutes to ${d.deliver_to}.${over[0]}${high[0]} Shall I place the order?`,
    `${leadHi && `${leadHi} `}${itemsHi}: ${rupees(d.total)}, lagbhag ${d.eta_minutes} minute, ${d.deliver_to}.${over[1]}${high[1]} Order kar du?`);
}

// The user said yes. Usually to a bill, sometimes to another question Genie asked.
async function onYes(t: Turn, L: Say): Promise<void> {
  const { tools, memory: m } = t;
  if (m.pending) {
    const out = await tools.call("place_order", { confirmation_id: m.pending.confirmation_id });
    if (out.ok) return L(`Done. Order ${out.data.order_id} from ${out.data.restaurant.name} is placed: ${rupees(out.data.total)}, about ${out.data.eta_minutes} minutes. I'll post updates here.`, `Ho gaya. Order ${out.data.order_id} (${out.data.restaurant.name}) place ho gaya: ${rupees(out.data.total)}, lagbhag ${out.data.eta_minutes} minute. Updates yahin dunga.`);
    if (out.code === "SECOND_CONFIRMATION_REQUIRED") return out.data.total > 2000 ? L(`Checking once more because this is a big order: ${rupees(out.data.total)}. Shall I really place it?`, `Bada order hai, isliye ek baar aur puchh raha hoon: ${rupees(out.data.total)}. Pakka place kar du?`)
      : L(`Checking once more because it is over your usual budget: ${rupees(out.data.total)}. Shall I really place it?`, `Budget se zyada hai, isliye ek baar aur puchh raha hoon: ${rupees(out.data.total)}. Pakka place kar du?`);
    if (["CONFIRMATION_EXPIRED", "CART_CHANGED", "CONFIRMATION_INVALID"].includes(out.code!)) return preview(t, L, "Something changed since I showed you the bill, so here it is again.", "Bill dikhane ke baad kuch badla hai, isliye dobara dekho.");
    return t.say(out.message!);
  }
  if (m.awaiting?.kind === "options") return take(t, L, m.awaiting.options[0]!, m.awaiting.quantity, m.awaiting.replace, true);
  if (m.awaiting?.kind === "start_over") return take(t, L, m.awaiting.option, m.awaiting.quantity, undefined, true, true);
  if (m.awaiting?.kind === "raise_limit") {
    if (m.request) m.request.limits.maxTotal = m.awaiting.total;
    m.awaiting = undefined;
    return preview(t, L, "Limit raised.", "Limit badha di.");
  }
  const cart = (await tools.call("view_cart")).data as Cart;
  if (cart.items.length) return preview(t, L);
  if (m.awaiting?.kind === "detail" && m.request) return L("Which one: a higher price, more time, or a different dish?", "Kya badlu: price, time ya dish?");
  return L("There is nothing to confirm yet. What would you like to eat?", "Abhi confirm karne ko kuch nahi hai. Kya khaoge?");
}

// "My usual": the dish this user orders most.
async function onUsual(t: Turn, L: Say): Promise<void> {
  const all = await t.usuals();
  const wanted = t.parsed.restaurant;
  const u = wanted ? all.find((x) => words(wanted).every((w) => words(x.restaurant_name).includes(stem(w)))) : all[0];
  if (!u) return L(wanted ? `You have not ordered from ${wanted} yet, so I don't know your usual there.` : "You have not ordered enough yet for me to know your usual. What would you like today?", wanted ? `${wanted} se aapne abhi tak order nahi kiya.` : "Abhi aapka usual nahi pata, pehle kuch order karo. Aaj kya chahiye?");
  return take(t, L, { dish_id: u.dish_id, name: u.name, price: 0, eta_minutes: 0, restaurant: u.restaurant_name }, t.parsed.quantity ?? u.last_quantity);
}

// ---------- editing ----------

// Sets how many of one dish. 0 removes it.
async function setQuantity(t: Turn, L: Say, line: Cart["items"][number], quantity: number): Promise<void> {
  t.memory.awaiting = undefined;
  const out = await t.tools.call("add_to_cart", { dish_id: line.dish_id, quantity, mode: "set" });
  if (!out.ok) return t.say(out.message!);
  if (quantity > 0) return preview(t, L, "Updated.", "Badal diya.");
  const left = (out.data as Cart).items.length;
  return left || t.batch ? preview(t, L, `Removed ${line.name}.`, `${line.name} hata diya.`) : L(`Removed ${line.name}. Your cart is empty now.`, `${line.name} hata diya. Cart ab khali hai.`);
}

/** "Swap the paneer for something less spicy". Stays in the same restaurant, because a cart has one kitchen. */
async function onSwap(t: Turn, L: Say, cart: Cart): Promise<void> {
  const { tools, parsed: p, memory: m } = t;
  const line = findLine(cart, p.target) ?? (cart.items.length === 1 ? cart.items[0] : undefined);
  if (!line) {
    m.awaiting = { kind: "detail", reason: "unclear which dish to swap" };
    return L(`Which dish should I swap: ${list(cart.items.map((i) => i.name))}?`, `Kaunsi dish badalni hai: ${list(cart.items.map((i) => i.name), "ya")}?`);
  }
  const lim = p.limits;
  const spiceBelow = p.relative === "less_spicy" ? line.spice_level - 1 : lim.maxSpice;
  const spiceAbove = p.relative === "more_spicy" ? line.spice_level + 1 : lim.minSpice;
  if ((spiceBelow ?? 0) < 0) return L(`${line.name} has no spice at all already.`, `${line.name} mein pehle se hi mirchi nahi hai.`);
  const ceiling = p.relative === "cheaper" ? line.unit_price - 1 : lim.maxTotal;
  const { data } = await tools.call("get_menu", { restaurant_id: cart.restaurant!.restaurant_id, max_spice: spiceBelow, min_spice: spiceAbove !== undefined ? Math.min(5, spiceAbove) : undefined, max_price: ceiling });
  const menu = data as MenuResult;
  const lineEta = cart.eta_minutes;
  const food = p.food && !words(p.food).every((w) => words(line.name).includes(w)) ? p.food : "";
  const candidates = menu.dishes
    .filter((d) => base(d.name) !== base(line.name) || (p.relative === "cheaper" && d.dish_id !== line.dish_id))
    .filter((d) => !cart.items.some((i) => i.dish_id === d.dish_id))
    .filter((d) => !food || pointsAt(food, d.name))
    .filter((d) => p.relative !== "faster" || d.eta_minutes < lineEta)
    .map((d) => ({ d, s: d.rating + (words(d.name).some((w) => w !== "combo" && words(base(line.name)).includes(w)) ? 0.7 : 0) - Math.abs(d.price - line.unit_price) / 200 }))
    .sort((a, b) => b.s - a.s);
  const best = candidates[0]?.d;
  const wishHi = { less_spicy: "kam teekha", more_spicy: "zyada teekha", cheaper: "sasta", faster: "jaldi wala", different: "alag" }[p.relative ?? "different"];
  const wish = { less_spicy: "less spicy", more_spicy: "spicier", cheaper: "cheaper", faster: "faster", different: "different" }[p.relative ?? "different"];
  if (!best) {
    const blocked = food && menu.blocked_for_you.find((b) => pointsAt(food, b.name));
    if (blocked) return t.say(`${blocked.reason}, so I left your cart as it was.`);
    if (cart.items.length > 1) return L(`${cart.restaurant!.name} has nothing ${food || wish} that suits you, so I left the cart as it was.`, `${cart.restaurant!.name} mein ${food || wishHi} kuch nahi mila, cart waise hi hai.`);
    const { data: other } = await tools.call("search_restaurants", { query: food || undefined, max_spice: spiceBelow, min_spice: spiceAbove, max_price: ceiling });
    const opts = optionsFrom(other as SearchResult).slice(0, 3);
    return offer(t, L, opts, line.quantity, `${cart.restaurant!.name} has nothing ${food || wish} that suits you.`, `${cart.restaurant!.name} mein ${food || wishHi} kuch nahi mila.`);
  }
  const out = await tools.call("add_to_cart", { dish_id: best.dish_id, quantity: line.quantity, mode: "set", replace_dish_id: line.dish_id });
  if (!out.ok) return t.say(out.message!);
  const how = p.relative === "less_spicy" ? ` (spice ${best.spice_level} instead of ${line.spice_level})` : p.relative === "cheaper" ? ` (${rupees(best.price)} instead of ${rupees(line.unit_price)})` : "";
  return preview(t, L, `Swapped ${line.name} for ${best.name}${how}.`, `${line.name} ki jagah ${best.name} kar diya${how}.`);
}

/** "Also add a jeera rice". Looks only in the kitchen that is already cooking. */
async function onAddMore(t: Turn, L: Say, cart: Cart): Promise<void> {
  const { tools, parsed: p } = t;
  const menu = (await tools.call("get_menu", { restaurant_id: cart.restaurant!.restaurant_id })).data as MenuResult;
  const done: string[] = [], failed: string[] = [];
  for (const item of p.items) {
    const dish = menu.dishes.filter((d) => pointsAt(item.food, d.name)).sort((a, b) => (b.rating - b.price / 150) - (a.rating - a.price / 150))[0];
    const blocked = menu.blocked_for_you.find((d) => pointsAt(item.food, d.name));
    if (!dish) { failed.push(blocked ? `${blocked.reason}.` : `${cart.restaurant!.name} does not have ${item.food}.`); continue; }
    const out = await tools.call("add_to_cart", { dish_id: dish.dish_id, quantity: item.quantity ?? p.quantity ?? 1 });
    if (out.ok) done.push(dish.name); else failed.push(out.message!);
  }
  const lead = [done.length ? `Added ${list(done, "and")}.` : "", ...failed].filter(Boolean).join(" ");
  return preview(t, L, lead, lead); // even when nothing was added, so the next yes still has a bill to answer
}

// ---------- alternatives ----------

// Shows up to 3 choices and waits for the user to pick one.
function offer(t: Turn, L: Say, options: Option[], quantity: number, en: string, hi: string, instead = true): void {
  if (!options.length) {
    t.memory.awaiting = { kind: "detail", reason: "no option fits" };
    return L(`${en}${/^Nothing fits/.test(en) ? "" : " I couldn't find anything close that fits your limits either."} Want to change the price, the time or the dish?`, `${hi} Aapki limits mein kuch aur bhi nahi mila. Price, time ya dish badle?`);
  }
  t.memory.awaiting = { kind: "options", options, quantity };
  const lines = options.map((o) => `${o.name} from ${o.restaurant} (${rupees(o.price)}, ${o.eta_minutes} min)`);
  const each = quantity > 1 ? ` ${quantity} of the first would be ${rupees(options[0]!.price * quantity)}.` : "";
  L(`${en} ${!instead ? "How about" : options.length > 1 ? "Instead I can get" : "The closest I can get is"} ${list(lines)}.${each} Want ${options.length > 1 ? "the first one, or another" : "that"}?`,
    `${hi} ${instead ? "Iski jagah: " : ""}${list(lines, "ya")}.${each} ${options.length > 1 ? "Pehla wala, ya koi aur" : "Yeh chalega"}?`);
}

/** Something else that is safe, as close to the request as this city allows. */
async function alternatives(t: Turn, found: SearchResult | null, perDish?: number): Promise<Option[]> {
  const { tools, memory: m, user } = t;
  const r = m.request;
  const lim = r?.limits;
  const hard = { max_price: lim?.maxTotal !== undefined || lim?.maxEach !== undefined ? perDish : undefined, max_eta_minutes: lim?.maxEta, max_spice: lim?.maxSpice, min_spice: lim?.minSpice };
  const avoid = new Set([...user.allergens, ...m.avoid].flatMap((a) => (a === "shellfish" ? ["prawn", "crab"] : [stem(a)])));
  // For "egg fried rice" and an egg allergy: "fried rice" first, then the same cuisine, then anything safe.
  const without = words(r?.food ?? "").filter((w) => !avoid.has(w)).join(" ");
  const alreadyTried = without === r?.food && !r.restaurant; // with a restaurant named, the dish may still exist elsewhere
  const cuisine = found?.blocked_for_you[0]?.cuisine;
  const plans = [...(without && !alreadyTried ? [{ query: without }] : []), ...(cuisine ? [{ cuisine }] : []), {}];
  for (const plan of plans) {
    const { data } = await tools.call("search_restaurants", { ...plan, ...hard });
    const opts = optionsFrom(data as SearchResult);
    if (opts.length) return opts.slice(0, 3);
  }
  return [];
}
// One line on why the search found nothing.
const why = (f: SearchResult, food: string): string => {
  if (f.blocked_for_you.length && !f.total_matching_dishes && /ruled out/.test(f.note)) return `${f.blocked_for_you.slice(0, 2).map((b) => b.reason).join(". ")}.`;
  const tight = /^\d+ safe dishes .* Cheapest is (₹\d+), fastest is (\d+) minutes/.exec(f.note);
  if (tight) return `Nothing fits all your limits. ${food ? `For ${nice(food)}, prices` : "Prices"} start at ${tight[1]} and the fastest takes ${tight[2]} minutes.`;
  return f.note.replace(/^Nothing in (\S+) matches "(.+?)"\..*/, (_s, city) => `No open restaurant in ${city} serves ${nice(food) || "that"}.`);
};
// "north indian" becomes "North Indian".
const nice = (food: string) => food.replace(/\b(chinese|indian|south|north)\b/g, (w) => w[0]!.toUpperCase() + w.slice(1));
// Keeps only the facts we need about a dish we offer.
const option = (d: DishView, r: { name: string }): Option => ({ dish_id: d.dish_id, name: d.name, price: d.price, eta_minutes: d.eta_minutes, restaurant: r.name, spice_level: d.spice_level, allergens: d.allergens, veg_type: d.veg_type, rating: d.rating });
/** One dish per restaurant and no two sizes of the same dish, so the choice is a real choice. */
function optionsFrom(f: SearchResult): Option[] {
  const out: Option[] = [];
  for (const r of f.restaurants) for (const d of r.matching_dishes) {
    if (out.length < 3 && !out.some((o) => base(o.name) === base(d.name)) && out.filter((o) => o.restaurant === r.name).length < 1) out.push(option(d, r));
  }
  return out;
}
// Finds the dish in the cart that the user means.
const findLine = (cart: Cart, target?: string) => (target ? cart.items.find((i) => pointsAt(target, i.name)) : cart.items.length === 1 ? cart.items[0] : undefined);
// How many words two names share.
const overlap = (a: string, b: string) => words(a).filter((w) => words(b).includes(w)).length;
// The restaurant's name with capital letters.
const title = (r: { restaurant?: string }, p: Parsed) => (r.restaurant ?? p.restaurant ?? "that").replace(/\b[a-z]/g, (c) => c.toUpperCase());
/** "The second one", "3rd", "last", "dusra": picks from a list that was just shown. */
function pointed<T>(raw: string, from: T[]): T | undefined {
  const t = raw.toLowerCase().replace(/\b(second|third|fourth|fifth|last|2nd|3rd|4th|5th) one\b/, "$1"); // "second one" is not "one"
  if (/\blast\b/.test(t)) return from.at(-1);
  const i = [/\b(1|first|1st|one|pehla|pehle)\b/, /\b(2|second|2nd|two|dusra|doosra)\b/, /\b(3|third|3rd|three|teesra)\b/, /\b(4|fourth|4th|four|chautha)\b/, /\b(5|fifth|5th|five)\b/].findIndex((re) => re.test(t));
  return i < 0 ? undefined : from[i];
}
// Which of the offered dishes did the user pick?
function chooseOption(p: Parsed, options: Option[]): Option | undefined {
  const from = p.restaurant ? options.filter((o) => words(p.restaurant!).every((w) => words(o.restaurant).includes(w))) : options;
  if (p.food) return from.find((o) => pointsAt(p.food, o.name));
  if (p.restaurant) return from[0];
  const isOnlyAPointer = !p.food && !p.limits.avoid.length && words(p.raw).length <= 5 && !/make it|kar do/i.test(p.raw);
  return isOnlyAPointer ? pointed(p.raw, options) : undefined;
}
