/**
 * GENIE'S MEMORY
 * What Genie knows about the chat in progress. Saved in the database, so it survives a reload or restart.
 */
import type { Db } from "../db/index.js";
import type { Diet } from "../domain/diet.js";
import type { Limits, Parsed } from "./nlu.js";

/** What Genie is waiting for the user to answer. */
export type Awaiting =
  | { kind: "detail"; reason: string }                                                    // asked an open question
  | { kind: "restaurant"; names: string[]; browsing?: boolean }                                               // "Dosa Junction 7 or 97?"
  | { kind: "options"; options: Option[]; quantity: number; replace?: string }            // offered alternatives
  | { kind: "which_line"; quantity: number; mode: "set" | "add" }                          // "make it two", but two of which?
  | { kind: "raise_limit"; total: number }
  | { kind: "start_over"; option: Option; quantity: number };                                // the cart has food from another kitchen
export interface Option { dish_id: string; name: string; price: number; eta_minutes: number; restaurant: string; spice_level?: number; allergens?: string[]; veg_type?: string; rating?: number }

export interface Memory {
  turn: number;
  /** Said once, true for the rest of the chat. */
  avoid: string[];
  diet?: Diet;
  /** The chat is in Hinglish, so a short "yes" or "2" gets a Hinglish answer too. */
  hinglish?: boolean;
  /** Dishes the user said they don't like. Naming the dish later lifts it. */
  dislikes?: string[];
  /** The order being built, so "something cheaper" or a one-word answer still has its context. */
  request?: { items: Parsed["items"]; food: string; restaurant?: string; quantity?: number; limits: Limits; crowdWithoutNumber: boolean };
  awaiting?: Awaiting;
  /** A preview the user has been shown. `turn` is when it was shown. */
  pending?: { confirmation_id: string; total: number; turn: number; second: boolean };
}
export const freshMemory = (): Memory => ({ turn: 0, avoid: [] });

// Read and save the memory of one user.
export async function loadMemory(db: Db, userId: string): Promise<Memory> {
  const [row] = await db.query<{ state: Memory }>("SELECT state FROM conversations WHERE user_id = $1", [userId]);
  return row?.state ?? freshMemory();
}
export const saveMemory = (db: Db, userId: string, memory: Memory) =>
  db.query("INSERT INTO conversations (user_id, state) VALUES ($1, $2::jsonb) ON CONFLICT (user_id) DO UPDATE SET state = excluded.state, updated_at = now()", [userId, JSON.stringify(memory)]);

// The chat history: add a line, read the latest lines, or clear it all.
export interface ChatMessage { role: "user" | "assistant"; content: string; meta: Record<string, unknown>; created_at?: string }
export const addMessage = (db: Db, userId: string, role: ChatMessage["role"], content: string, meta: object = {}) =>
  db.query("INSERT INTO messages (user_id, role, content, meta) VALUES ($1,$2,$3,$4::jsonb)", [userId, role, content, JSON.stringify(meta)]);
export async function readHistory(db: Db, userId: string, limit: number): Promise<ChatMessage[]> {
  return db.query<any>("SELECT role, content, meta, created_at FROM (SELECT * FROM messages WHERE user_id = $1 ORDER BY id DESC LIMIT $2) m ORDER BY id", [userId, limit]);
}
export async function clearConversation(db: Db, userId: string): Promise<void> {
  await db.query("DELETE FROM messages WHERE user_id = $1", [userId]);
  await db.query("DELETE FROM conversations WHERE user_id = $1", [userId]);
}
