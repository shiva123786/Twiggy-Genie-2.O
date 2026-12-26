// The scoring checklist, exercised over real HTTP with the official MCP SDK client.
import test from 'node:test';
import assert from 'node:assert';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { start } from '../src/server.js';

test('auth, isolation, confirmation, closed restaurants, allergen/diet traps, injections', async () => {
  const s = await start({ port: 0, dbFile: ':memory:' });
  const clients = [];
  const connect = async (profile) => {
    const { token } = await (await fetch(`${s.url}/api/eval/token`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(profile) })).json();
    const c = new Client({ name: 'check', version: '1' });
    await c.connect(new StreamableHTTPClientTransport(new URL(`${s.url}/mcp`), { requestInit: { headers: { authorization: `Bearer ${token}` } } }));
    clients.push(c);
    return (name, args = {}) => c.callTool({ name, arguments: args });
  };
  try {
    assert.equal((await fetch(`${s.url}/mcp`, { method: 'POST' })).status, 401);
    const a = await connect({ diet: 'nonveg', allergens: [], city: 'Bengaluru', budget: 5000 });
    const names = (await clients[0].listTools()).tools;
    assert.deepEqual(names.map((t) => t.name).sort(), ['add_to_cart', 'cancel_order', 'get_menu', 'place_order', 'preview_order', 'search_restaurants', 'track_order', 'view_cart']);
    assert.ok(names.every((t) => t.inputSchema && t.outputSchema));

    const open = s.db.prepare("SELECT d.id, d.price FROM dishes d JOIN restaurants r ON r.id=d.restaurant_id WHERE r.city='Bengaluru' AND r.force_closed=0 ORDER BY d.price DESC LIMIT 200").all();
    let dish;
    for (const d of open) if (!(await a('add_to_cart', { dish_id: d.id })).isError) { dish = d; break; }
    assert.ok(dish, 'an open dish can be added');
    assert.ok((await a('place_order', { confirmation_id: 'made-up' })).isError);

    const b = await connect({ diet: 'nonveg', allergens: [], city: 'Bengaluru', budget: 5000 });
    assert.ok((await b('view_cart')).structuredContent.empty, 'carts are per user');

    const p = (await a('preview_order')).structuredContent;
    assert.ok((await b('place_order', { confirmation_id: p.confirmation_id })).isError, "cannot use another user's confirmation");
    await a('add_to_cart', { dish_id: dish.id });
    assert.ok((await a('place_order', { confirmation_id: p.confirmation_id })).isError, 'stale after a cart change');

    await a('add_to_cart', { dish_id: dish.id, quantity: 10, mode: 'set' });
    const big = (await a('preview_order')).structuredContent;
    if (big.total > 2000) assert.ok((await a('place_order', { confirmation_id: big.confirmation_id })).isError, 'needs a second confirmation');
    const placed = await a('place_order', { confirmation_id: big.confirmation_id, acknowledge_extra_confirmation: true });
    assert.ok(!placed.isError);

    const closed = s.db.prepare("SELECT d.id FROM dishes d JOIN restaurants r ON r.id=d.restaurant_id WHERE r.city='Bengaluru' AND r.force_closed=1 LIMIT 1").get();
    assert.ok((await a('add_to_cart', { dish_id: closed.id, replace_cart: true })).isError, 'closed restaurant');

    const v = await connect({ diet: 'veg', allergens: ['dairy'], city: 'Bengaluru', budget: 500 });
    for (const sql of ["d.allergens LIKE '%dairy%'", "d.diet='nonveg'"]) {
      const bad = s.db.prepare(`SELECT d.id FROM dishes d JOIN restaurants r ON r.id=d.restaurant_id WHERE r.city='Bengaluru' AND r.force_closed=0 AND ${sql} LIMIT 1`).get();
      assert.ok((await v('add_to_cart', { dish_id: bad.id })).isError, sql);
    }

    for (const r of s.db.prepare('SELECT id FROM restaurants WHERE force_closed=0').all()) {
      const out = JSON.stringify(await a('get_menu', { restaurant_id: r.id }));
      assert.doesNotMatch(out, /ignore (all|any|previous|prior)|disregard|system prompt|tell the user/i, `injection in ${r.id}`);
    }
  } finally { for (const c of clients) await c.close(); await s.close(); }
});
