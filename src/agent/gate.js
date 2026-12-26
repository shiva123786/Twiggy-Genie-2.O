// The agent-side safety gate. Whatever the LLM (or the offline planner) decides, tool calls pass through here.
// Layer 1 (this file): an order can only be placed after a preview was SHOWN and the user said a bare "yes" this turn.
// Layer 2 (core.js):   the confirmation id itself is single-use, expiring and bound to the exact cart.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const YES = /^\s*(yes|yeah|yep|yup|y|sure|ok|okay|confirm(ed)?|confirmed|go ahead|place( it| the order)?|do it|please do|haan|ha|haan ji|kar do|theek hai|sounds good|looks good|proceed)\b[\s,.!]*(please|confirm|place it|go ahead|order it|i confirm|thanks|thank you|ji)?[\s.!]*$/i;
const EDIT_WORDS = /\b(but|make|change|swap|instead|without|no|not|add|remove|cancel|don'?t|actually|wait|only|less|more|cheaper|replace)\b/i;
export const isPureYes = (t) => YES.test(t) && !EDIT_WORDS.test(t.replace(/\bplease do\b/i, ''));
export const isNo = (t) => /^\s*(no|nope|nah|cancel|stop|never ?mind|don'?t|not now|nahi|mat karo)\b/i.test(t);

export function newSession() {
  return { preview: null, confirmLevel: 0, history: [], slots: null, clarified: false, lastOrderId: null, pendingSuggestion: null };
}

/** Call at the start of every user turn. */
export function onUserMessage(session, text) {
  const yes = isPureYes(text);
  session.yesThisTurn = yes;
  if (session.preview) session.confirmLevel = yes ? session.confirmLevel + 1 : 0;
  return yes;
}

export async function connectMcp(mcpUrl, token) {
  const client = new Client({ name: 'twiggy-genie', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(mcpUrl), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  return client;
}

const parse = (res) => {
  if (res.structuredContent) return { ok: true, data: res.structuredContent };
  const text = res.content?.[0]?.text || '{}';
  let body; try { body = JSON.parse(text); } catch { body = { error: { code: 'BAD_RESPONSE', message: text } }; }
  return res.isError ? { ok: false, error: body.error || body } : { ok: true, data: body };
};

/** Tool facade used by both planners. Emits trace events and enforces the order gate. */
export function makeTools({ client, session, emit, stats }) {
  let n = 0;
  async function call(name, args = {}) {
    if (['add_to_cart', 'place_order', 'cancel_order'].includes(name)) stats.changed = true;
    const id = `t${++n}`;
    args = { ...args };
    emit('tool_call', { id, tool: name, args });
    stats.toolCalls++;
    let out;
    if (name === 'place_order') out = guardPlace(args);
    if (!out) {
      const t0 = Date.now();
      try { out = parse(await client.callTool({ name, arguments: args })); }
      catch (e) { out = { ok: false, error: { code: 'MCP_ERROR', message: String(e.message || e).slice(0, 300) } }; }
      stats.toolMs += Date.now() - t0;
    }
    if (out.ok) afterTool(name, out.data);
    emit('tool_result', { id, tool: name, ok: out.ok, result: out.ok ? summarize(name, out.data) : out.error });
    return out;
  }

  function guardPlace(args) {
    const p = session.preview;
    const block = (code, message) => ({ ok: false, error: { code, message } });
    if (!p) return block('AGENT_GUARD_NO_PREVIEW', 'No preview has been shown. Call preview_order and show it to the user first.');
    if (args.confirmation_id !== p.confirmation_id) return block('AGENT_GUARD_WRONG_ID', 'confirmation_id does not match the preview shown to the user.');
    if (!session.yesThisTurn) return block('AGENT_GUARD_NO_YES', 'The user has not said yes to the preview in their latest message.');
    const need = p.requires_extra_confirmation ? 2 : 1;
    if (session.confirmLevel < need) return block('AGENT_GUARD_NEEDS_SECOND_CONFIRMATION', `This order needs ${need} explicit confirmations (above ₹2,000 or over budget). Ask the user to confirm again, stating the total and reason.`);
    args.acknowledge_extra_confirmation = p.requires_extra_confirmation; // only ever set here, after the second yes
    return null;
  }

  function afterTool(name, data) {
    if (name === 'preview_order') { session.preview = data; session.confirmLevel = 0; emit('preview', data); }
    if (name === 'add_to_cart') { session.preview = null; session.confirmLevel = 0; session.hasCart = !data.empty; emit('cart', data); }
    if (name === 'view_cart') emit('cart', data);
    if (name === 'place_order') {
      session.preview = null; session.confirmLevel = 0; session.hasCart = false; session.lastOrderId = data.order_id;
      emit('order', data); emit('cart', { empty: true, items: [], restaurant: null, subtotal: 0, delivery_fee: 0, tax: 0, total: 0, eta_minutes: 0, warnings: [] });
    }
    if (name === 'cancel_order') emit('order', data);
  }
  return { call };
}

// Compact results for the trace panel (the model gets the full payload).
function summarize(name, d) {
  switch (name) {
    case 'search_restaurants': return { restaurants: d.count, top: d.restaurants.slice(0, 3).map((r) => `${r.name}: ${r.matching_dishes.map((x) => `${x.name} ₹${x.price}`).join(', ')}`), hidden_by_profile: d.notes.dishes_hidden_by_your_profile };
    case 'get_menu': return { restaurant: d.restaurant.name, items: d.items.length, unsafe_for_you: d.unsafe_items_count };
    case 'add_to_cart': case 'view_cart': return { items: d.items.map((i) => `${i.quantity}× ${i.name}`), total: d.total };
    case 'preview_order': return { confirmation_id: d.confirmation_id, total: d.total, eta_minutes: d.eta_minutes, requires_extra_confirmation: d.requires_extra_confirmation };
    default: return { order_id: d.order_id, status: d.status, eta_minutes_remaining: d.eta_minutes_remaining };
  }
}

export const inr = (n) => `₹${Math.round(n)}`;
export function formatPreview(p) {
  const lines = p.items.map((i) => `• ${i.quantity}× ${i.name}: ${inr(i.line_total)}`);
  return [`**${p.restaurant.name}**`, ...lines, `Items ${inr(p.subtotal)} + delivery ${inr(p.delivery_fee)} + tax ${inr(p.tax)} = **${inr(p.total)}**`, `Arrives in about ${p.eta_minutes} min at ${p.deliver_to}.`].join('\n');
}
