import test from 'node:test';
import assert from 'node:assert/strict';
import { start } from '../src/server.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

test('eval token contract + MCP over HTTP + Genie chat', async () => {
  const s = await start({ port: 0, coreOpts: { hourOverride: 20 } });
  try {
    const r = await fetch(s.url + '/api/eval/token', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500 }) });
    const { token } = await r.json(); assert.ok(token);
    assert.equal((await fetch(s.url + '/mcp', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: '{}' })).status, 401);
    const c = new Client({ name: 't', version: '1' });
    await c.connect(new StreamableHTTPClientTransport(new URL(s.url + '/mcp'), { requestInit: { headers: { Authorization: 'Bearer ' + token } } }));
    const names = (await c.listTools()).tools.map((t) => t.name).sort();
    assert.deepEqual(names, ['add_to_cart', 'cancel_order', 'get_menu', 'place_order', 'preview_order', 'search_restaurants', 'track_order', 'view_cart']);
    const bad = await c.callTool({ name: 'place_order', arguments: { confirmation_id: 'cnf_fake' } });
    assert.equal(bad.isError, true);
    // Genie: never orders on the first turn
    const user = s.core.authenticate(token);
    const events = [];
    await s.genie.chat({ user, token, sessionId: 'e2e', message: 'paneer under 300', streamTokens: false, emit: (e, d) => events.push(e) });
    assert.ok(events.includes('preview')); assert.equal(s.core.listOrders(user).length, 0);
    await s.genie.chat({ user, token, sessionId: 'e2e', message: 'yes', streamTokens: false, emit: () => {} });
    assert.equal(s.core.listOrders(user).length, 1);
  } finally { await s.close(); }
});
