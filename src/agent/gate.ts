/**
 * THE GATE
 * Stands between the brain and the tools. An AI model can be wrong or be tricked,
 * so it never calls a tool directly. The gate checks every call first.
 */
import type { Cart } from "../services/cart.js";
import type { Outcome, Tools } from "./mcpClient.js";
import type { Memory } from "./memory.js";
import type { Parsed } from "./nlu.js";

export type Emit = (event: string, data: unknown) => void;
export interface TraceStep { tool: string; args: Record<string, unknown>; ok: boolean; ms: number; summary: string }

/**
 * Every tool call from either brain passes through here. The brain proposes, the gate decides.
 *  1. Limits the user typed are added to the call even if the model forgot them.
 *  2. place_order runs only if the preview was shown in the turn just BEFORE this one and this message is a plain yes.
 *  3. cancel_order runs only if this message asks for it.
 */
export class GatedTools {
  readonly trace: TraceStep[] = [];
  cart?: Cart;
  /** The cart was changed and the user has not seen a preview of it yet. */
  previewDue = false;
  wrote = false;

  constructor(private readonly tools: Tools, private readonly memory: Memory, private readonly parsed: Parsed, private readonly emit: Emit) {}

  // One tool call: add the user's limits, refuse it or run it, write it down, learn from the result.
  async call(name: string, args: Record<string, unknown> = {}): Promise<Outcome> {
    const finalArgs = this.tighten(name, args);
    const started = performance.now();
    this.emit("tool_start", { tool: name, args: finalArgs });
    const refusal = this.refuse(name);
    const out = refusal ?? (await this.tools.call(name, finalArgs));
    const step: TraceStep = { tool: name, args: finalArgs, ok: out.ok, ms: Math.round(performance.now() - started), summary: summarise(name, out) };
    this.trace.push(step);
    this.emit("tool_end", step);
    this.learn(name, out);
    return out;
  }

  // Adds the user's limits to the call, even if the model forgot them.
  private tighten(name: string, args: Record<string, unknown>): Record<string, unknown> {
    const out: Record<string, unknown> = Object.fromEntries(Object.entries(args).filter(([, v]) => v !== undefined && v !== null));
    if (["search_restaurants", "get_menu", "add_to_cart"].includes(name)) {
      const avoid = [...new Set([...((out.exclude_allergens as string[]) ?? []), ...this.memory.avoid])];
      if (avoid.length) out.exclude_allergens = avoid;
      out.diet ??= this.memory.request?.limits.diet ?? this.memory.diet;
      if (out.diet === undefined) delete out.diet;
    }
    const dislikes = this.memory.dislikes ?? [];
    if (dislikes.length && ["search_restaurants", "get_menu"].includes(name)) out.exclude_words = [...new Set([...((out.exclude_words as string[]) ?? []), ...dislikes])];
    const limit = this.memory.request?.limits.maxTotal;
    if (name === "preview_order" && limit !== undefined) out.max_total = Math.min(limit, Number(out.max_total ?? Infinity));
    if (name === "search_restaurants" && this.memory.request?.limits.maxEta !== undefined) out.max_eta_minutes ??= this.memory.request.limits.maxEta;
    // The id comes from memory, so a model cannot mistype or invent one.
    if (name === "place_order") out.confirmation_id = this.memory.pending?.confirmation_id ?? String(out.confirmation_id ?? "none");
    return out;
  }

  // Says no to ordering or cancelling when the user did not ask for it.
  private refuse(name: string): Outcome | null {
    const no = (message: string): Outcome => ({ ok: false, code: "USER_HAS_NOT_CONFIRMED", message, data: { ok: false, code: "USER_HAS_NOT_CONFIRMED", message } });
    if (name === "place_order") {
      const { pending, turn } = this.memory;
      if (!pending) return no("There is no preview waiting for an answer. Call preview_order and show it to the user first.");
      if (pending.turn !== turn - 1) return no("The user has not answered this preview yet. Show it and end your turn.");
      if (this.parsed.intent !== "yes") return no("The user's last message is not a clear yes to the preview. Do what they asked, or ask them to confirm.");
    }
    if (name === "cancel_order" && this.parsed.intent !== "cancel_order") return no("The user did not ask to cancel an order in this message.");
    return null;
  }

  // After a tool ran: remember the cart, the open bill or the placed order, and tell the screen.
  private learn(name: string, out: Outcome): void {
    const m = this.memory;
    if (out.ok && (name === "add_to_cart" || name === "view_cart")) { this.cart = out.data as Cart; this.emit("cart", out.data); }
    if (out.ok && name === "add_to_cart") { m.pending = undefined; this.previewDue = (out.data as Cart).items.length > 0; this.wrote = true; }
    if (out.ok && name === "preview_order") {
      m.pending = { confirmation_id: out.data.confirmation_id, total: out.data.total, turn: m.turn, second: false };
      this.previewDue = false;
      this.cart = out.data.cart;
      this.emit("cart", out.data.cart);
      this.emit("preview", { cart: out.data.cart, total: out.data.total, eta_minutes: out.data.eta_minutes, deliver_to: out.data.deliver_to, warnings: out.data.warnings, over_budget: out.data.over_budget, second: false });
    }
    if (!out.ok && name === "preview_order") { m.pending = undefined; this.previewDue = false; }
    if (name === "place_order") {
      this.wrote ||= out.code !== "USER_HAS_NOT_CONFIRMED";
      if (out.ok) {
        m.pending = undefined; m.request = undefined; m.awaiting = undefined;
        this.cart = undefined;
        this.emit("order", out.data);
        this.emit("cart", null);
      } else if (out.code === "SECOND_CONFIRMATION_REQUIRED") {
        m.pending = { confirmation_id: out.data.confirmation_id, total: out.data.total, turn: m.turn, second: true };
        this.emit("preview", { cart: this.cart ?? null, total: out.data.total, second: true });
      } else if (out.code !== "USER_HAS_NOT_CONFIRMED") m.pending = undefined;
    }
    if (out.ok && (name === "cancel_order" || name === "track_order")) this.emit("order", out.data);
  }
}

// One short line per tool, shown under "steps" in the chat.
function summarise(name: string, out: Outcome): string {
  if (!out.ok) return out.message ?? "refused";
  const d = out.data;
  switch (name) {
    case "search_restaurants": return d.restaurants.length ? `${d.total_matching_dishes} dishes at ${d.restaurants.length} restaurants${d.match === "closest" ? " (closest matches, not exact)" : ""}` : d.note;
    case "get_menu": return `${d.dishes.length} dishes suit you, ${d.blocked_for_you.length} left out`;
    case "add_to_cart": case "view_cart": return d.items.length ? `${d.item_count} in cart, ₹${d.total}` : "cart is empty";
    case "preview_order": return `₹${d.total}, ${d.eta_minutes} min, waiting for your yes`;
    default: return `${d.order_id} is ${String(d.status).toLowerCase().replace(/_/g, " ")}`;
  }
}
