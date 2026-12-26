import test from 'node:test';
import assert from 'node:assert';
import { cancelRequest } from '../src/agent/cancel.js';

test('cancel requests hit cancel_order for the right order', async () => {
  const calls = [];
  const tools = { call: async (_n, a) => { calls.push(a.order_id); return { ok: true }; } };
  const orders = [
    { order_id: 'ord_new', restaurant: 'Royal Co 19', total: 270, status: 'OUT_FOR_DELIVERY', items: [{ name: 'Schezwan Fried Rice' }] },
    { order_id: 'ord_old', restaurant: 'Biryani Express 31', total: 159, status: 'PLACED', items: [{ name: 'Rasmalai (Large)' }] },
  ];
  await cancelRequest('cancel this order Schezwan Fried Rice (₹228, very hot) at Royal Co 19.', orders, tools);
  await cancelRequest('cancel above order', orders, tools);
  assert.match(await cancelRequest('cancel my order', orders, tools), /Which order/);
  assert.equal(await cancelRequest("don't cancel my order", orders, tools), null);
  assert.deepEqual(calls, ['ord_new', 'ord_new']);
});
