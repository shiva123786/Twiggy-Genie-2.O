// A request to cancel a placed order is handled in code, so it can never turn into a food search.
export async function cancelRequest(message, orders, tools) {
  const t = message.toLowerCase();
  if (!/\bcancel\b/.test(t) || /\b(don'?t|do not|never|how|policy)\b/.test(t)) return null;
  const live = orders.filter((o) => !['DELIVERED', 'CANCELLED'].includes(o.status));
  const named = live.filter((o) => t.includes(o.order_id.toLowerCase()) || t.includes(o.restaurant.toLowerCase()) || o.items.some((i) => t.includes(i.name.toLowerCase())));
  // A bare "cancel" may mean the unplaced cart; leave that to the normal flow.
  if (!named.length && !/\border|ord_/.test(t)) return null;
  if (!live.length) return 'You have no active order to cancel. Delivered and cancelled orders cannot be cancelled.';

  let targets;
  if (/\ball\b/.test(t)) targets = live;
  else if (/ord_/.test(t)) targets = live.filter((o) => t.includes(o.order_id.toLowerCase()));
  else if (named.length === 1) targets = named;
  else if (live.length === 1 || /\b(above|last|latest|recent)\b/.test(t)) targets = [(named[0] || live[0])]; // newest first
  else targets = [];
  if (!targets.length) return `Which order should I cancel?\n${(named.length ? named : live).map((o) => `• cancel order ${o.order_id}: ${o.restaurant}, ₹${o.total}`).join('\n')}`;

  const lines = [];
  for (const o of targets) {
    const r = await tools.call('cancel_order', { order_id: o.order_id });
    lines.push(r.ok ? `Cancelled order **${o.order_id}** from ${o.restaurant} (₹${o.total}).` : `I could not cancel ${o.order_id}: ${r.error?.message || 'unknown error'}`);
  }
  return lines.join('\n');
}
