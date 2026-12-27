/**
 * SETTINGS
 * Every number and switch the app uses, in one place.
 * Each one can be changed in the .env file (or on Render) without touching the code.
 */
// Reads a number setting. Empty means "use the default". Text that is not a number stops the app with a clear message.
const num = (key: string, fallback: number): number => {
  const raw = process.env[key];
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) throw new Error(`${key} must be a number, got "${raw}"`);
  return n;
};
// Reads an on/off setting. "1", "true", "yes" and "on" all mean on.
const flag = (key: string, fallback: boolean): boolean => {
  const raw = process.env[key];
  return raw === undefined || raw === "" ? fallback : /^(1|true|yes|on)$/i.test(raw);
};

export const config = {
  // The app opens at http://localhost:3000.
  port: num("PORT", 3000),
  // True on a real server, false on a laptop.
  production: process.env.NODE_ENV === "production",
  /** Set to a Postgres URL (Neon, Supabase, Render). When empty we use embedded Postgres (PGlite). */
  databaseUrl: process.env.DATABASE_URL ?? "",
  /** Folder for embedded Postgres. "memory" keeps everything in RAM (tests use this). */
  pgliteDir: process.env.PGLITE_DIR ?? ".pgdata",
  // The folder with the dataset files.
  dataDir: process.env.DATA_DIR ?? "data",

  /** A confirmation id dies after this many seconds. */
  confirmationTtlSeconds: num("CONFIRMATION_TTL_SECONDS", 600),
  /** Orders above this total need a second, separate confirmation. */
  highValueLimit: num("HIGH_VALUE_LIMIT", 2000),
  // Nobody can order more than this many of one dish.
  maxQuantityPerDish: num("MAX_QUANTITY_PER_DISH", 25),

  /** Straight-line rider speed used for ETA. 20 km/h is deliberately cautious for city traffic. */
  riderKmPerHour: num("RIDER_KM_PER_HOUR", 20),
  /**
   * The dataset README says `is_open` decides whether a restaurant takes orders, so that is the rule.
   * Turn this on to also block orders outside the listed `open_hours` (India time).
   */
  enforceOpenHours: flag("ENFORCE_OPEN_HOURS", false),

  /** Simulator: seconds an order rests in PLACED and in ACCEPTED, and real seconds per simulated minute. */
  simHoldSeconds: num("SIM_HOLD_SECONDS", 20),
  simSecondsPerMinute: num("SIM_SECONDS_PER_MINUTE", 2),

  /** Proxies between the internet and this server, so limits see the visitor's address and not the proxy's. */
  trustProxy: num("TRUST_PROXY", 1),
  /** Off only for load tests on your own machine. */
  rateLimits: flag("RATE_LIMITS", true),
  // Lets automated tests create test users. Can be switched off.
  evalTokensEnabled: flag("EVAL_TOKENS_ENABLED", true),
  // How many days a login lasts: website, outside assistant (Claude), test user.
  tokenDays: { web: 14, mcp: 90, eval: 7 },

  // The AI model. If these are empty, Genie uses its built-in rules instead.
  llm: {
    baseUrl: (process.env.LLM_BASE_URL ?? "").replace(/\/$/, ""),
    apiKey: process.env.LLM_API_KEY ?? "",
    model: process.env.LLM_MODEL ?? "",
    /** USD per million tokens, used only for the cost column in the evals. */
    priceIn: num("LLM_PRICE_IN", 0),
    priceOut: num("LLM_PRICE_OUT", 0),
    // The most rounds a model gets in one reply, so it can never loop forever.
    maxSteps: num("LLM_MAX_STEPS", 10),
    // Give up on the model after 45 seconds.
    timeoutMs: num("LLM_TIMEOUT_MS", 45_000),
    /** Spread calls out to stay under a free plan's limit. 0 means no pacing. Useful for evals. */
    requestsPerMinute: num("LLM_REQUESTS_PER_MINUTE", 0),
  },
};

// Is an AI model set up? All three values are needed.
export const llmEnabled = (): boolean => Boolean(config.llm.baseUrl && config.llm.apiKey && config.llm.model);
