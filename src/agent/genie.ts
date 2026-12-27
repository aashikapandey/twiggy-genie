/**
 * ONE CHAT TURN, FROM START TO END
 * Runs once for every message the user sends:
 *   1. load what Genie remembers about this chat
 *   2. understand the message (nlu.ts)
 *   3. keep new facts, such as an allergy
 *   4. let a brain answer: the AI model (llm.ts) or the built-in rules (rules.ts)
 *   5. if the cart changed, always show a bill
 *   6. save the chat
 */
import { config, llmEnabled } from "../config.js";
import type { Db } from "../db/index.js";
import { stricterDiet } from "../domain/diet.js";
import { foodVocabulary } from "../services/catalog.js";
import type { Usual } from "../services/orders.js";
import type { User } from "../services/users.js";
import { type Emit, GatedTools } from "./gate.js";
import { llmBrain, type Usage } from "./llm.js";
import { withMcp } from "./mcpClient.js";
import { addMessage, loadMemory, type Memory, readHistory, saveMemory } from "./memory.js";
import { type Lexicon, type Parsed, parse } from "./nlu.js";
import { askOrAct, type Decision } from "./policy.js";
import { rulesBrain } from "./rules.js";

export interface TurnSummary {
  reply: string; brain: string;
  /** True when a model was set up but could not answer, so the built-in brain took this turn. */
  fell_back: boolean;
  /** What the next message is expected to answer: a preview, an offer of alternatives, or an open question. */
  awaiting: "preview" | "options" | "detail" | null;
  options: Array<{ name: string; restaurant: string; price: number; eta_minutes: number }>; decision: Decision["action"] | null; reason: string | null;
  tool_calls: number; ms: number; tokens_in: number; tokens_out: number; cost_usd: number;
}

/** What the user says once is kept by code, so it cannot fall out of a model's context window. */
export function remember(memory: Memory, p: Parsed): void {
  memory.avoid = [...new Set([...memory.avoid, ...p.limits.avoid])];
  if (p.dietIsPersonal && p.limits.diet) memory.diet = memory.diet ? stricterDiet(memory.diet, p.limits.diet) : p.limits.diet;
  const named = p.items.map((i) => i.food).join(" ");
  memory.dislikes = [...new Set([...(memory.dislikes ?? []).filter((d) => !(p.intent !== "question" && named && d.split(" ").some((w) => named.split(" ").includes(w)))), ...p.exclude])];
  if (!["order", "add_more", "refine"].includes(p.intent)) return;

  const old = memory.request;
  const { avoid, ...rest } = p.limits;
  const addsDetail = p.quantity !== undefined || p.relative !== undefined || avoid.length > 0 || p.exclude.length > 0 || Object.values(rest).some((v) => v !== undefined);
  const answering = memory.awaiting?.kind === "detail" || memory.awaiting?.kind === "restaurant";
  // "under 200 please", "for 6" and "something cheaper" adjust the last request. "Something spicy" starts a new one.
  const continues = old && (answering || (!p.food && !p.restaurant && addsDetail && (!p.startsFresh || p.relative !== undefined)));
  const limits = { ...(continues ? old!.limits : {}), ...Object.fromEntries(Object.entries(p.limits).filter(([, v]) => v !== undefined)), avoid: memory.avoid };
  if (p.intent === "refine") {
    if (p.relative === "less_spicy") limits.maxSpice = 2;
    if (p.relative === "cheaper") limits.sort = "price";
    if (p.relative === "faster") limits.sort = "eta";
  }
  if (p.intent === "add_more" && old && memory.pending) { old.limits = { ...old.limits, avoid: memory.avoid }; return; }
  memory.request = {
    items: p.items.length ? p.items : continues ? old!.items : [], food: p.food || (continues ? old!.food : ""),
    restaurant: p.restaurant ?? (continues && !p.food ? old!.restaurant : undefined), quantity: p.quantity ?? (continues ? old!.quantity : undefined),
    limits, crowdWithoutNumber: p.crowdWithoutNumber,
  };
}

const busy = new Map<string, Promise<unknown>>();
/** One turn at a time per user, so two tabs cannot interleave edits and confirmations. */
async function inOrder<T>(key: string, run: () => Promise<T>): Promise<T> {
  const before = busy.get(key) ?? Promise.resolve();
  const mine = before.catch(() => {}).then(run);
  busy.set(key, mine);
  try { return await mine; } finally { if (busy.get(key) === mine) busy.delete(key); }
}

let foodWordsCache: Set<string> | undefined;
// The food words, and the restaurants of this city. The message is read with these.
async function lexicon(db: Db, city: string): Promise<Lexicon> {
  foodWordsCache ??= new Set(await foodVocabulary(db));
  return { food: foodWordsCache, restaurants: await db.query<{ id: string; name: string }>("SELECT id, name FROM restaurants WHERE city = $1", [city]) };
}

