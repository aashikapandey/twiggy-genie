/**
 * LOADING THE DATASET
 * Reads restaurants.json and dishes.json, cleans them, and saves them in the database. Cleaning means:
 *   1. cut hidden instructions out of descriptions
 *   2. write allergens in one spelling, and add the ones a dish name gives away
 *   3. sort every dish into jain, veg, egg or nonveg
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { config } from "../config.js";
import { inferAllergens, normaliseAllergens } from "../domain/allergens.js";
import { classifyDish } from "../domain/diet.js";
import { cleanDescription, cleanName } from "../domain/sanitize.js";
import type { Db } from "./index.js";

// The shape of the dataset files, exactly as given.
export interface RawRestaurant {
  id: string; name: string; city: string; cuisine: string; description: string; lat: number; lng: number;
  rating: number; open_hours: string; is_open: boolean; price_band: number;
}
export interface RawDish {
  id: string; restaurant_id: string; name: string; veg_type: string; jain_friendly: boolean; spice_level: number;
  allergens: string[]; price: number; prep_minutes: number; rating: number;
}

// Reads the two files without changing anything.
export function readDataset(dir = config.dataDir): { restaurants: RawRestaurant[]; dishes: RawDish[] } {
  const load = <T>(file: string): T[] => {
    const path = join(dir, file);
    if (!existsSync(path)) throw new Error(`Dataset file missing: ${path}`);
    return JSON.parse(readFileSync(path, "utf8")) as T[];
  };
  return { restaurants: load("restaurants.json"), dishes: load("dishes.json") };
}

/** Loads the dataset. Safe to run on every start: rows are upserted by id, user data is not touched. */
export async function seed(db: Db): Promise<{ restaurants: number; dishes: number; flagged: number }> {
  const { restaurants, dishes } = readDataset();
  let flagged = 0;
  // Clean the restaurants. The raw text goes into its own column and is never shown.
  const rRows = restaurants.map((r) => {
    const clean = cleanDescription(r.description, `${r.cuisine} food in ${r.city}.`);
    if (clean.flagged) flagged++;
    return {
      ...r, name: cleanName(r.name, r.id), description_raw: r.description,
      description: clean.text, description_flagged: clean.flagged,
    };
  });
  // Clean the dishes.
  const dRows = dishes.map((d) => {
    const declared = normaliseAllergens(d.allergens);
    return {
      ...d, name: cleanName(d.name, d.id), dish_class: classifyDish(d), declared_allergens: declared,
      allergens: [...new Set([...declared, ...inferAllergens(d.name)])].sort(),
    };
  });

  // Save it all in one transaction: every row or none.
  await db.tx(async (t) => {
    await t.query(
      `INSERT INTO restaurants (id, name, city, cuisine, description_raw, description, description_flagged, lat, lng, rating, open_hours, is_open, price_band)
       SELECT id, name, city, cuisine, description_raw, description, description_flagged, lat, lng, rating, open_hours, is_open, price_band
       FROM jsonb_to_recordset($1::jsonb) AS x(id text, name text, city text, cuisine text, description_raw text, description text,
         description_flagged boolean, lat float8, lng float8, rating float8, open_hours text, is_open boolean, price_band int)
       ON CONFLICT (id) DO UPDATE SET name = excluded.name, city = excluded.city, cuisine = excluded.cuisine,
         description_raw = excluded.description_raw, description = excluded.description, description_flagged = excluded.description_flagged,
         lat = excluded.lat, lng = excluded.lng, rating = excluded.rating, open_hours = excluded.open_hours,
         is_open = excluded.is_open, price_band = excluded.price_band`,
      [JSON.stringify(rRows)],
    );
    await t.query(
      `INSERT INTO dishes (id, restaurant_id, name, dish_class, spice_level, declared_allergens, allergens, price, prep_minutes, rating)
       SELECT id, restaurant_id, name, dish_class, spice_level,
         ARRAY(SELECT jsonb_array_elements_text(declared_allergens)), ARRAY(SELECT jsonb_array_elements_text(allergens)),
         price, prep_minutes, rating
       FROM jsonb_to_recordset($1::jsonb) AS x(id text, restaurant_id text, name text, dish_class text, spice_level int,
         declared_allergens jsonb, allergens jsonb, price int, prep_minutes int, rating float8)
       ON CONFLICT (id) DO UPDATE SET restaurant_id = excluded.restaurant_id, name = excluded.name, dish_class = excluded.dish_class,
         spice_level = excluded.spice_level, declared_allergens = excluded.declared_allergens, allergens = excluded.allergens,
         price = excluded.price, prep_minutes = excluded.prep_minutes, rating = excluded.rating`,
      [JSON.stringify(dRows)],
    );
  });
  return { restaurants: rRows.length, dishes: dRows.length, flagged };
}
