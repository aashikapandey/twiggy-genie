/**
 * ACCOUNTS AND TOKENS
 * Sign up, log in, profiles and tokens. A token is a long random key that proves who you are.
 * The app never believes a user id sent in a request. It always finds the user from the token.
 */
import { createHash, randomBytes, randomUUID, scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { config } from "../config.js";
import type { Db } from "../db/index.js";
import { normaliseAllergens } from "../domain/allergens.js";
import { type Diet, DIETS, parseDiet } from "../domain/diet.js";
import { TwiggyError } from "../domain/errors.js";
import { CITIES, resolveCity } from "../domain/geo.js";

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number, opts: object) => Promise<Buffer>;
// Slow on purpose, so a stolen database cannot be cracked by guessing passwords quickly.
const SCRYPT = { N: 2 ** 15, r: 8, p: 1, maxmem: 128 * 1024 * 1024 };

export interface User {
  id: string; email: string | null; name: string; kind: "member" | "eval"; city: string; address: string;
  lat: number; lng: number; diet: Diet; allergens: string[]; budget: number | null;
}
export type TokenKind = "web" | "mcp" | "eval" | "agent";
export interface ProfileInput {
  name?: string; city?: string; address?: string; lat?: number | null; lng?: number | null;
  diet?: string; allergens?: string[]; budget?: number | null;
}

// The columns we read. The password is not one of them.
const COLS = "id, email, name, kind, city, address, lat, lng, diet, allergens, budget";
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

// Scrambles the password. Only the scrambled form is saved, never the real one.
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  return `${salt.toString("base64")}.${(await scrypt(password, salt, 32, SCRYPT)).toString("base64")}`;
}
// Scrambles the typed password the same way and compares the two.
async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [salt, hash] = stored.split(".").map((p) => Buffer.from(p, "base64"));
  return !!salt && !!hash && timingSafeEqual(await scrypt(password, salt, hash.length, SCRYPT), hash);
}

/** Validates a profile. A diet or allergen we cannot understand is an error, never a silent default. */
export function readProfile(input: ProfileInput, current?: User) {
  const diet = input.diet === undefined ? (current?.diet ?? "veg") : parseDiet(input.diet);
  if (!diet) throw new TwiggyError("VALIDATION", `diet must be one of ${DIETS.join(", ")}`);
  const rawCity = input.city ?? current?.city ?? "Bengaluru";
  const city = resolveCity(rawCity);
  if (!city) throw new TwiggyError("VALIDATION", `Twiggy delivers in ${Object.keys(CITIES).join(", ")}. "${rawCity}" is not one of them.`);
  const budget = input.budget === undefined ? (current?.budget ?? null) : input.budget;
  if (budget !== null && (!Number.isFinite(budget) || budget <= 0)) throw new TwiggyError("VALIDATION", "budget must be a positive number of rupees");

  // Same city and no new location sent: keep the saved spot on the map.
  const stays = current && city === current.city && input.lat === undefined;
  const centre = CITIES[city]!;
  const lat = stays ? current.lat : (input.lat ?? centre.lat);
  const lng = stays ? current.lng : (input.lng ?? centre.lng);
  if (Math.abs(lat - centre.lat) > 0.5 || Math.abs(lng - centre.lng) > 0.5) throw new TwiggyError("VALIDATION", `That location is outside ${city}`);
  return {
    name: (input.name ?? current?.name ?? "Guest").trim().slice(0, 60) || "Guest",
    city, lat, lng, diet,
    address: (input.address ?? (current?.city === city ? current.address : undefined) ?? `${city} city centre`).trim().slice(0, 200) || `${city} city centre`,
    allergens: input.allergens === undefined ? (current?.allergens ?? []) : normaliseAllergens(input.allergens),
    budget: budget === null ? null : Math.round(budget),
  };
}

// Creates the user and an empty cart.
async function insertUser(db: Db, kind: User["kind"], profile: ProfileInput, email: string | null, passwordHash: string | null): Promise<User> {
  const p = readProfile(profile);
  const rows = await db.query<User>(
    `INSERT INTO users (id, email, password_hash, name, kind, city, address, lat, lng, diet, allergens, budget)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT (email) DO NOTHING RETURNING ${COLS}`,
    [randomUUID(), email, passwordHash, p.name, kind, p.city, p.address, p.lat, p.lng, p.diet, p.allergens, p.budget],
  );
  if (!rows[0]) throw new TwiggyError("CONFLICT", "An account with this email already exists. Log in instead.");
  await db.query("INSERT INTO carts (user_id) VALUES ($1)", [rows[0].id]);
  return rows[0];
}

