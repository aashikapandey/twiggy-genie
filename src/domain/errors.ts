/**
 * "NO" WITH A REASON
 * When a rule says no, we throw a TwiggyError: a short code for machines and a plain message for people.
 * The website and the assistants get the same reason, so an AI always learns why it was refused.
 */
export type ErrorCode =
  | "VALIDATION" | "UNAUTHORIZED" | "NOT_FOUND" | "CONFLICT" | "FORBIDDEN"
  | "ALLERGEN_BLOCKED" | "DIET_BLOCKED" | "RESTAURANT_CLOSED" | "OUT_OF_AREA"
  | "DIFFERENT_RESTAURANT" | "QUANTITY_LIMIT" | "EMPTY_CART" | "CART_NEEDS_FIX"
  | "CONFIRMATION_INVALID" | "CONFIRMATION_EXPIRED" | "CONFIRMATION_USED" | "CART_CHANGED"
  | "SECOND_CONFIRMATION_REQUIRED" | "OVER_ORDER_LIMIT" | "USER_HAS_NOT_CONFIRMED"
  | "CANNOT_CANCEL";

// The web status number for each code. Codes not listed here use 422: "understood, but not allowed".
const STATUS: Partial<Record<ErrorCode, number>> = {
  VALIDATION: 400, UNAUTHORIZED: 401, FORBIDDEN: 403, NOT_FOUND: 404, CONFLICT: 409,
};

export class TwiggyError extends Error {
  constructor(
    public readonly code: ErrorCode,
    message: string,
    public readonly details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "TwiggyError";
  }
  get status(): number {
    return STATUS[this.code] ?? 422;
  }
  toJSON() {
    return { ok: false as const, code: this.code, message: this.message, ...this.details };
  }
}
