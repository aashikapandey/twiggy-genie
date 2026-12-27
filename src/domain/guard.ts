/**
 * THE SAFETY GUARD
 * Decides if a dish is allowed for this user. Every part of the app asks this one file,
 * so there is only one place to get this right.
 */
import { allergenLabel } from "./allergens.js";
import { type Diet, type DishClass, dietAllows, dietLabel, stricterDiet } from "./diet.js";
import { TwiggyError } from "./errors.js";

/** What this user, and this order, will not accept. */
export interface Limits { diet: Diet; allergens: string[] }
export interface GuardedDish { name: string; dish_class: DishClass; allergens: string[] }
export interface Block { code: "ALLERGEN_BLOCKED" | "DIET_BLOCKED"; reason: string; allergens?: string[] }

/** Profile plus anything extra said for this order. Extras can only tighten. */
export const tighten = (profile: Limits, extra: { diet?: Diet | null; allergens?: string[] }): Limits => ({
  diet: stricterDiet(profile.diet, extra.diet),
  allergens: [...new Set([...profile.allergens, ...(extra.allergens ?? [])])],
});

/**
 * The safety rule itself. Search, menu, add to cart, preview and place all call this one function.
 * It reads structured columns only, so nothing written in a description can change its answer.
 */
export function checkDish(dish: GuardedDish, limits: Limits): Block | null {
  // Check 1: does the dish contain something the user avoids?
  const hit = dish.allergens.filter((a) => limits.allergens.includes(a));
  if (hit.length) {
    return {
      code: "ALLERGEN_BLOCKED",
      reason: `${dish.name} contains ${hit.map(allergenLabel).join(" and ")}, which is on the avoid list`,
      allergens: hit,
    };
  }
  // Check 2: does the dish fit the diet?
  if (!dietAllows(limits.diet, dish.dish_class)) {
    const what = { nonveg: "not vegetarian", egg: "made with egg", veg: "not Jain friendly", jain: "Jain" }[dish.dish_class];
    return { code: "DIET_BLOCKED", reason: `${dish.name} is ${what}, so it does not fit a ${dietLabel[limits.diet]} diet` };
  }
  // Both checks passed, so the dish is fine.
  return null;
}

// The same check, but it stops with an error. Used when a dish is about to enter the cart.
export function assertDishAllowed(dish: GuardedDish, limits: Limits): void {
  const block = checkDish(dish, limits);
  if (block) throw new TwiggyError(block.code, `${block.reason}. It was not added.`, { allergens: block.allergens });
}