// Checks that the email looks right and makes it lowercase.
const cleanEmail = (raw: unknown): string => {
  const email = String(raw ?? "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200) throw new TwiggyError("VALIDATION", "Enter a valid email address");
  return email;
};

// Creates an account with email and password.
export async function signUp(db: Db, email: unknown, password: unknown, profile: ProfileInput): Promise<User> {
  if (typeof password !== "string" || password.trim().length < 8 || password.length > 200) throw new TwiggyError("VALIDATION", "Password needs at least 8 characters");
  return insertUser(db, "member", profile, cleanEmail(email), await hashPassword(password));
}

// A made-up password, checked when the email does not exist. The reason is explained inside logIn.
let decoy: Promise<string> | undefined;
export async function logIn(db: Db, email: unknown, password: unknown): Promise<User> {
  const [row] = await db.query<User & { password_hash: string }>(`SELECT ${COLS}, password_hash FROM users WHERE email = $1`, [cleanEmail(email)]);
  // Same work whether or not the email exists, so response time does not reveal who has an account.
  const stored = row?.password_hash ?? (await (decoy ??= hashPassword(randomUUID())));
  const ok = await verifyPassword(String(password ?? ""), stored);
  if (!row || !ok) throw new TwiggyError("UNAUTHORIZED", "Email or password is wrong");
  const { password_hash: _drop, ...user } = row;
  return user;
}

/** "Try it without an account": a normal user that nobody can log back into later. */
export const createGuest = (db: Db, profile: ProfileInput): Promise<User> => insertUser(db, "member", { name: "Guest", ...profile }, null, null);

/** A fresh user per call, for the automated tests. */
export const createEvalUser = (db: Db, profile: ProfileInput): Promise<User> => insertUser(db, "eval", { name: "Eval user", ...profile }, null, null);

// Saves changes to the profile.
export async function updateProfile(db: Db, user: User, input: ProfileInput): Promise<User> {
  const p = readProfile(input, user);
  const [row] = await db.query<User>(
    `UPDATE users SET name=$2, city=$3, address=$4, lat=$5, lng=$6, diet=$7, allergens=$8, budget=$9 WHERE id=$1 RETURNING ${COLS}`,
    [user.id, p.name, p.city, p.address, p.lat, p.lng, p.diet, p.allergens, p.budget],
  );
  return row!;
}

// Makes a new token. We save only its fingerprint (SHA-256), so nobody can read tokens out of the database.
export async function issueToken(db: Db, userId: string, kind: TokenKind, ttlSeconds: number, label = ""): Promise<string> {
  const token = `twg_${kind}_${randomBytes(24).toString("base64url")}`;
  await db.query("INSERT INTO tokens (token_hash, user_id, kind, label, expires_at) VALUES ($1,$2,$3,$4,$5)", [
    sha256(token), userId, kind, label.slice(0, 60), new Date(Date.now() + ttlSeconds * 1000),
  ]);
  return token;
}

// Token in, user out. The token must exist, be in time, and be of an allowed kind.
export async function userFromToken(db: Db, token: string, kinds: TokenKind[]): Promise<User | null> {
  if (!token.startsWith("twg_") || token.length > 200) return null;
  const [row] = await db.query<User>(
    `SELECT ${COLS.split(", ").map((c) => `u.${c}`).join(", ")} FROM tokens t JOIN users u ON u.id = t.user_id
     WHERE t.token_hash = $1 AND t.expires_at > now() AND t.kind = ANY($2)`,
    [sha256(token), kinds],
  );
  return row ?? null;
}

// Switches off one token. Used for log out.
export const revokeToken = (db: Db, token: string) => db.query("DELETE FROM tokens WHERE token_hash = $1", [sha256(token)]);
// Switches off the token the user gave to Claude or Cursor.
export const revokeMcpTokens = (db: Db, userId: string) => db.query("DELETE FROM tokens WHERE user_id = $1 AND kind = 'mcp'", [userId]);
