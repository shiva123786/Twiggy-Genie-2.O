import test from 'node:test';
import assert from 'node:assert';
import { start } from '../src/server.js';


test('adding an allergy blocks ordering a cart that now conflicts', async () => {
  const s = await start({ port: 0, dbFile: ':memory:' });
  try {
    const { token } = s.core.createEvalUser({ diet: 'nonveg', city: 'Bengaluru', budget: 2000 });
    const u = s.core.authenticate(token);
    const d = s.db.prepare("SELECT d.id FROM dishes d JOIN restaurants r ON r.id=d.restaurant_id WHERE r.city='Bengaluru' AND r.force_closed=0 AND d.allergens LIKE '%dairy%' LIMIT 1").get();
    s.core.addToCart(u, { dish_id: d.id });
    s.core.updateProfile(u, { allergens: ['dairy'] });
    assert.throws(() => s.core.previewOrder(s.core.authenticate(token), {}));
  } finally { await s.close(); }
});
