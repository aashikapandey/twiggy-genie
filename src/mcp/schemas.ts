/**
 * THE TOOL FORMS
 * What each of the 8 tools accepts (inputs) and returns (outputs).
 * The AI reads the describe() texts to learn how to use a tool, so they are written for the AI.
 */
import { z } from "zod";
import { DIETS } from "../domain/diet.js";

// Used by several tools. These can only make the limits stricter.
const extraLimits = {
  exclude_allergens: z.array(z.string()).optional().describe("Extra ingredients to avoid for this request, e.g. [\"peanut\"]. The profile's allergies always apply as well."),
  diet: z.enum(DIETS).optional().describe("A stricter diet for this request. It cannot loosen the profile's diet."),
};
const excludeWords = z.array(z.string()).optional().describe("Leave out dishes with these words in the name, when the user dislikes something, e.g. [\"paneer\"]. For allergies use exclude_allergens.");
const spice = (text: string) => z.number().int().min(0).max(5).optional().describe(text);
const dishId = z.string().min(1).describe("Dish id, e.g. D0001");
const orderId = z.string().optional().describe("Order id, e.g. TW1A2B3C4D. Leave out for the latest order.");

// The building blocks of the answers.
const limits = z.object({ diet: z.enum(DIETS), allergens: z.array(z.string()) });
const restaurant = z.object({
  restaurant_id: z.string(), name: z.string(), city: z.string(), cuisine: z.string(), description: z.string(), rating: z.number(),
  price_band: z.number(), open_hours: z.string(), is_open: z.boolean(), delivers_to_you: z.boolean(), distance_km: z.number(), travel_minutes: z.number(),
});
const dish = z.object({
  dish_id: z.string(), name: z.string(), price: z.number().describe("Rupees"), veg_type: z.enum(["veg", "egg", "nonveg"]), jain_friendly: z.boolean(),
  spice_level: z.number().describe("0 none to 5 very hot"), allergens: z.array(z.string()), rating: z.number(),
  prep_minutes: z.number(), eta_minutes: z.number().describe("prep_minutes plus travel time to the user"),
});
const cart = z.object({
  restaurant: z.object({ restaurant_id: z.string(), name: z.string(), cuisine: z.string(), is_open: z.boolean() }).nullable(),
  items: z.array(z.object({
    dish_id: z.string(), name: z.string(), quantity: z.number(), unit_price: z.number(), line_total: z.number(), veg_type: z.string(),
    spice_level: z.number(), allergens: z.array(z.string()), added_by: z.string(),
  })),
  item_count: z.number(), total: z.number().describe("Rupees. The sum of the items; Twiggy adds no hidden fees."),
  eta_minutes: z.number().describe("0 while the cart is empty"), prep_minutes: z.number(), travel_minutes: z.number(),
  problems: z.array(z.string()).describe("Anything that stops this cart from being ordered"),
});
const order = z.object({
  order_id: z.string(), status: z.enum(["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED", "CANCELLED"]), total: z.number(),
  eta_minutes: z.number(), deliver_to: z.string(), placed_at: z.string(), restaurant: z.object({ restaurant_id: z.string(), name: z.string() }),
  items: z.array(z.object({ dish_id: z.string(), name: z.string(), quantity: z.number(), unit_price: z.number(), added_by: z.string() })),
  timeline: z.array(z.object({ status: z.string(), at: z.string() })), can_cancel: z.boolean(),
});