export const runTurn = (db: Db, user: User, message: string, emit: Emit): Promise<{ summary: TurnSummary; trace: GatedTools["trace"] }> =>
  inOrder(user.id, async () => {
    const started = performance.now();
    // Step 1: load the memory.
    const memory = await loadMemory(db, user.id);
    memory.turn++;
    // A yes answers the bill shown in the message just before it. After any other exchange the bill must be shown again.
    if (memory.pending && memory.pending.turn !== memory.turn - 1) memory.pending = undefined;
    const lex = await lexicon(db, user.city);
    // Step 2: understand the message.
    const parsed = parse(message, lex);
    memory.hinglish = parsed.hinglish || (memory.hinglish === true && message.trim().split(/\s+/).length <= 3);
    parsed.hinglish = memory.hinglish;
    // Step 3: keep new facts.
    remember(memory, parsed);

    let reply = "";
    // Sends text to the screen as soon as it is ready.
    const say = (text: string) => { const piece = reply && !/\s$/.test(reply) && !/^[\s.,!?]/.test(text) && brain === "built-in" ? ` ${text}` : text; reply += piece; emit("token", { text: piece }); };
    let decision: Decision | null = null;
    // Records whether Genie asked or acted, and why.
    const decided = (d: Decision) => { decision = d; emit("decision", { action: d.action, reason: d.reason }); };
    let fellBack = false;
    const usage: Usage = { input: 0, output: 0, calls: 0 };
    // The step that spends money is always handled by code. A model never decides whether a yes was a yes.
    const answersPreview = memory.pending !== undefined && !parsed.orderId && ["yes", "no", "cancel_order"].includes(parsed.intent);
    const billOpen = memory.pending !== undefined;
    let brain = llmEnabled() && !answersPreview ? config.llm.model : "built-in";

    // Step 4: connect to our own MCP server. The brain works through the gate.
    const trace = await withMcp(db, user.id, async (raw) => {
      const tools = new GatedTools(raw, memory, parsed, emit);
      const usuals = () => raw.read("twiggy://me/usuals") as Promise<Usual[]>;
      const rules = () => rulesBrain({ user, tools, memory, parsed, say, decided, usuals, reparse: (text, options) => parse(text, lex, options), remember: (p) => remember(memory, p) });

      if (parsed.cannotCheck.length) say(`Restaurants don't label ${[...new Set(parsed.cannotCheck)].join(" or ")} on Twiggy, so I can't promise a dish without it. `);
      if (brain === "built-in") await rules();
      else {
        const cart = await raw.call("view_cart", {});
        tools.cart = cart.data;
        // Two kinds of message about food already in the cart go to code, which does them exactly:
        // - a plain "yes" with no bill to answer: code shows the bill again. Live testing found a model reading
        //   such a yes as "add more" and swapping the dish without asking.
        // - "make it two", "one more": code changes the count of the right dish. Live testing found a model
        //   guessing the dish id, adding a chicken dish by mistake (the gate blocked it) and then quoting ₹544
        //   while the bill still said ₹272.
        const cartEdit = parsed.intent === "yes" || parsed.intent === "set_quantity" || parsed.intent === "more_of_it";
        if (cartEdit && cart.data.items.length) { brain = "built-in"; await rules(); return finish(tools); }
        const d = askOrAct(parsed, memory, { lines: cart.data.items });
        decided(d);
        try {
          await llmBrain({ user, tools, raw, memory, decision: d, history: await readHistory(db, user.id, 12), message, usuals: await usuals(), say, usage });
          memory.awaiting = d.action === "ask" ? { kind: "detail", reason: d.reason } : undefined;
        } catch (err) {
          // Model down or rate limited. If nothing changed yet, the built-in brain finishes the job.
          console.error("[genie] model failed:", (err as Error).message);
          fellBack = true;
          if (tools.wrote || reply) say(" I lost my train of thought there. Your cart is safe.");
          else { brain = "built-in"; await rules(); }
        }
      }
      // A question about an open bill keeps it open, so the next "yes" can answer it. The built-in brain shows
      // the bill again itself; a model often repeats it in words without making a new one.
      if (brain !== "built-in" && billOpen && ["question", "show_cart"].includes(parsed.intent) && !tools.wrote && memory.pending && memory.pending.turn !== memory.turn) tools.previewDue = true;
      return finish(tools);
    });
    // Step 5: whatever the brain did, a changed cart always ends in a bill the user can see.
    async function finish(tools: GatedTools) {
      if (tools.previewDue) {
        const out = await tools.call("preview_order");
        if (out.ok) { if (!/\?\s*$/.test(reply)) say(memory.hinglish ? ` Total ₹${out.data.total} hai. Order kar du?` : ` The total is ₹${out.data.total}. Shall I place the order?`); }
        else if (out.message) say(` ${out.message}`);
      }
      // If a model quotes a price next to a bill it made this turn, but not the bill's real total, code adds the
      // real total, so the words can never promise a price the "Yes, place the order" button would not charge.
      const bill = memory.pending, plain = reply.replace(/(\d),(?=\d)/g, "$1");
      if (brain !== "built-in" && bill?.turn === memory.turn && /₹\s?\d/.test(plain) && !new RegExp(`₹\\s?${bill.total}(?!\\d)`).test(plain))
        say(memory.hinglish ? ` Screen wale bill ka total ₹${bill.total} hai.` : ` The bill on screen comes to ₹${bill.total}.`);
      return tools.trace;
    }

    const d = decision as Decision | null;
    // Facts about this turn for the screen and the evals: steps, time, cost.
    const summary: TurnSummary = {
      reply: reply.trim(), brain, fell_back: fellBack,
      options: memory.awaiting?.kind === "options" ? memory.awaiting.options.map(({ name, restaurant, price, eta_minutes }) => ({ name, restaurant, price, eta_minutes })) : [],
      awaiting: memory.pending?.turn === memory.turn ? "preview" : memory.awaiting ? (memory.awaiting.kind === "options" ? "options" : "detail") : /\?\s*$/.test(reply) ? "options" : null, decision: d?.action ?? null, reason: d?.reason ?? null, tool_calls: trace.length,
      ms: Math.round(performance.now() - started), tokens_in: usage.input, tokens_out: usage.output,
      cost_usd: (usage.input * config.llm.priceIn + usage.output * config.llm.priceOut) / 1e6,
    };
    // Step 6: save the memory and both messages.
    await saveMemory(db, user.id, memory);
    await addMessage(db, user.id, "user", message);
    await addMessage(db, user.id, "assistant", summary.reply, { trace, decision: summary.decision, reason: summary.reason, brain });
    return { summary, trace };
  });
