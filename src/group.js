// "Safe Table": friends join a host's cart from a shared link. Food is shared, so every dish
// must clear the allergens of EVERYONE at the table. Enforced here in code, for chat and MCP.
// Tables live in memory and are lost on restart.
import crypto from 'node:crypto';
import express from 'express';
import { TwiggyError } from './core.js';
import { ALLERGENS, normalizeDiet, checkDish, allergenConflicts } from './safety.js';

export function attachGroup(app, core, db, hub) {
  const tables = new Map(); // code -> { hostId, guests: Map<guestId, guest> }
  const byHost = new Map();
  const add = core.addToCart;
  const allergensAt = (t) => [...new Set([...t.guests.values()].flatMap((g) => g.allergens))];
  const conflicts = (dishId, list) => {
    const d = db.prepare('SELECT * FROM dishes WHERE id=?').get(dishId);
    return d ? allergenConflicts({ ...d, allergens: JSON.parse(d.allergens) }, list) : [];
  };

  core.addToCart = (user, args) => {
    const t = tables.get(byHost.get(user.id));
    if (t && !(args.mode === 'set' && Number(args.quantity) === 0)) {
      const bad = conflicts(args.dish_id, allergensAt(t));
      if (bad.length) throw new TwiggyError('ALLERGEN_CONFLICT', `Someone at your table is allergic to ${bad.join(', ')}`);
    }
    return add(user, args);
  };

  const host = (t) => core.publicUser(t.hostId);
  const find = (code) => {
    const t = tables.get(code);
    if (!t) throw new TwiggyError('TABLE_NOT_FOUND', 'This table link has expired');
    return t;
  };
  const view = (t, guestId) => {
    const h = host(t), cart = core.viewCart(h), g = t.guests.get(guestId);
    const left = new Map(cart.items.map((i) => [i.dish_id, i.quantity]));
    const people = [...t.guests.values()].map((p) => {
      let amount = 0;
      for (const [id, qty] of p.claims) {
        const n = Math.min(qty, left.get(id) || 0);
        if (n) { amount += n * cart.items.find((i) => i.dish_id === id).unit_price; left.set(id, left.get(id) - n); }
      }
      return { name: p.name, food: amount };
    });
    const food = people.reduce((s, p) => s + p.food, 0);
    people.unshift({ name: 'Host', food: cart.subtotal - food });
    const fees = cart.total - cart.subtotal, each = Math.floor(fees / people.length);
    people.forEach((p, i) => { p.pays = p.food + each + (i === 0 ? fees - each * people.length : 0); });
    const menu = !g || cart.empty ? [] : core.getMenu(h, cart.restaurant.id).items
      .filter((d) => d.safe_for_you && checkDish({ diet: g.diet, allergens: allergensAt(t) }, d).ok)
      .slice(0, 20).map((d) => ({ id: d.id, name: d.name, price: d.price }));
    return { restaurant: cart.restaurant?.name || null, items: cart.items.map((i) => ({ name: i.name, quantity: i.quantity })), total: cart.total, people, menu, avoiding: allergensAt(t) };
  };

  const r = express.Router();
  const h = (fn) => (req, res) => {
    try { res.json(fn(req)); } catch (e) {
      if (!(e instanceof TwiggyError)) console.error(e);
      res.status(400).json({ error: { message: e instanceof TwiggyError ? e.message : 'Unexpected error' } });
    }
  };
  r.post('/', h((req) => { // host, bearer token required
    const u = core.authenticate((req.headers.authorization || '').replace(/^Bearer\s+/i, ''));
    if (!u) throw new TwiggyError('UNAUTHORIZED', 'Log in first');
    if (core.viewCart(u).empty) throw new TwiggyError('EMPTY_CART', 'Add one dish first so friends see that restaurant’s menu');
    let code = byHost.get(u.id);
    if (!code) { code = crypto.randomBytes(9).toString('base64url'); byHost.set(u.id, code); tables.set(code, { hostId: u.id, guests: new Map() }); }
    return { code };
  }));
  r.post('/:code/join', h((req) => {
    const t = find(req.params.code);
    if (t.guests.size >= 10) throw new TwiggyError('TABLE_FULL', 'This table is full');
    const { name, diet, allergens = [] } = req.body || {};
    if (!Array.isArray(allergens) || allergens.some((a) => !ALLERGENS.includes(a))) throw new TwiggyError('BAD_REQUEST', 'Unknown allergen');
    const id = crypto.randomUUID();
    t.guests.set(id, { name: String(name || 'Friend').replace(/[<>&]/g, '').slice(0, 24), diet: normalizeDiet(diet || 'nonveg'), allergens, claims: new Map() });
    // Remove anything already in the cart that is unsafe for the newcomer.
    const hu = host(t), removed = [];
    for (const i of core.viewCart(hu).items) if (conflicts(i.dish_id, allergens).length) { core.addToCart(hu, { dish_id: i.dish_id, quantity: 0, mode: 'set' }); removed.push(i.name); }
    hub.cart(hu.id, core.viewCart(hu));
    return { guest_id: id, removed, ...view(t, id) };
  }));
  r.get('/:code', h((req) => view(find(req.params.code), req.query.guest)));
  r.post('/:code/add', h((req) => {
    const t = find(req.params.code), g = t.guests.get(req.body?.guest_id);
    if (!g) throw new TwiggyError('UNAUTHORIZED', 'Join the table first');
    const dish = view(t, req.body.guest_id).menu.find((d) => String(d.id) === String(req.body.dish_id));
    if (!dish) throw new TwiggyError('NOT_ALLOWED', 'That dish is not safe for this table');
    const hu = host(t);
    hub.cart(hu.id, core.addToCart(hu, { dish_id: dish.id, quantity: 1 }));
    g.claims.set(dish.id, (g.claims.get(dish.id) || 0) + 1);
    return view(t, req.body.guest_id);
  }));
  app.use('/api/table', express.json({ limit: '10kb' }), r);
}