// What each tool accepts.
export const inputs = {
  search_restaurants: {
    query: z.string().max(200).optional().describe("Dish, cuisine or restaurant words, e.g. \"paneer biryani\". Put diet, allergies, price, time and spice in the other fields. Diet and allergy words typed here are still read as limits."),
    cuisine: z.string().optional().describe("South Indian, North Indian, Chinese, Biryani, Street Food, Healthy, Seafood or Desserts"),
    max_price: z.number().min(1).optional().describe("Highest price of one dish, in rupees"),
    max_eta_minutes: z.number().min(1).optional().describe("Latest acceptable delivery time in minutes"),
    min_rating: z.number().min(0).max(5).optional().describe("Lowest restaurant rating"),
    min_spice: spice("Use 3 for \"spicy\" and 4 for \"very spicy\""),
    max_spice: spice("Use 2 for \"mild\" or \"less spicy\""),
    ...extraLimits,
    exclude_words: excludeWords,
    sort_by: z.enum(["best", "price", "eta", "rating"]).optional().describe("Default best"),
    include_closed: z.boolean().optional().describe("Also list closed restaurants. They cannot take orders."),
    limit: z.number().int().min(1).max(20).optional().describe("How many restaurants, default 5"),
  },
  get_menu: {
    restaurant_id: z.string().min(1).describe("Restaurant id, e.g. R001"),
    max_price: z.number().min(1).optional().describe("Highest price of one dish, in rupees"),
    min_spice: spice("Lowest spice level, 0 to 5"),
    max_spice: spice("Highest spice level, 0 to 5"),
    ...extraLimits,
    exclude_words: excludeWords,
  },
  add_to_cart: {
    dish_id: dishId,
    quantity: z.number().int().min(0).max(100).optional().describe("Default 1"),
    mode: z.enum(["add", "set"]).optional().describe("\"add\" (default) puts this many more in the cart. \"set\" makes the quantity exactly this number: use it for \"make it two\", or with 0 to remove the dish."),
    replace_dish_id: z.string().optional().describe("Swap: take this dish out of the cart and put dish_id in. If dish_id is refused, nothing changes."),
    start_new_cart: z.boolean().optional().describe("Drop a cart from another restaurant first. Ask the user before using it."),
    ...extraLimits,
  },
  view_cart: {},
  preview_order: {
    max_total: z.number().min(1).optional().describe("Only if the user named a limit for this order: the most they will pay. It replaces their usual budget. If the cart is above it, no confirmation id is issued."),
  },
  place_order: {
    confirmation_id: z.string().min(1).describe("The id from the newest preview_order, used only after the user said yes to that preview"),
  },
  track_order: { order_id: orderId },
  cancel_order: { order_id: orderId },
};

// What each tool returns.
export const outputs = {
  search_restaurants: {
    match: z.enum(["exact", "closest", "none"]).describe("closest means the request itself was not found, so check with the user"),
    note: z.string(),
    restaurants: z.array(restaurant.extend({ eta_minutes: z.number(), matching_dishes: z.array(dish) })),
    total_matching_dishes: z.number(),
    blocked_for_you: z.array(z.object({ name: z.string(), cuisine: z.string(), reason: z.string() })).describe("Matches left out because of diet or allergies"),
    applied_limits: limits,
    limits_from_query: z.array(z.string()).describe("Words in the query that were read as diet or allergy limits, not as food"),
    safe_alternatives: z.array(dish.extend({ restaurant_id: z.string(), restaurant_name: z.string(), cuisine: z.string() }))
      .describe("Only when nothing fits: real dishes this user can order. Offer these, never a dish you made up."),
  },
  get_menu: {
    restaurant, note: z.string(), dishes: z.array(dish).describe("Only dishes this user can order"),
    blocked_for_you: z.array(z.object({ dish_id: z.string(), name: z.string(), reason: z.string() })),
  },
  add_to_cart: cart.shape,
  view_cart: cart.shape,
  preview_order: {
    confirmation_id: z.string(), expires_at: z.string(), cart, total: z.number(), eta_minutes: z.number(), deliver_to: z.string(),
    over_budget: z.boolean(), needs_second_confirmation: z.boolean(), warnings: z.array(z.string()),
  },
  place_order: order.shape,
  track_order: order.shape,
  cancel_order: order.shape,
};
export type ToolName = keyof typeof inputs;
export const TOOL_NAMES = Object.keys(inputs) as ToolName[];
