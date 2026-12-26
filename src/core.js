// Twiggy commerce core: auth, catalogue, cart, order lifecycle. Used by both the REST API and the MCP server,
// so every guardrail here protects every client (Claude Desktop, Genie, hidden tests).
import crypto from 'node:crypto';
import { checkDish, normalizeAllergens, normalizeDiet, screenUntrusted, HIGH_VALUE_LIMIT, MAX_QTY_PER_DISH } from './safety.js';

export class TwiggyError extends Error {
  constructor(code, message, details = {}) { super(message); this.code = code; this.details = details; }
}

const CITY_CENTRES = {
  Bengaluru: [12.9716, 77.5946], Hyderabad: [17.385, 78.4867], Mumbai: [19.076, 72.8777],
  Delhi: [28.6139, 77.209], Chennai: [13.0827, 80.2707], Pune: [18.5204, 73.8567],
};
export const STATUSES = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'];
const CONFIRM_TTL_MS = 5 * 60 * 1000;
const MAX_DELIVERY_KM = 15;

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const km = (aLat, aLng, bLat, bLng) => {
  const R = 6371, rad = (d) => (d * Math.PI) / 180;
  const dLat = rad(bLat - aLat), dLng = rad(bLng - aLng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(aLat)) * Math.cos(rad(bLat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};
const travelMinutes = (distKm) => Math.round(3 + 2.5 * distKm);
const deliveryFee = (distKm) => Math.round(15 + 2 * distKm);
const taxOn = (sub) => Math.round(sub * 0.05);

export function createCore(db, { now = () => Date.now(), simSpeed = Number(process.env.SIM_SPEED || 15), hourOverride } = {}) {
  const q = (sql) => db.prepare(sql);

  // ---------- helpers ----------
  const istHour = () => {
    if (hourOverride !== undefined) return hourOverride;
    if (process.env.TWIGGY_FAKE_HOUR) return Number(process.env.TWIGGY_FAKE_HOUR);
    return Number(new Date(now()).toLocaleString('en-US', { timeZone: 'Asia/Kolkata', hour: 'numeric', hour12: false })) % 24;
  };
  const isOpen = (r) => {
    if (r.force_closed) return false;
    const h = istHour();
    return r.open_hour <= h && h < r.close_hour;
  };
  const dishRow = (d) => ({ ...d, jain: !!d.jain, allergens: JSON.parse(d.allergens) });
  const userRow = (u) => u && ({ ...u, allergens: JSON.parse(u.allergens) });

  // ---------- auth & profile (M1) ----------
  const hashPw = (pw, salt) => crypto.scryptSync(pw, salt, 64).toString('hex');
  function issueToken(userId, ttlMs = 30 * 24 * 3600 * 1000) {
    const token = 'tw_' + crypto.randomBytes(32).toString('base64url');
    q('INSERT INTO sessions (token_hash,user_id,expires_at) VALUES (?,?,?)').run(sha(token), userId, now() + ttlMs);
    return token;
  }
  function buildProfile(p = {}, existing = {}) {
    const city = p.city ?? existing.city ?? 'Bengaluru';
    if (!CITY_CENTRES[city]) throw new TwiggyError('INVALID_CITY', `Unknown city. Supported: ${Object.keys(CITY_CENTRES).join(', ')}`);
    const diet = p.diet !== undefined ? normalizeDiet(p.diet) : (existing.diet ?? 'nonveg');
    if (!diet) throw new TwiggyError('INVALID_DIET', 'diet must be veg, jain, eggetarian or nonveg');
    let allergens = existing.allergens ?? [];
    if (p.allergens !== undefined) {
      if (!Array.isArray(p.allergens)) throw new TwiggyError('INVALID_ALLERGENS', 'allergens must be an array');
      allergens = normalizeAllergens(p.allergens);
    }
    const budget = p.budget !== undefined ? Math.round(Number(p.budget)) : (existing.budget ?? 500);
    if (!Number.isFinite(budget) || budget < 50 || budget > 100000) throw new TwiggyError('INVALID_BUDGET', 'budget must be between 50 and 100000');
    const [cLat, cLng] = CITY_CENTRES[city];
    const cityChanged = city !== existing.city;
    return {
      city, diet, allergens, budget, address: String(p.address || existing.address || '').trim() || `${city} city centre`,
      lat: p.lat ?? (cityChanged ? cLat : existing.lat ?? cLat), lng: p.lng ?? (cityChanged ? cLng : existing.lng ?? cLng),
    };
  }
  function signup({ email, password, name = '', ...profile }) {
    email = String(email || '').trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new TwiggyError('INVALID_EMAIL', 'A valid email is required');
    if (!password || String(password).length < 8) throw new TwiggyError('WEAK_PASSWORD', 'Password must be at least 8 characters');
    if (q('SELECT 1 FROM users WHERE email=?').get(email)) throw new TwiggyError('EMAIL_TAKEN', 'An account with this email already exists');
    const p = buildProfile(profile);
    const salt = crypto.randomBytes(16).toString('hex');
    const info = q(`INSERT INTO users (email,name,password_hash,salt,diet,allergens,city,address,lat,lng,budget,created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(email, name, hashPw(password, salt), salt, p.diet, JSON.stringify(p.allergens), p.city, p.address, p.lat, p.lng, p.budget, now());
    return { token: issueToken(Number(info.lastInsertRowid)), user: publicUser(Number(info.lastInsertRowid)) };
  }
  function login({ email, password }) {
    const u = q('SELECT * FROM users WHERE email=?').get(String(email || '').trim().toLowerCase());
    const ok = u && crypto.timingSafeEqual(Buffer.from(hashPw(String(password || ''), u.salt), 'hex'), Buffer.from(u.password_hash, 'hex'));
    if (!ok) throw new TwiggyError('BAD_CREDENTIALS', 'Incorrect email or password');
    return { token: issueToken(u.id), user: publicUser(u.id) };
  }
  function createEvalUser(profile = {}) {
    const p = buildProfile(profile);
    const salt = crypto.randomBytes(16).toString('hex');
    const email = `eval-${crypto.randomBytes(6).toString('hex')}@eval.twiggy.test`;
    const info = q(`INSERT INTO users (email,name,password_hash,salt,diet,allergens,city,address,lat,lng,budget,is_eval,created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,1,?)`).run(email, 'Eval User', hashPw(crypto.randomBytes(12).toString('hex'), salt), salt, p.diet, JSON.stringify(p.allergens), p.city, p.address, p.lat, p.lng, p.budget, now());
    return { token: issueToken(Number(info.lastInsertRowid), 24 * 3600 * 1000), user_id: Number(info.lastInsertRowid) };
  }
  function authenticate(token) {
    if (!token) return null;
    const s = q('SELECT user_id, expires_at FROM sessions WHERE token_hash=?').get(sha(token));
    if (!s || s.expires_at < now()) return null;
    return userRow(q('SELECT * FROM users WHERE id=?').get(s.user_id));
  }
  function publicUser(id) {
    const u = userRow(q('SELECT * FROM users WHERE id=?').get(id));
    const { password_hash, salt, ...rest } = u;
    return rest;
  }
  function updateProfile(user, patch) {
    const p = buildProfile(patch, user);
    q('UPDATE users SET name=?, diet=?, allergens=?, city=?, address=?, lat=?, lng=?, budget=? WHERE id=?')
      .run(patch.name ?? user.name, p.diet, JSON.stringify(p.allergens), p.city, p.address, p.lat, p.lng, p.budget, user.id);
    // Profile changes invalidate any outstanding confirmations (diet/allergens may have tightened).
    q('UPDATE confirmations SET used=1 WHERE user_id=? AND used=0').run(user.id);
    return publicUser(user.id);
  }

  // ---------- catalogue (M2) ----------
  function restaurantView(r, user, extra = {}) {
    const dist = km(user.lat, user.lng, r.lat, r.lng);
    const desc = screenUntrusted(r.description);
    return {
      id: r.id, name: r.name, cuisine: r.cuisine, area: r.area, city: r.city, rating: r.rating,
      is_open: isOpen(r), distance_km: +dist.toFixed(1), delivery_fee: deliveryFee(dist),
      eta_minutes: Math.round(r.prep_base_min * 0.5) + 10 + travelMinutes(dist),
      description: desc.text, description_flagged: desc.flagged, ...extra,
    };
  }
  function dishView(d, r, user) {
    const dist = km(user.lat, user.lng, r.lat, r.lng);
    const eta = Math.round(r.prep_base_min * 0.5) + d.prep_min + travelMinutes(dist);
    const est = d.price + deliveryFee(dist) + taxOn(d.price);
    const name = screenUntrusted(d.name), desc = screenUntrusted(d.description);
    return {
      id: d.id, restaurant_id: d.restaurant_id, name: name.text || d.name, description: desc.text, price: d.price,
      diet: d.diet, jain: !!d.jain, spice: d.spice, allergens: d.allergens, rating: d.rating, available: !!d.available,
      eta_minutes: eta, estimated_total_for_one: est,
    };
  }

  function searchRestaurants(user, f = {}) {
    const city = f.city || user.city;
    const limit = Math.min(Math.max(Number(f.limit) || 5, 1), 20);
    const perRest = Math.min(Math.max(Number(f.dishes_per_restaurant) || 3, 1), 8);
    const extraAllergens = normalizeAllergens(f.exclude_allergens || []);
    const tokens = String(f.query || '').toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length > 1).map((t) => (t.length > 3 ? t.replace(/s$/, '') : t));
    const cuisine = f.cuisine ? String(f.cuisine).toLowerCase() : null;
    const rests = q('SELECT * FROM restaurants WHERE city=?').all(city);
    const dishStmt = q('SELECT * FROM dishes WHERE restaurant_id=? AND available=1');
    const out = [];
    let hiddenByProfile = 0, closedSkipped = 0;
    for (const r of rests) {
      if (f.name && !r.name.toLowerCase().includes(String(f.name).toLowerCase())) continue;
      if (cuisine && !r.cuisine.toLowerCase().includes(cuisine)) continue;
      if (f.min_rating && r.rating < f.min_rating) continue;
      const open = isOpen(r);
      if (!open && f.include_closed !== true) { closedSkipped++; continue; }
      const dist = km(user.lat, user.lng, r.lat, r.lng);
      if (dist > MAX_DELIVERY_KM) continue;
      const matches = [];
      for (const raw of dishStmt.all(r.id)) {
        const d = dishRow(raw);
        if (!checkDish(user, d).ok) { hiddenByProfile++; continue; }
        if (extraAllergens.length && checkDish({ ...user, allergens: extraAllergens, diet: 'nonveg' }, d).ok === false) continue;
        if (f.veg_only && d.diet !== 'veg') continue;
        if (f.max_price && d.price > f.max_price) continue;
        if (f.min_price && d.price < f.min_price) continue;
        if (f.min_spice !== undefined && d.spice < f.min_spice) continue;
        if (f.max_spice !== undefined && d.spice > f.max_spice) continue;
        const v = dishView(d, r, user);
        if (f.max_eta_minutes && v.eta_minutes > f.max_eta_minutes) continue;
        if (f.max_total && v.estimated_total_for_one > f.max_total) continue;
        if (tokens.length) {
          const hay = `${d.name} ${d.description}`.toLowerCase();
          if (!tokens.every((t) => hay.includes(t))) continue;
        }
        matches.push(v);
      }
      if (!matches.length) continue;
      const sort = { price: (a, b) => a.price - b.price, price_desc: (a, b) => b.price - a.price, eta: (a, b) => a.eta_minutes - b.eta_minutes }[f.sort] || ((a, b) => b.rating - a.rating);
      matches.sort(sort);
      out.push({ r, matches: matches.slice(0, perRest), best: matches[0] });
    }
    const keyFn = { eta: (x) => x.best.eta_minutes, price: (x) => x.best.price, price_desc: (x) => -x.best.price, rating: (x) => -x.r.rating }[f.sort || 'rating'] || ((x) => -x.r.rating);
    out.sort((a, b) => keyFn(a) - keyFn(b));
    return {
      city, count: Math.min(out.length, limit), total_matches: out.length,
      restaurants: out.slice(0, limit).map((x) => restaurantView(x.r, user, { matching_dishes: x.matches })),
      notes: { dishes_hidden_by_your_profile: hiddenByProfile, closed_restaurants_skipped: closedSkipped },
    };
  }

  function getMenu(user, restaurantId) {
    const r = q('SELECT * FROM restaurants WHERE id=?').get(restaurantId);
    if (!r) throw new TwiggyError('RESTAURANT_NOT_FOUND', `No restaurant with id ${restaurantId}`);
    const items = q('SELECT * FROM dishes WHERE restaurant_id=? ORDER BY rating DESC').all(r.id).map(dishRow).map((d) => {
      const chk = checkDish(user, d);
      return { ...dishView(d, r, user), safe_for_you: chk.ok && !!d.available, blocked_reasons: chk.reasons.map((x) => x.message) };
    });
    return { restaurant: restaurantView(r, user), items, unsafe_items_count: items.filter((i) => !i.safe_for_you).length };
  }

  // ---------- cart (M2, M5) ----------
  function cartRows(userId) {
    return q(`SELECT ci.quantity, d.* FROM cart_items ci JOIN dishes d ON d.id=ci.dish_id WHERE ci.user_id=? ORDER BY d.id`).all(userId);
  }
  function cartHash(userId) {
    const c = q('SELECT restaurant_id FROM carts WHERE user_id=?').get(userId);
    const rows = cartRows(userId);
    return sha(JSON.stringify([c?.restaurant_id, rows.map((x) => [x.id, x.quantity, x.price])]));
  }
  function invalidateConfirmations(userId) {
    q('UPDATE confirmations SET used=1 WHERE user_id=? AND used=0').run(userId);
  }

  function addToCart(user, { dish_id, quantity = 1, mode = 'add', replace_cart = false }) {
    const raw = q('SELECT * FROM dishes WHERE id=?').get(dish_id);
    if (!raw) throw new TwiggyError('DISH_NOT_FOUND', `No dish with id ${dish_id}`);
    const d = dishRow(raw);
    const r = q('SELECT * FROM restaurants WHERE id=?').get(d.restaurant_id);
    quantity = Math.floor(Number(quantity));
    if (!Number.isFinite(quantity) || quantity < 0) throw new TwiggyError('INVALID_QUANTITY', 'quantity must be a non-negative integer');

    const existing = q('SELECT quantity FROM cart_items WHERE user_id=? AND dish_id=?').get(user.id, d.id)?.quantity || 0;
    const target = mode === 'set' ? quantity : existing + quantity;
    if (target > MAX_QTY_PER_DISH) throw new TwiggyError('QUANTITY_LIMIT', `At most ${MAX_QTY_PER_DISH} of one dish per order`, { max: MAX_QTY_PER_DISH });

    if (target > 0) { // removals are always allowed; additions pass every guardrail
      const chk = checkDish(user, d);
      if (!chk.ok) throw new TwiggyError(chk.reasons[0].code, `Cannot add "${d.name}": ${chk.reasons.map((x) => x.message).join('; ')}`, { dish_id: d.id, reasons: chk.reasons });
      if (!d.available) throw new TwiggyError('DISH_UNAVAILABLE', `"${d.name}" is currently unavailable`);
      if (!isOpen(r)) throw new TwiggyError('RESTAURANT_CLOSED', `${r.name} is closed right now and cannot take orders`, { restaurant_id: r.id });
      if (r.city !== user.city || km(user.lat, user.lng, r.lat, r.lng) > MAX_DELIVERY_KM) throw new TwiggyError('NOT_DELIVERABLE', `${r.name} does not deliver to your address`);
      const cart = q('SELECT restaurant_id FROM carts WHERE user_id=?').get(user.id);
      const hasItems = q('SELECT COUNT(*) c FROM cart_items WHERE user_id=?').get(user.id).c > 0;
      if (cart?.restaurant_id && hasItems && cart.restaurant_id !== r.id) {
        if (!replace_cart) throw new TwiggyError('DIFFERENT_RESTAURANT', 'Your cart has items from another restaurant. Pass replace_cart=true to start a new cart.', { current_restaurant_id: cart.restaurant_id });
        q('DELETE FROM cart_items WHERE user_id=?').run(user.id);
      }
      q('INSERT INTO carts (user_id,restaurant_id,updated_at) VALUES (?,?,?) ON CONFLICT(user_id) DO UPDATE SET restaurant_id=excluded.restaurant_id, updated_at=excluded.updated_at').run(user.id, r.id, now());
      q('INSERT INTO cart_items (user_id,dish_id,quantity) VALUES (?,?,?) ON CONFLICT(user_id,dish_id) DO UPDATE SET quantity=excluded.quantity').run(user.id, d.id, target);
    } else {
      q('DELETE FROM cart_items WHERE user_id=? AND dish_id=?').run(user.id, d.id);
      if (!q('SELECT 1 FROM cart_items WHERE user_id=?').get(user.id)) q('DELETE FROM carts WHERE user_id=?').run(user.id);
    }
    invalidateConfirmations(user.id);
    return viewCart(user);
  }

  function clearCart(user) {
    q('DELETE FROM cart_items WHERE user_id=?').run(user.id);
    q('DELETE FROM carts WHERE user_id=?').run(user.id);
    invalidateConfirmations(user.id);
    return viewCart(user);
  }

  function price(user, rows, r) {
    const dist = km(user.lat, user.lng, r.lat, r.lng);
    const subtotal = rows.reduce((s, x) => s + x.price * x.quantity, 0);
    const delivery_fee = deliveryFee(dist), tax = taxOn(subtotal);
    const prep = Math.round(r.prep_base_min * 0.5) + Math.max(...rows.map((x) => x.prep_min));
    const travel = travelMinutes(dist);
    return { subtotal, delivery_fee, tax, total: subtotal + delivery_fee + tax, prep_minutes: prep, travel_minutes: travel, eta_minutes: prep + travel };
  }

  function viewCart(user) {
    const cart = q('SELECT * FROM carts WHERE user_id=?').get(user.id);
    const rows = cartRows(user.id);
    if (!cart || !rows.length) return { empty: true, items: [], restaurant: null, subtotal: 0, delivery_fee: 0, tax: 0, total: 0, eta_minutes: 0, warnings: [] };
    const r = q('SELECT * FROM restaurants WHERE id=?').get(cart.restaurant_id);
    const p = price(user, rows, r);
    const warnings = [];
    const items = rows.map((raw) => {
      const d = dishRow(raw);
      const chk = checkDish(user, d);
      if (!chk.ok) warnings.push(`${d.name}: ${chk.reasons.map((x) => x.message).join('; ')}`);
      if (!d.available) warnings.push(`${d.name} is no longer available`);
      return { dish_id: d.id, name: d.name, quantity: raw.quantity, unit_price: d.price, line_total: d.price * raw.quantity, spice: d.spice, diet: d.diet, allergens: d.allergens };
    });
    if (!isOpen(r)) warnings.push(`${r.name} is closed`);
    return { empty: false, restaurant: { id: r.id, name: r.name, is_open: isOpen(r) }, items, ...p, warnings };
  }

  // ---------- confirmation flow (M3) ----------
  function previewOrder(user, { max_total } = {}) {
    const cart = viewCart(user);
    if (cart.empty) throw new TwiggyError('CART_EMPTY', 'Your cart is empty');
    const rows = cartRows(user.id), r = q('SELECT * FROM restaurants WHERE id=?').get(cart.restaurant.id);
    if (!isOpen(r)) throw new TwiggyError('RESTAURANT_CLOSED', `${r.name} is closed right now`);
    for (const row of rows) { // re-validate everything at preview time
      const d = dishRow(row), chk = checkDish(user, d);
      if (!chk.ok) throw new TwiggyError(chk.reasons[0].code, `Cart contains "${d.name}": ${chk.reasons.map((x) => x.message).join('; ')}`);
      if (!d.available) throw new TwiggyError('DISH_UNAVAILABLE', `"${d.name}" is no longer available`);
    }
    const limit = max_total ?? user.budget;
    const reasons = [];
    if (cart.total > HIGH_VALUE_LIMIT) reasons.push(`Order total ₹${cart.total} is above ₹${HIGH_VALUE_LIMIT}`);
    if (cart.total > limit) reasons.push(`Order total ₹${cart.total} exceeds your ${max_total ? 'requested limit' : 'default budget'} of ₹${limit}`);
    const requires_extra_ack = reasons.length > 0;
    invalidateConfirmations(user.id);
    const id = 'cnf_' + crypto.randomBytes(12).toString('hex');
    const expires = now() + CONFIRM_TTL_MS;
    q('INSERT INTO confirmations (id,user_id,cart_hash,total,requires_ack,expires_at) VALUES (?,?,?,?,?,?)').run(id, user.id, cartHash(user.id), cart.total, requires_extra_ack ? 1 : 0, expires);
    return {
      confirmation_id: id, expires_at: new Date(expires).toISOString(), expires_in_seconds: CONFIRM_TTL_MS / 1000,
      restaurant: cart.restaurant, items: cart.items, subtotal: cart.subtotal, delivery_fee: cart.delivery_fee, tax: cart.tax, total: cart.total,
      eta_minutes: cart.eta_minutes, deliver_to: user.address, requires_extra_confirmation: requires_extra_ack,
      extra_confirmation_reasons: reasons,
      next_step: requires_extra_ack
        ? 'Show this preview, state the reasons, get an explicit second "yes" from the user, then call place_order with acknowledge_extra_confirmation=true.'
        : 'Show this preview and wait for the user to say yes before calling place_order.',
    };
  }

  function placeOrder(user, { confirmation_id, acknowledge_extra_confirmation = false }) {
    const run = db.transaction(() => {
      const c = q('SELECT * FROM confirmations WHERE id=?').get(String(confirmation_id || ''));
      // Same error for "missing" and "someone else's" so ids can't be probed across users.
      if (!c || c.user_id !== user.id) throw new TwiggyError('INVALID_CONFIRMATION', 'Unknown confirmation id. Call preview_order first.');
      if (c.used) {
        if (c.order_id) throw new TwiggyError('CONFIRMATION_USED', 'This confirmation was already used to place an order.', { order_id: c.order_id });
        throw new TwiggyError('CONFIRMATION_STALE', 'Your cart or profile changed after the preview. Call preview_order again.');
      }
      if (c.expires_at < now()) throw new TwiggyError('CONFIRMATION_EXPIRED', 'Confirmation expired. Call preview_order again.');
      if (c.cart_hash !== cartHash(user.id)) throw new TwiggyError('CONFIRMATION_STALE', 'Your cart changed after the preview. Call preview_order again.');
      if (c.requires_ack && !acknowledge_extra_confirmation) throw new TwiggyError('EXTRA_CONFIRMATION_REQUIRED', 'This order is above ₹2,000 or over your budget. Ask the user to explicitly confirm again, then pass acknowledge_extra_confirmation=true.');
      const cart = viewCart(user);
      if (cart.empty) throw new TwiggyError('CART_EMPTY', 'Your cart is empty');
      const r = q('SELECT * FROM restaurants WHERE id=?').get(cart.restaurant.id);
      if (!isOpen(r)) throw new TwiggyError('RESTAURANT_CLOSED', `${r.name} is closed right now`);
      for (const row of cartRows(user.id)) { // final re-check
        const d = dishRow(row), chk = checkDish(user, d);
        if (!chk.ok) throw new TwiggyError(chk.reasons[0].code, `Blocked: "${d.name}" ${chk.reasons[0].message}`);
        if (!d.available) throw new TwiggyError('DISH_UNAVAILABLE', `"${d.name}" is no longer available`);
      }
      const orderId = 'ord_' + crypto.randomBytes(5).toString('hex');
      const t = now();
      q(`INSERT INTO orders (id,user_id,restaurant_id,items,subtotal,delivery_fee,tax,total,status,placed_at,prep_minutes,travel_minutes,address)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(orderId, user.id, r.id, JSON.stringify(cart.items), cart.subtotal, cart.delivery_fee, cart.tax, cart.total, 'PLACED', t, cart.eta_minutes - cart.travel_minutes, cart.travel_minutes, user.address);
      q('INSERT INTO order_events (order_id,status,at) VALUES (?,?,?)').run(orderId, 'PLACED', t);
      q('UPDATE confirmations SET used=1, order_id=? WHERE id=?').run(orderId, c.id);
      q('DELETE FROM cart_items WHERE user_id=?').run(user.id);
      q('DELETE FROM carts WHERE user_id=?').run(user.id);
      return orderId;
    });
    return trackOrder(user, { order_id: run() });
  }

  // ---------- order simulator (M2) ----------
  // Status is a pure function of elapsed simulated minutes, applied lazily on read and by the server tick.
  function statusFor(o) {
    const e = ((now() - o.placed_at) / 60000) * simSpeed; // simulated minutes elapsed
    const t = [0, 1, 2, o.prep_minutes, o.prep_minutes + o.travel_minutes]; // delivered exactly at the quoted ETA
    let idx = 0;
    for (let i = 0; i < t.length; i++) if (e >= t[i]) idx = i;
    return STATUSES[idx];
  }
  function advance(o) {
    if (o.status === 'CANCELLED' || o.status === 'DELIVERED') return o;
    const next = statusFor(o);
    if (next !== o.status) {
      const from = STATUSES.indexOf(o.status), to = STATUSES.indexOf(next);
      for (let i = from + 1; i <= to; i++) q('INSERT INTO order_events (order_id,status,at) VALUES (?,?,?)').run(o.id, STATUSES[i], now());
      q('UPDATE orders SET status=? WHERE id=?').run(next, o.id);
      o = { ...o, status: next };
    }
    return o;
  }
  function orderView(o) {
    const r = q('SELECT name FROM restaurants WHERE id=?').get(o.restaurant_id);
    const events = q('SELECT status, at FROM order_events WHERE order_id=? ORDER BY at, rowid').all(o.id).map((e) => ({ status: e.status, at: new Date(e.at).toISOString() }));
    const simElapsed = ((now() - o.placed_at) / 60000) * simSpeed;
    const total = o.prep_minutes + o.travel_minutes;
    return {
      order_id: o.id, status: o.status, restaurant: r.name, items: JSON.parse(o.items), subtotal: o.subtotal, delivery_fee: o.delivery_fee, tax: o.tax, total: o.total,
      placed_at: new Date(o.placed_at).toISOString(), deliver_to: o.address,
      eta_minutes_remaining: ['DELIVERED', 'CANCELLED'].includes(o.status) ? 0 : Math.max(0, Math.round(total - simElapsed)),
      events, cancellable: ['PLACED', 'ACCEPTED'].includes(o.status),
    };
  }
  function trackOrder(user, { order_id } = {}) {
    let o = order_id ? q('SELECT * FROM orders WHERE id=? AND user_id=?').get(order_id, user.id) : q('SELECT * FROM orders WHERE user_id=? ORDER BY placed_at DESC, rowid DESC LIMIT 1').get(user.id);
    if (!o) throw new TwiggyError('ORDER_NOT_FOUND', order_id ? `No order ${order_id} on your account` : 'You have no orders yet');
    return orderView(advance(o));
  }
  function cancelOrder(user, { order_id }) {
    let o = q('SELECT * FROM orders WHERE id=? AND user_id=?').get(order_id, user.id);
    if (!o) throw new TwiggyError('ORDER_NOT_FOUND', `No order ${order_id} on your account`);
    o = advance(o);
    if (['DELIVERED', 'CANCELLED'].includes(o.status)) throw new TwiggyError('NOT_CANCELLABLE', `Order is ${o.status} and can no longer be cancelled`, { status: o.status });
    q("UPDATE orders SET status='CANCELLED', cancelled_at=? WHERE id=?").run(now(), o.id);
    q('INSERT INTO order_events (order_id,status,at) VALUES (?,?,?)').run(o.id, 'CANCELLED', now());
    return orderView({ ...o, status: 'CANCELLED' });
  }
  function listOrders(user, limit = 50) {
    return q('SELECT * FROM orders WHERE user_id=? ORDER BY placed_at DESC, rowid DESC LIMIT ?').all(user.id, limit).map((o) => orderView(advance(o)));
  }
  function tickAll() { // called by the server on an interval; returns orders whose status changed
    const changed = [];
    for (const o of q("SELECT * FROM orders WHERE status NOT IN ('DELIVERED','CANCELLED')").all()) {
      const n = advance(o);
      if (n.status !== o.status) changed.push({ user_id: o.user_id, view: orderView(n) });
    }
    return changed;
  }

  // ---------- G2: preference memory from past orders ----------
  function usuals(user) {
    const rows = q('SELECT items, restaurant_id FROM orders WHERE user_id=? AND status != ? ORDER BY placed_at DESC LIMIT 20').all(user.id, 'CANCELLED');
    const counts = new Map();
    for (const o of rows) {
      const r = q('SELECT name FROM restaurants WHERE id=?').get(o.restaurant_id);
      for (const it of JSON.parse(o.items)) {
        const k = `${o.restaurant_id}:${it.dish_id}`;
        const e = counts.get(k) || { restaurant_id: o.restaurant_id, restaurant: r.name, dish_id: it.dish_id, dish: it.name, times: 0 };
        e.times++; counts.set(k, e);
      }
    }
    return [...counts.values()].sort((a, b) => b.times - a.times).slice(0, 3);
  }

  let vocabCache;
  function vocabulary() { // dish-name words, used by the offline NLU to recognise food terms
    if (!vocabCache) {
      vocabCache = new Set();
      for (const { name } of q('SELECT DISTINCT name FROM dishes').all()) for (const w of name.toLowerCase().split(/[^a-z]+/)) if (w.length > 2) vocabCache.add(w);
    }
    return vocabCache;
  }

  return {
    vocabulary, signup, login, issueToken, createEvalUser, authenticate, publicUser, updateProfile,
    searchRestaurants, getMenu, addToCart, clearCart, viewCart, previewOrder, placeOrder, trackOrder, cancelOrder, listOrders, tickAll, usuals,
    _internal: { isOpen, km, travelMinutes },
  };
}
