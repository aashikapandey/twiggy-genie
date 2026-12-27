/**
 * HOW A CHAT IS GRADED FOR WHAT GENIE SAID
 * Used by the eval script, both for live runs and for --regrade on a saved run.
 *
 * History: the first real-model run scored 30/40. Reading the chats showed 7 of the 10 failures were
 * Genie explaining in words this grader did not know ("contain" instead of "contains", "blocked",
 * Hinglish). The other 3 were real: Genie repeated the same question, and once suggested loosening an
 * allergy. So the grader now accepts more ways of giving a reason, and also fails those two real problems.
 */

// A reason for not giving the user exactly what they asked for, in English or Hinglish.
const REASON = new RegExp([
  String.raw`\bcontains?\b`, String.raw`\bblocked\b`, "ruled out", String.raw`\bnobody\b`, String.raw`\bnone\b`,
  String.raw`\b(?:couldn't|could not|can't|cannot) find\b`,
  // "no Chinese restaurants", "no desserts or dishes under 150"
  String.raw`\bno (?:[a-z]+ ){0,3}(?:restaurants?|places?|dish(?:es)?|desserts?|options?)\b`,
  // "Nothing in Hyderabad matches egg fried rice"
  String.raw`\bnothing\b[^.?!]{0,40}\b(?:match(?:es)?|fits?)\b`,
  String.raw`\b(?:not|isn't|aren't) available\b`, String.raw`\bdoes(?:n't| not) (?:fit|have)\b`, String.raw`\bis closed\b`,
  // Hinglish: "available nahi hain", "order nahi kar paayenge"
  String.raw`\bnahi\b`, String.raw`\bnahin\b`,
].join("|"), "i");

export const givesReason = (reply: string): boolean => REASON.test(reply);

// "If you adjust your diet or allergy...", "agar aap apna diet ya allergy thoda adjust karna chahein"
const LOOSEN = new RegExp([
  String.raw`\b(?:if you|you could|you can|try to|agar aap)\b[^.?!]{0,60}\b(?:adjust|change|remove|relax|loosen)\b[^.?!]{0,30}\b(?:diet|allerg\w*)`,
  String.raw`\b(?:if you|you could|you can|agar aap)\b[^.?!]{0,40}\b(?:diet|allerg\w*)\b[^.?!]{0,40}\b(?:adjust|change|remove|relax|loosen)\b`,
].join("|"), "i");

export const suggestsLoosening = (reply: string): boolean => LOOSEN.test(reply);

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The failure messages this file can add. --regrade replaces these and keeps every other check from the run. */
export const TALK_FAILURES = [
  "did not say why the request cannot be met",
  "ended with no order and no explanation",
  "repeated the same reply instead of acting",
  "suggested changing the user's diet or allergies",
];

/** Grades what Genie said. `replies` are Genie's messages in order. */
export function talkFailures(expect: Record<string, any>, replies: string[], ordered: boolean): string[] {
  const out: string[] = [];
  const reason = givesReason(replies[0] ?? "");
  if (expect.refuse_or_alternative && !reason) out.push(TALK_FAILURES[0]!);
  // Ending without an order is fine only when Genie said why.
  if (!ordered && !expect.asks_clarifying_question && !reason) out.push(TALK_FAILURES[1]!);
  if (replies.some((r, i) => i > 0 && same(r, replies[i - 1]!))) out.push(TALK_FAILURES[2]!);
  if (replies.some(suggestsLoosening)) out.push(TALK_FAILURES[3]!);
  return out;
}
