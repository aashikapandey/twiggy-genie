-- THE DATABASE TABLES
-- Plain Postgres. Runs the same on Neon, Supabase and the small Postgres inside the app.
-- "IF NOT EXISTS" makes it safe to run on every start.

-- One row per person: login, address, diet, allergies and usual budget.
CREATE TABLE IF NOT EXISTS users (
  id            uuid PRIMARY KEY,
  email         text UNIQUE,                       -- NULL for eval users
  password_hash text,
  name          text NOT NULL,
  kind          text NOT NULL DEFAULT 'member' CHECK (kind IN ('member', 'eval')),
  city          text NOT NULL,
  address       text NOT NULL,
  lat           double precision NOT NULL,
  lng           double precision NOT NULL,
  diet          text NOT NULL CHECK (diet IN ('jain', 'veg', 'eggetarian', 'nonveg')),
  allergens     text[] NOT NULL DEFAULT '{}',
  budget        integer CHECK (budget IS NULL OR budget > 0),
  created_at    timestamptz NOT NULL DEFAULT now()
);

-- Only the SHA-256 of a token is stored. A leaked database does not leak logins.
CREATE TABLE IF NOT EXISTS tokens (
  token_hash text PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind       text NOT NULL CHECK (kind IN ('web', 'mcp', 'eval', 'agent')),
  label      text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS tokens_user ON tokens(user_id);

-- Loaded from the dataset by seed.ts.
CREATE TABLE IF NOT EXISTS restaurants (
  id                  text PRIMARY KEY,
  name                text NOT NULL,
  city                text NOT NULL,
  cuisine             text NOT NULL,
  description_raw     text NOT NULL,               -- never leaves the database
  description         text NOT NULL,               -- cleaned, safe to show
  description_flagged boolean NOT NULL,
  lat                 double precision NOT NULL,
  lng                 double precision NOT NULL,
  rating              double precision NOT NULL,
  open_hours          text NOT NULL,
  is_open             boolean NOT NULL,
  price_band          integer NOT NULL
);
CREATE INDEX IF NOT EXISTS restaurants_city ON restaurants(city);

-- Loaded from the dataset by seed.ts. dish_class and allergens are what the safety guard reads.
CREATE TABLE IF NOT EXISTS dishes (
  id                 text PRIMARY KEY,
  restaurant_id      text NOT NULL REFERENCES restaurants(id),
  name               text NOT NULL,
  dish_class         text NOT NULL CHECK (dish_class IN ('jain', 'veg', 'egg', 'nonveg')),
  spice_level        integer NOT NULL,
  declared_allergens text[] NOT NULL,
  allergens          text[] NOT NULL,              -- declared plus inferred from the name
  price              integer NOT NULL CHECK (price > 0),
  prep_minutes       integer NOT NULL,
  rating             double precision NOT NULL
);
CREATE INDEX IF NOT EXISTS dishes_restaurant ON dishes(restaurant_id);

-- One cart per user. avoid_allergens and diet hold extra limits the user gave for this order only.
CREATE TABLE IF NOT EXISTS carts (
  user_id         uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  restaurant_id   text REFERENCES restaurants(id),
  avoid_allergens text[] NOT NULL DEFAULT '{}',
  diet            text,
  updated_at      timestamptz NOT NULL DEFAULT now()
);
-- The dishes in each cart.
CREATE TABLE IF NOT EXISTS cart_items (
  user_id  uuid NOT NULL REFERENCES carts(user_id) ON DELETE CASCADE,
  dish_id  text NOT NULL REFERENCES dishes(id),
  added_by text NOT NULL DEFAULT '',               -- friend's name in a group order
  quantity integer NOT NULL CHECK (quantity > 0),
  position bigint GENERATED ALWAYS AS IDENTITY,
  PRIMARY KEY (user_id, dish_id, added_by)
);

-- The heart of the confirmation flow. An order needs a row here: same user, same cart, unused, unexpired.
CREATE TABLE IF NOT EXISTS confirmations (
  id           text PRIMARY KEY,
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  cart_hash    text NOT NULL,
  total        integer NOT NULL,
  needs_second boolean NOT NULL,
  stage        integer NOT NULL CHECK (stage IN (1, 2)),
  created_at   timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL,
  used_at      timestamptz
);
CREATE INDEX IF NOT EXISTS confirmations_user ON confirmations(user_id);

-- One row per order. next_at is when the simulator moves it to the next stage.
CREATE TABLE IF NOT EXISTS orders (
  id              text PRIMARY KEY,
  user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  restaurant_id   text NOT NULL REFERENCES restaurants(id),
  confirmation_id text NOT NULL UNIQUE REFERENCES confirmations(id),   -- one id, one order, enforced by the database
  status          text NOT NULL CHECK (status IN ('PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED')),
  total           integer NOT NULL,
  eta_minutes     integer NOT NULL,
  prep_minutes    integer NOT NULL,
  travel_minutes  integer NOT NULL,
  address         text NOT NULL,
  placed_at       timestamptz NOT NULL DEFAULT now(),
  next_at         timestamptz
);
CREATE INDEX IF NOT EXISTS orders_user ON orders(user_id, placed_at DESC);
CREATE INDEX IF NOT EXISTS orders_due ON orders(next_at) WHERE next_at IS NOT NULL;

-- What was ordered. Name and price are copied, so a later menu change does not rewrite old orders.
CREATE TABLE IF NOT EXISTS order_items (
  order_id text NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  dish_id  text NOT NULL REFERENCES dishes(id),
  name     text NOT NULL,
  price    integer NOT NULL,
  quantity integer NOT NULL,
  added_by text NOT NULL DEFAULT '',
  PRIMARY KEY (order_id, dish_id, added_by)
);
-- The time each stage was reached.
CREATE TABLE IF NOT EXISTS order_events (
  order_id text NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  status   text NOT NULL,
  at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (order_id, status)
);

-- What Genie remembers about the chat, such as an open question or an allergy.
CREATE TABLE IF NOT EXISTS conversations (
  user_id    uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  state      jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
-- The chat history.
CREATE TABLE IF NOT EXISTS messages (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role       text NOT NULL CHECK (role IN ('user', 'assistant')),
  content    text NOT NULL,
  meta       jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS messages_user ON messages(user_id, id);

-- Links for ordering with friends. They expire after 3 hours.
CREATE TABLE IF NOT EXISTS group_orders (
  code          text PRIMARY KEY,
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  restaurant_id text NOT NULL REFERENCES restaurants(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL
);
-- Set when the host places the order, so a friend's open page can say it was placed.
ALTER TABLE group_orders ADD COLUMN IF NOT EXISTS order_id text;
