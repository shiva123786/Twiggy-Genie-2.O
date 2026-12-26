import test from 'node:test';
import assert from 'node:assert';
import { start } from '../src/server.js';
import { fromHinglish } from '../src/agent/hinglish.js';

test('hinglish', () => {
  assert.equal(fromHinglish('haan'), 'yes');
  assert.match(fromHinglish('teekha khana 300 ke andar, bina moongphali'), /spicy under 300, no peanuts/);
});

test('safe table blocks a guest allergen for guest and host', async () => {
  const s = await start({ port: 0, coreOpts: { hourOverride: 13 } });
  try {
    const { token } = s.core.createEvalUser({ diet: 'nonveg', allergens: [], city: 'Bengaluru', budget: 2000 });
    const user = s.core.authenticate(token);
    let dish;
    for (const r of s.db.prepare("SELECT id FROM restaurants WHERE city='Bengaluru'").all()) {
      for (const d of s.core.getMenu(user, r.id).items.filter((i) => i.safe_for_you && i.allergens.includes('dairy'))) {
        try { s.core.addToCart(user, { dish_id: d.id }); dish = d; break; } catch {}
      }
      if (dish) break;
    }
    const post = (p, body) => fetch(s.url + p, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify(body || {}) }).then((r) => r.json());
    const { code } = await post('/api/table');
    const joined = await post(`/api/table/${code}/join`, { name: 'A', allergens: ['dairy'] });
    assert.deepEqual(joined.removed, [dish.name]);
    assert.ok(s.core.viewCart(user).empty);
    assert.throws(() => s.core.addToCart(user, { dish_id: dish.id }), /table is allergic/);
  } finally { await s.close(); }
});
