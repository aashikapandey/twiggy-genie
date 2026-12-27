/**
 * TALKING TO THE SERVER
 * The only file in the web page that calls our API.
 */
// The shapes of the data the server sends.
export interface User { name: string; email: string | null; city: string; address: string; diet: Diet; allergens: string[]; budget: number | null; lat: number; lng: number }
export type Diet = "jain" | "veg" | "eggetarian" | "nonveg";
export interface CartItem { dish_id: string; name: string; quantity: number; unit_price: number; line_total: number; veg_type: string; spice_level: number; allergens: string[]; added_by: string }
export interface Cart { restaurant: { restaurant_id: string; name: string; cuisine: string } | null; items: CartItem[]; item_count: number; total: number; eta_minutes: number; problems: string[] }
export interface Order { order_id: string; status: string; total: number; eta_minutes: number; deliver_to: string; placed_at: string; restaurant: { name: string }; items: Array<{ name: string; quantity: number; unit_price: number }>; can_cancel: boolean }
export interface Step { tool: string; ok: boolean; ms: number; summary: string }
export interface Option { name: string; restaurant: string; price: number; eta_minutes: number }
export interface Summary { awaiting: "preview" | "options" | "detail" | null; options: Option[]; ms: number; tool_calls: number; brain: string }
export interface Meta { cities: string[]; diets: Diet[]; allergens: string[]; high_value_limit: number; brain: string }

// An error with a message we can show to the user.
export class ApiError extends Error { constructor(message: string, readonly status: number) { super(message); } }

/** Browsers say "Failed to fetch" when the network drops. People need something better. */
async function reach(url: string, init: RequestInit): Promise<Response> {
  try { return await fetch(url, init); } catch { throw new ApiError("Can't reach Twiggy. Check your internet connection and try again.", 0); }
}

// One normal request: send it, read the answer, turn a refusal into an ApiError.
export async function api<T = any>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await reach(`/api${path}`, { method, headers: body === undefined ? {} : { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(data.message ?? "Twiggy did not answer. Check your connection and try again.", res.status);
  return data as T;
}

/** Sends a message and reports each server event as it arrives. */
export async function chat(message: string, on: (event: string, data: any) => void): Promise<void> {
  const res = await reach("/api/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ message }) });
  if (!res.ok || !res.body) { const d = await res.json().catch(() => ({})); throw new ApiError(d.message ?? "Genie did not answer. Send that again.", res.status); }
  const reader = res.body.getReader(), decoder = new TextDecoder();
  let buffer = "";
  // Keep reading until the server closes the connection. Events are separated by an empty line.
  for (;;) {
    const { done, value } = await reader.read().catch(() => { throw new ApiError("The connection dropped. Check \"Show me the final bill\" before trying again.", 0); });
    if (done) return;
    buffer += decoder.decode(value, { stream: true });
    const blocks = buffer.split("\n\n");
    buffer = blocks.pop()!;
    for (const b of blocks) {
      const event = /^event: (.+)$/m.exec(b)?.[1], data = /^data: (.+)$/m.exec(b)?.[1];
      if (event && data) on(event, JSON.parse(data));
    }
  }
}

// How prices and order stages are written on screen.
export const rupees = (n: number) => `₹${n.toLocaleString("en-IN")}`;
export const STATUS: Record<string, string> = { PLACED: "Placed", ACCEPTED: "Accepted", PREPARING: "Cooking", OUT_FOR_DELIVERY: "On the way", DELIVERED: "Delivered", CANCELLED: "Cancelled" };
