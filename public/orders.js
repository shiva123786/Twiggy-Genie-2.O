// "All orders" panel: every order with its live status, refreshed every 4 seconds.
(() => {
  const anchor = document.querySelector('#order').closest('.card');
  const card = document.createElement('div');
  card.className = 'card';
  card.innerHTML = '<h3>All orders</h3><div id="all-orders" class="muted">No orders yet.</div>';
  anchor.after(card);
  const list = card.querySelector('#all-orders');
  const LABEL = { PLACED: '🟡 Placed', ACCEPTED: '🟡 Accepted', PREPARING: '🟠 Preparing', OUT_FOR_DELIVERY: '🛵 Out for delivery', DELIVERED: '✅ Delivered', CANCELLED: '❌ Cancelled' };
  let last = '';
  async function refresh() {
    if (!token) return;
    try {
      const { orders } = await api('/api/orders');
      const html = orders.map((o) => `<div style="border-top:1px solid #8884;padding:8px 0">
        <b>${esc(o.restaurant)}</b> · ${inr(o.total)}<br>${o.items.map((i) => `${i.quantity}× ${esc(i.name)}`).join(', ')}<br>
        ${LABEL[o.status] || esc(o.status)}${o.eta_minutes_remaining ? ` · ~${o.eta_minutes_remaining} min left` : ''}<br>
        <small>${esc(o.order_id)} · ${new Date(o.placed_at).toLocaleString()}</small>
        ${!['DELIVERED', 'CANCELLED'].includes(o.status) ? `<br><button type="button" class="ghost" data-cancel="${esc(o.order_id)}">Cancel</button>` : ''}</div>`).join('') || 'No orders yet.';
      if (html !== last) { list.innerHTML = html; last = html; } // redraw only on change
    } catch { /* logged out or server restarting: try again next tick */ }
  }
  let armed = null;
  list.onclick = async (e) => {
    const id = e.target.dataset.cancel;
    if (!id) return;
    if (armed !== id) { armed = id; e.target.textContent = 'Click again to cancel'; return; }
    try { await api(`/api/orders/${id}/cancel`, { method: 'POST' }); } catch (err) { sys(err.message); }
    armed = null; refresh();
  };
  setInterval(refresh, 4000);
  refresh();
})();
