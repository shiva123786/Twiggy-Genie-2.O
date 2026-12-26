import express from 'express';
import { TwiggyError } from './core.js';
import { mcpHandler } from './mcp.js';

const STATUS = { INVALID_CONFIRMATION: 400, BAD_CREDENTIALS: 401, EMAIL_TAKEN: 409, ORDER_NOT_FOUND: 404, DISH_NOT_FOUND: 404, RESTAURANT_NOT_FOUND: 404, CONFIRMATION_USED: 409, CONFIRMATION_STALE: 409, CONFIRMATION_EXPIRED: 410, NOT_CANCELLABLE: 409, RESTAURANT_CLOSED: 409, EXTRA_CONFIRMATION_REQUIRED: 409 };

export function createApp(core, { genie, hub } = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '100kb' }));
  app.use((req, res, next) => {
    res.set({ 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Authorization, Content-Type, Mcp-Session-Id, Mcp-Protocol-Version, Accept', 'Access-Control-Allow-Methods': 'GET,POST,PUT,DELETE,OPTIONS', 'Access-Control-Expose-Headers': 'Mcp-Session-Id', 'X-Content-Type-Options': 'nosniff' });
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    next();
  });

  // tiny fixed-window limiter for unauthenticated endpoints
  const hits = new Map();
  const limit = (max) => (req, res, next) => {
    const k = `${req.path}|${req.ip}`, w = Math.floor(Date.now() / 60000), e = hits.get(k);
    const c = e && e.w === w ? e.c + 1 : 1; hits.set(k, { w, c });
    if (hits.size > 5000) hits.clear();
    if (c > max) return res.status(429).json({ error: { code: 'RATE_LIMITED', message: 'Too many requests, slow down' } });
    next();
  };

  const auth = (req, res, next) => {
    const m = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization || '');
    const u = m && core.authenticate(m[1]);
    if (!u) return res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Missing or invalid bearer token' } });
    req.user = u; req.token = m[1]; next();
  };
  const h = (fn) => (req, res) => {
    try { res.json(fn(req)); } catch (e) {
      if (e instanceof TwiggyError) return res.status(STATUS[e.code] || 400).json({ error: { code: e.code, message: e.message, ...e.details } });
      console.error(e); res.status(500).json({ error: { code: 'INTERNAL', message: 'Unexpected server error' } });
    }
  };
  const num = (v) => (v === undefined || v === '' ? undefined : Number(v));

  app.get('/api/health', (_req, res) => res.json({ ok: true, service: 'twiggy', time: new Date().toISOString() }));

  // ---- M1 auth & profile ----
  app.post('/api/auth/signup', limit(20), h((r) => core.signup(r.body || {})));
  app.post('/api/auth/login', limit(30), h((r) => core.login(r.body || {})));
  app.get('/api/me', auth, h((r) => ({ user: core.publicUser(r.user.id), usuals: core.usuals(r.user) })));
  app.put('/api/me', auth, h((r) => ({ user: core.updateProfile(r.user, r.body || {}) })));

  // ---- contract for the automated tests ----
  // Creates a throwaway user with the given profile and returns a bearer token usable on /mcp and /api.
  app.post('/api/eval/token', limit(300), h((r) => {
    if (process.env.EVAL_TOKEN_ENABLED === 'false') throw new TwiggyError('DISABLED', 'Eval tokens are disabled on this deployment');
    const { token } = core.createEvalUser(r.body || {});
    return { token };
  }));

  // ---- M2 commerce API ----
  app.get('/api/restaurants', auth, h((r) => {
    const q = r.query;
    return core.searchRestaurants(r.user, {
      query: q.q, cuisine: q.cuisine, city: q.city, veg_only: q.veg === 'true' || q.veg === '1', max_price: num(q.max_price), max_total: num(q.max_total), min_rating: num(q.min_rating),
      max_eta_minutes: num(q.max_eta), min_spice: num(q.min_spice), max_spice: num(q.max_spice), sort: q.sort, limit: num(q.limit),
      exclude_allergens: q.exclude_allergens ? String(q.exclude_allergens).split(',') : undefined, include_closed: q.include_closed === 'true',
    });
  }));
  app.get('/api/restaurants/:id/menu', auth, h((r) => core.getMenu(r.user, r.params.id)));
  app.get('/api/cart', auth, h((r) => core.viewCart(r.user)));
  app.post('/api/cart/items', auth, h((r) => { const v = core.addToCart(r.user, r.body || {}); hub?.cart(r.user.id, v); return v; }));
  app.delete('/api/cart', auth, h((r) => { const v = core.clearCart(r.user); hub?.cart(r.user.id, v); return v; }));
  app.post('/api/orders/preview', auth, h((r) => core.previewOrder(r.user, r.body || {})));
  app.post('/api/orders', auth, h((r) => { const o = core.placeOrder(r.user, r.body || {}); hub?.cart(r.user.id, core.viewCart(r.user)); hub?.order(r.user.id, o); return o; }));
  app.get('/api/orders', auth, h((r) => ({ orders: core.listOrders(r.user) })));
  app.get('/api/orders/:id', auth, h((r) => core.trackOrder(r.user, { order_id: r.params.id })));
  app.post('/api/orders/:id/cancel', auth, h((r) => { const o = core.cancelOrder(r.user, { order_id: r.params.id }); hub?.order(r.user.id, o); return o; }));

  // ---- G3: live push channel (cart + order status) over SSE ----
  app.get('/api/events', auth, (req, res) => {
    res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.flushHeaders();
    res.write(`event: ready\ndata: {}\n\n`);
    const off = hub?.subscribe(req.user.id, (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
    const ping = setInterval(() => res.write(': ping\n\n'), 20000);
    req.on('close', () => { clearInterval(ping); off?.(); });
  });

  // ---- M3: MCP endpoint ----
  app.all('/mcp', mcpHandler(core, { onEvent: (user, e) => hub?.toolCall?.(user.id, e) }));

  // ---- M4: Genie chat (streams events as SSE over the POST response) ----
  if (genie) {
    app.post('/api/genie/chat', auth, async (req, res) => {
      const { message, session_id } = req.body || {};
      if (typeof message !== 'string' || !message.trim() || message.length > 2000) return res.status(400).json({ error: { code: 'BAD_REQUEST', message: 'message (1-2000 chars) is required' } });
      res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
      res.flushHeaders();
      const send = (event, data) => !res.writableEnded && res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      try {
        await genie.chat({ user: req.user, token: req.token, sessionId: String(session_id || req.user.id), message: message.trim(), emit: send });
      } catch (e) {
        console.error('[genie]', e);
        send('error', { message: 'Genie hit an error. Please try again.' });
      }
      send('done', {});
      res.end();
    });
    app.post('/api/genie/reset', auth, h((r) => { genie.reset(String(r.body?.session_id || r.user.id)); return { ok: true }; }));
  }

  app.use(express.static('public'));
  app.use((req, res) => res.status(404).json({ error: { code: 'NOT_FOUND', message: `No route ${req.method} ${req.path}` } }));
  return app;
}

// Fan-out hub for per-user live events.
export function createHub() {
  const subs = new Map();
  const emit = (uid, event, data) => subs.get(uid)?.forEach((fn) => fn(event, data));
  return {
    subscribe(uid, fn) { if (!subs.has(uid)) subs.set(uid, new Set()); subs.get(uid).add(fn); return () => subs.get(uid)?.delete(fn); },
    cart: (uid, cart) => emit(uid, 'cart', cart),
    order: (uid, order) => emit(uid, 'order', order),
    // Mirror MCP tool calls into the live channel so the cart panel and order tracker update
    // even when the order was made from an outside client (Claude Desktop, Cursor...).
    toolCall: (uid, e) => {
      const r = e.result || {};
      if (r.error) return;
      if (e.tool === 'add_to_cart' || e.tool === 'view_cart') emit(uid, 'cart', r);
      if (e.tool === 'place_order') { emit(uid, 'order', r); emit(uid, 'cart', { empty: true, items: [], restaurant: null, subtotal: 0, delivery_fee: 0, tax: 0, total: 0, eta_minutes: 0, warnings: [] }); }
      if (e.tool === 'cancel_order') emit(uid, 'order', r);
    },
  };
}
