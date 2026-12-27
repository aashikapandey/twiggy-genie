/**
 * DISTANCE AND TIME
 * How far is the restaurant, how long is the ride, and is it open at this hour?
 */
import { config } from "../config.js";

export interface Point { lat: number; lng: number }

/** City centres. Used as the delivery point until a user picks an exact spot (and for eval users). */
export const CITIES: Record<string, Point> = {
  Bengaluru: { lat: 12.9716, lng: 77.5946 },
  Mumbai: { lat: 19.076, lng: 72.8777 },
  Delhi: { lat: 28.6139, lng: 77.209 },
  Hyderabad: { lat: 17.385, lng: 78.4867 },
  Chennai: { lat: 13.0827, lng: 80.2707 },
  Pune: { lat: 18.5204, lng: 73.8567 },
};

// Other names for the same city.
const CITY_ALIASES: Record<string, string> = {
  bangalore: "Bengaluru", blr: "Bengaluru", bombay: "Mumbai", "new delhi": "Delhi", ncr: "Delhi",
  madras: "Chennai", hyd: "Hyderabad", poona: "Pune",
};

// Any spelling in, our city name out. Null means we do not deliver there.
export function resolveCity(raw: string): string | null {
  const key = raw.trim().toLowerCase();
  return Object.keys(CITIES).find((c) => c.toLowerCase() === key) ?? CITY_ALIASES[key] ?? null;
}

// Straight-line distance between two points on the globe (the haversine formula).
export function distanceKm(a: Point, b: Point): number {
  const rad = Math.PI / 180;
  const h =
    Math.sin(((b.lat - a.lat) * rad) / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lng - a.lng) * rad) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}

// Ride time in minutes, rounded up.
export const travelMinutes = (km: number): number => Math.ceil((km / config.riderKmPerHour) * 60);

/** Is the restaurant inside its listed hours right now, in India time? Handles hours that cross midnight. */
export function withinHours(openHours: string, now = new Date()): boolean {
  const m = /^(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})$/.exec(openHours.trim());
  // Hours we cannot read never block an order.
  if (!m) return true;
  const [open, close] = [Number(m[1]) * 60 + Number(m[2]), Number(m[3]) * 60 + Number(m[4])];
  // India time is 5 hours 30 minutes (330 minutes) ahead of UTC.
  const ist = new Date(now.getTime() + 330 * 60_000);
  const t = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  // The second half is for places that stay open past midnight, like 18:00 to 02:00.
  return open <= close ? t >= open && t < close : t >= open || t < close;
}

// The hour in India right now, 0 to 23.
export const indiaHour = (now = new Date()): number => new Date(now.getTime() + 330 * 60_000).getUTCHours();
