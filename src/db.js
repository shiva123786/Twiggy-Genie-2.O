import { DatabaseSync } from 'node:sqlite'; // built into Node >= 22.5: no native compile step
import fs from 'node:fs';
import path from 'node:path';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  password_hash TEXT NOT NULL,
  salt TEXT NOT NULL,
  diet TEXT NOT NULL DEFAULT 'nonveg' CHECK (diet IN ('veg','jain','eggetarian','nonveg')),
  allergens TEXT NOT NULL DEFAULT '[]',
  city TEXT NOT NULL DEFAULT 'Bengaluru',
  address TEXT NOT NULL DEFAULT '',
  lat REAL NOT NULL, lng REAL NOT NULL,
  budget INTEGER NOT NULL DEFAULT 500,
  is_eval INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS restaurants (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, city TEXT NOT NULL, area TEXT, cuisine TEXT NOT NULL,
  lat REAL NOT NULL, lng REAL NOT NULL, rating REAL NOT NULL, prep_base_min INTEGER NOT NULL,
  open_hour INTEGER NOT NULL, close_hour INTEGER NOT NULL, force_closed INTEGER NOT NULL DEFAULT 0,
  description TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_rest_city ON restaurants(city);
CREATE TABLE IF NOT EXISTS dishes (
  id TEXT PRIMARY KEY, restaurant_id TEXT NOT NULL REFERENCES restaurants(id),
  name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', price INTEGER NOT NULL,
  diet TEXT NOT NULL CHECK (diet IN ('veg','egg','nonveg')), jain INTEGER NOT NULL DEFAULT 0,
  spice INTEGER NOT NULL DEFAULT 0, allergens TEXT NOT NULL DEFAULT '[]',
  prep_min INTEGER NOT NULL, rating REAL NOT NULL, available INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_dish_rest ON dishes(restaurant_id);
-- A cart belongs to exactly one user and one restaurant.
CREATE TABLE IF NOT EXISTS carts (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  restaurant_id TEXT REFERENCES restaurants(id), updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS cart_items (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  dish_id TEXT NOT NULL REFERENCES dishes(id), quantity INTEGER NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (user_id, dish_id)
);
-- Single-use, expiring, cart-bound confirmation ids issued by preview_order.
CREATE TABLE IF NOT EXISTS confirmations (
  id TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  cart_hash TEXT NOT NULL, total INTEGER NOT NULL, requires_ack INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0, order_id TEXT
);
CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id), items TEXT NOT NULL,
  subtotal INTEGER NOT NULL, delivery_fee INTEGER NOT NULL, tax INTEGER NOT NULL, total INTEGER NOT NULL,
  status TEXT NOT NULL, placed_at INTEGER NOT NULL, prep_minutes INTEGER NOT NULL, travel_minutes INTEGER NOT NULL,
  address TEXT NOT NULL, cancelled_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_orders_user ON orders(user_id, placed_at);
CREATE TABLE IF NOT EXISTS order_events (
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE, status TEXT NOT NULL, at INTEGER NOT NULL
);
`;

// Thin wrapper giving node:sqlite the small API the rest of the code uses (prepare/exec/transaction).
class Db {
  constructor(file) { this.raw = new DatabaseSync(file); this.depth = 0; }
  exec(sql) { return this.raw.exec(sql); }
  prepare(sql) {
    const st = this.raw.prepare(sql);
    return {
      run: (...a) => st.run(...a),
      get: (...a) => st.get(...a),
      all: (...a) => st.all(...a),
    };
  }
  transaction(fn) {
    return (...args) => {
      const outer = this.depth === 0;
      if (outer) this.raw.exec('BEGIN IMMEDIATE');
      this.depth++;
      try { const r = fn(...args); if (outer) this.raw.exec('COMMIT'); return r; }
      catch (e) { if (outer) this.raw.exec('ROLLBACK'); throw e; }
      finally { this.depth--; }
    };
  }
}

export function openDb(file = process.env.DB_FILE || ':memory:') {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  const db = new Db(file);
  if (file !== ':memory:') db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(SCHEMA);
  return db;
}

export function seedIfEmpty(db, dataDir = path.resolve('data')) {
  const n = db.prepare('SELECT COUNT(*) c FROM restaurants').get().c;
  if (n > 0) return { seeded: false, restaurants: n };
  const extra = process.argv.includes('--extra') || process.env.EXTRA_DATA === 'true';
  const load = (f) => [f, ...(extra ? [`extra_${f}`] : [])].flatMap((x) => JSON.parse(fs.readFileSync(path.join(dataDir, x), 'utf8')));
  // Official dataset fields -> internal columns. ETA is dish prep + travel; is_open alone decides opening.
  const rs = load('restaurants.json').map((r) => ({ ...r, prep_base_min: 0, force_closed: r.is_open ? 0 : 1 }));
  const ds = load('dishes.json').map((d) => ({ ...d, description: '', diet: d.veg_type, jain: d.jain_friendly, spice: d.spice_level, prep_min: d.prep_minutes }));
    const ir = db.prepare(`INSERT INTO restaurants (id,name,city,area,cuisine,lat,lng,rating,prep_base_min,open_hour,close_hour,force_closed,description)
    VALUES (@id,@name,@city,@area,@cuisine,@lat,@lng,@rating,@prep_base_min,@open_hour,@close_hour,@force_closed,@description)`);
  const id = db.prepare(`INSERT INTO dishes (id,restaurant_id,name,description,price,diet,jain,spice,allergens,prep_min,rating,available)
    VALUES (@id,@restaurant_id,@name,@description,@price,@diet,@jain,@spice,@allergens,@prep_min,@rating,@available)`);
  db.transaction(() => {
    const pick = (o, keys) => Object.fromEntries(keys.map((k) => [k, o[k]]));
    const RK = ['id', 'name', 'city', 'area', 'cuisine', 'lat', 'lng', 'rating', 'prep_base_min', 'open_hour', 'close_hour', 'force_closed', 'description'];
    const DK = ['id', 'restaurant_id', 'name', 'description', 'price', 'diet', 'jain', 'spice', 'allergens', 'prep_min', 'rating', 'available'];
    for (const r of rs) ir.run(pick({ force_closed: 0, area: '', open_hour: 0, close_hour: 24, ...r }, RK));
    for (const d of ds) id.run(pick({ ...d, jain: d.jain ? 1 : 0, available: d.available ?? 1, allergens: JSON.stringify(d.allergens || []) }, DK));
  })();
  return { seeded: true, restaurants: rs.length, dishes: ds.length };
}
