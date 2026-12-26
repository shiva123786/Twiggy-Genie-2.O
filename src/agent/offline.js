// Deterministic Genie planner (no LLM, no API key), also used for reproducible evals.
// It drives the SAME MCP tools through the same gate as the LLM planner.
import { normalizeAllergens } from '../safety.js';
import { formatPreview, inr, isNo } from './gate.js';

const NUM = { a: 1, an: 1, one: 1, single: 1, two: 2, couple: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, fifteen: 15, twenty: 20 };
const numOf = (w) => (w === undefined ? undefined : /^\d+$/.test(w) ? Number(w) : NUM[w.toLowerCase()]);
const NUMW = Object.keys(NUM).filter((k) => !['a', 'an'].includes(k)).join('|');
const CUISINES = [
  [/\b(biryani|biriyani|dum)\b/, 'Biryani'], [/\b(dosa|idli|vada|uttapam|south indian|pongal|sambar)\b/, 'South Indian'],
  [/\b(chinese|noodles|manchurian|hakka|schezwan|momos?|dimsum|kung pao|spring roll)\b/, 'Chinese'], [/\b(pizza|pasta|italian|lasagna|risotto)\b/, 'Italian'],
  [/\b(chaat|street food|pav bhaji|vada pav|puri|bhel)\b/, 'Street Food'], [/\b(thai|pad thai|satay|tom yum)\b/, 'Thai'],
  [/\b(dessert|sweet|sweets|mithai|ice cream)\b/, 'Desserts'], [/\b(mughlai|kebab|korma)\b/, 'Mughlai'], [/\b(north indian|punjabi)\b/, 'North Indian'],
];
// words that are not dish names even if they occur in the catalogue
const STOP = new Set(['special', 'large', 'mini', 'mild', 'spicy', 'extra', 'chef', 'homestyle', 'veg', 'jain', 'vegetarian', 'nonveg', 'something', 'with', 'the', 'and', 'for', 'dish', 'dishes', 'meal', 'meals', 'food', 'order', 'please', 'want', 'get', 'give', 'need', 'dinner', 'lunch', 'breakfast', 'under', 'than', 'rupees', 'min', 'minutes', 'near', 'best', 'rated', 'top', 'cheap', 'cheapest', 'light', 'filling', 'party', 'people', 'sweets', 'sweet']);

export function parseRequest(text, vocab) {
  let t = ` ${text.toLowerCase().replace(/biryanis/g, 'biryani').replace(/₹/g, ' rs ')} `;
  const s = { qty: 1, qtyStated: false, maxTotal: undefined, maxEta: undefined, minSpice: undefined, maxSpice: undefined, cuisine: undefined, segments: [], sort: undefined, vegOnly: false, exclude: [], signal: false };

  // exclusions: "no peanuts", "without nuts", "allergic to milk", "gluten free"
  t = t.replace(/\b(?:no|without|allergic to|avoid|free of|zero)\s+([a-z ,]+?)(?=[,.;]| but | and i | i | under | in | for | within |$)/g, (m, x) => { s.exclude.push(...normalizeAllergens(x.split(/,| and | or /).map((w) => w.trim()))); return ' '; });
  t = t.replace(/\b(gluten|dairy|nut|peanut|egg|soy|lactose)[- ]free\b/g, (m, x) => { s.exclude.push(...normalizeAllergens([x])); return ' '; });

  let m;
  if ((m = t.match(/(?:under|below|within|less than|max(?:imum)?|upto|up to|budget(?: of)?|at under|not more than)\s*(?:rs\.?\s*)?(\d{2,5})\b/))) { s.maxTotal = Number(m[1]); s.signal = true; }
  else if ((m = t.match(/\brs\.?\s*(\d{2,5})\b/))) { s.maxTotal = Number(m[1]); s.signal = true; }
  t = t.replace(/(?:under|below|within|less than|max(?:imum)?|upto|up to|budget(?: of)?|at under|not more than)\s*(?:rs\.?\s*)?\d{2,5}(?:\s*rupees)?/g, ' ').replace(/\brs\.?\s*\d+\b/g, ' ');
  if ((m = t.match(/(\d{1,3})\s*(?:min|mins|minutes)\b/))) { s.maxEta = Number(m[1]); s.signal = true; t = t.replace(m[0], ' '); }
  if (/\b(very spicy|extra spic(y|e)|spicy|hot|fiery|teekha|jhal)\b/.test(t)) { s.minSpice = 3; s.signal = true; }
  if (/\b(mild|not spicy|less spicy|non[- ]spicy|bland|kam teekha)\b/.test(t)) { s.maxSpice = 2; s.minSpice = undefined; s.signal = true; }
  if (/\b(cheapest|cheap|budget|lowest price)\b/.test(t)) { s.sort = 'price'; s.signal = true; }
  if (/\b(most expensive|priciest|costliest|premium)\b/.test(t)) { s.sort = 'price_desc'; s.signal = true; }
  if (/\b(top[- ]rated|best[- ]rated|highest rated|best)\b/.test(t)) { s.signal = true; }
  if (/\b(fastest|quickest|asap|in a hurry)\b/.test(t)) { s.sort = 'eta'; s.signal = true; }
  if (/\b(vegetarian|veg only|pure veg)\b/.test(t)) s.vegOnly = true;
  if (s.exclude.length) s.signal = true;

  // quantity
  if ((m = t.match(new RegExp(`\\bfor\\s+(\\d{1,2}|${NUMW})(?:\\s+(?:people|persons|pax|of us))?\\b(?!\\s*(?:min|rs))`)))) { const n = numOf(m[1]); if (n) { s.qty = n; s.qtyStated = true; } }
  else if ((m = t.match(/\border\s+(\d{1,2})\b/))) { s.qty = Number(m[1]); s.qtyStated = true; t = t.replace(m[1], ' '); }
  else if ((m = t.match(/\b(\d{1,2})\s+(?:people|persons|pax|plates?|portions?|servings?)\b/)) || (m = t.match(/\bx\s?(\d{1,2})\b/)) || (m = t.match(/\b(\d{1,2})\s+[a-z]+\s+dish(?:es)?\b/)) || (m = t.match(new RegExp(`\\b(${NUMW}|\\d{1,2})\\s+(?:plates?|portions?|orders? of)\\b`)))) { const n = numOf(m[1]); if (n) { s.qty = n; s.qtyStated = true; } }
  t = t.replace(/\bfor\s+(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty)(?:\s+(?:people|persons|pax|of us))?\b/g, ' ').replace(/\b\d{1,2}\s+(?:people|persons|pax|plates?|portions?)\b/g, ' ');

  if ((m = t.match(/\bfrom ([a-z][a-z' ]+? \d+)\b/))) { s.from = m[1]; s.signal = true; }
  if (/\b(breakfast|lunch|dinner)\b/.test(t)) s.signal = true;

  for (const [re, c] of CUISINES) if (re.test(t)) { s.cuisine = c; break; }

  // dish keywords, grouped by and/comma/&/plus so "butter chicken and naan" = two dishes
  for (const seg of t.split(/\band\b|,|&|\bplus\b|\+/)) {
    const toks = seg.split(/[^a-z]+/).filter((w) => w.length > 2 && vocab.has(w) && !STOP.has(w));
    if (toks.length) s.segments.push(toks);
  }
  if (s.segments.length) s.signal = true;
  if (s.cuisine) s.signal = true;
  if (s.from) s.segments = [];
  return s;
}

const ask = 'What are you in the mood for: a cuisine or dish (biryani, paneer, dosa…), and roughly what budget?';

export async function runOffline({ user, session, message, tools, say, core }) {
  const lower = message.toLowerCase();
  const wantsTrack = /\b(track|where('s| is)? my (order|food)|order status|status of (my|the) order|how long)\b/.test(lower);
  const wantsCancelOrder = /\bcancel (my |the |that )?(order|it)\b/.test(lower) && session.lastOrderId && !session.preview;

  // ---- confirmation turn ----
  if (session.yesThisTurn) {
    if (!session.preview) return say('There is nothing waiting for confirmation. Tell me what you would like to eat and I will put it together.');
    const p = session.preview;
    const need = p.requires_extra_confirmation ? 2 : 1;
    if (session.confirmLevel < need) {
      return say(`This order is **${inr(p.total)}**: ${p.extra_confirmation_reasons.join('; ')}. Please confirm once more (say "yes") if you really want to place it, or tell me what to change.`);
    }
    const r = await tools.call('place_order', { confirmation_id: p.confirmation_id });
    if (!r.ok) return say(failText(r.error));
    return say(`Done! Order **${r.data.order_id}** from ${r.data.restaurant} is placed (${inr(r.data.total)}). Estimated arrival: about ${r.data.eta_minutes_remaining} min. I'll keep the tracker above updated, or ask me "where is my order?".`);
  }

  if (wantsCancelOrder) {
    const r = await tools.call('cancel_order', { order_id: session.lastOrderId });
    return say(r.ok ? `Your order ${r.data.order_id} is cancelled.` : failText(r.error));
  }
  if (wantsTrack) {
    const r = await tools.call('track_order', session.lastOrderId ? { order_id: session.lastOrderId } : {});
    return say(r.ok ? `Order ${r.data.order_id} is **${r.data.status.replace(/_/g, ' ').toLowerCase()}**${r.data.eta_minutes_remaining ? `, about ${r.data.eta_minutes_remaining} min to go` : ''}.` : failText(r.error));
  }
  if (session.preview && isNo(message)) {
    await emptyCart(tools);
    session.preview = null; session.confirmLevel = 0;
    return say('No problem, I cleared your cart. What would you like instead?');
  }
  if (/^\s*(hi|hello|hey|namaste|hola)\b[\s!.]*$/i.test(message)) {
    const u = core.usuals(user)[0];
    return say(`Hi! I'm Genie. Tell me what you feel like eating, for example "something spicy under ₹300, no peanuts".${u ? ` Or shall I get your usual, ${u.dish} from ${u.restaurant}?` : ''}`);
  }
  if (/\b(my |the )?usual\b/.test(lower)) {
    const u = core.usuals(user)[0];
    if (!u) return say("I don't have any past orders to base a usual on yet. What would you like to try?");
    return orderDish(u.dish_id, 1, `your usual, ${u.dish} from ${u.restaurant}`);
  }

  // ---- edits to an existing cart ----
  const cart = session.preview || session.hasCart ? (await tools.call('view_cart')).data : null;
  if (cart && !cart.empty) {
    const edit = await tryEdit(lower, cart);
    if (edit !== null) return edit;
  }

  // ---- new request ----
  const vocab = core.vocabulary();
  let slots = parseRequest(message, vocab);
  if (session.slots && session.clarified && !slots.signal) { /* still nothing usable */ }
  if (session.slots && session.clarified) slots = mergeSlots(session.slots, slots); // answer to our clarifying question
  if (!slots.signal) {
    if (session.clarified) { session.clarified = false; return say(`I still can't tell what to order. Try something like "paneer under ₹250" or "chicken biryani". ${ask}`); }
    session.slots = slots; session.clarified = true;
    return say(ask);
  }
  session.clarified = false; session.slots = null;
  return fulfil(slots);

  // ===== helpers (closures over tools/session) =====
  async function fulfil(s) {
    const limitTotal = s.maxTotal ?? (s.qty >= 5 ? Infinity : user.budget); // bulk orders: the ₹2,000 double-confirm applies instead
    const f = {
      name: s.from, cuisine: s.segments.length || s.from ? undefined : s.cuisine, veg_only: s.vegOnly || undefined, min_spice: s.minSpice, max_spice: s.maxSpice, max_eta_minutes: s.maxEta,
      exclude_allergens: s.exclude.length ? [...new Set(s.exclude)] : undefined, sort: s.sort || (s.qty > 1 ? 'price' : 'rating'), limit: 20, dishes_per_restaurant: 4,
    };
    const feeOf = (d) => d.estimated_total_for_one - d.price - Math.round(d.price * 0.05);
    const totalFor = (d, q) => d.price * q + Math.round(d.price * q * 0.05) + feeOf(d);
    const chosen = [];
    let results;
    if (s.segments.length <= 1) {
      const sr = await tools.call('search_restaurants', { ...f, query: (s.segments[0] || []).join(' ') || undefined });
      if (!sr.ok) return say(failText(sr.error));
      results = sr.data;
      if (f.name && !results.restaurants.length) {
        const gone = f.name;
        delete s.from; delete f.name;
        const out = await fulfil({ ...s, from: undefined });
        return { ...out, text: `I couldn't find an open "${gone}" near you. ${out?.text || ''}` };
      }
      const cands = results.restaurants.flatMap((r) => r.matching_dishes.map((d) => ({ d, r })));
      const fit = cands.filter(({ d }) => totalFor(d, s.qty) <= limitTotal && d.available);
      if (!fit.length) return say(await noneWithAlternatives(s, f, limitTotal, results, cands.length));
      const best = s.sort === 'price' ? fit.sort((a, b) => a.d.price - b.d.price)[0] : fit[0];
      chosen.push(best);
    } else {
      // several dishes: need one restaurant that has them all
      const per = [];
      for (const seg of s.segments) {
        const sr = await tools.call('search_restaurants', { ...f, query: seg.join(' ') });
        if (!sr.ok) return say(failText(sr.error));
        per.push(sr.data.restaurants);
      }
      let common = per[0].filter((r) => per.every((list) => list.some((x) => x.id === r.id)));
      let note = '';
      if (common.length) {
        const r = common.sort((a, b) => b.rating - a.rating)[0];
        for (const list of per) chosen.push({ d: list.find((x) => x.id === r.id).matching_dishes[0], r });
      } else {
        const r0 = per[0][0];
        if (!r0) return say(await noneWithAlternatives(s, f, limitTotal, { notes: {} }, 0));
        chosen.push({ d: r0.matching_dishes[0], r: r0 });
        note = ` I couldn't find the rest of your items at the same restaurant, so I only picked the first.`;
      }
      s.note = note;
    }
    // build the cart (replace any old one)
    let first = true;
    for (const { d } of chosen) {
      const r = await tools.call('add_to_cart', { dish_id: d.id, quantity: s.qty, mode: 'set', replace_cart: first });
      if (!r.ok) return say(failText(r.error));
      first = false;
    }
    session.hasCart = true;
    const wanted = s.segments.length === 1 ? s.segments[0] : [];
    const missing = chosen.some(({ d }) => !wanted.every((w) => d.name.toLowerCase().includes(w.replace(/s$/, ''))));
    return previewFlow(`${missing ? `No open restaurant near you has "${wanted.join(' ')}" that fits, so this is a substitute. ` : ''}I found ${chosen.map(({ d }) => `**${s.qty > 1 ? s.qty + '× ' : ''}${d.name}** (${inr(d.price)}${spiceTxt(d.spice)})`).join(' and ')} at **${chosen[0].r.name}**.${s.note || ''}`, s.maxTotal);
  }

  // Nothing matched (e.g. the dish contains the user's allergen). Say why and suggest safe alternatives; never add anything.
  async function noneWithAlternatives(s, f, limitTotal, results, n) {
    const alt = await tools.call('search_restaurants', { ...f, query: undefined, limit: 6, dishes_per_restaurant: 1 });
    const pool = alt.ok ? alt.data.restaurants.flatMap((r) => r.matching_dishes.map((d) => ({ d, r }))).filter(({ d }) => d.estimated_total_for_one <= limitTotal) : [];
    const seen = new Set(); const picks = pool.filter(({ d }) => !seen.has(d.name) && seen.add(d.name)).slice(0, 3);
    const base = noneText(s, limitTotal, results, n);
    if (!picks.length) return base;
    return `${base.replace(/ Want me to relax.*$/, '')}\n\nInstead, these fit your profile:\n${picks.map(({ d, r }) => `• **${d.name}** (${inr(d.price)}${spiceTxt(d.spice)}) at ${r.name}`).join('\n')}\n\nWant one of these, or should I relax the budget, delivery time or spice?`;
  }

  async function previewFlow(intro, maxTotal) {
    const p = await tools.call('preview_order', maxTotal ? { max_total: maxTotal } : {});
    if (!p.ok) return say(`${intro}\n\n${failText(p.error)}`);
    const d = p.data;
    const tail = d.requires_extra_confirmation
      ? `\n\n⚠️ ${d.extra_confirmation_reasons.join('; ')}. I'll ask you to confirm twice before placing it. Shall I go ahead? (yes / tell me what to change)`
      : `\n\nShall I place this order? (yes / tell me what to change)`;
    return say(`${intro}\n\n${formatPreview(d)}${tail}`);
  }

  async function orderDish(dishId, qty, label) {
    const r = await tools.call('add_to_cart', { dish_id: dishId, quantity: qty, mode: 'set', replace_cart: true });
    if (!r.ok) return say(failText(r.error));
    session.hasCart = true;
    return previewFlow(`Sure, ${label}.`);
  }

  async function emptyCart(t) {
    const c = await t.call('view_cart');
    for (const it of c.data?.items || []) await t.call('add_to_cart', { dish_id: it.dish_id, quantity: 0, mode: 'set' });
    session.hasCart = false;
  }

  async function tryEdit(l, c) {
    const items = c.items;
    const target = (words) => items.find((i) => words.some((w) => w.length > 2 && i.name.toLowerCase().includes(w))) || (items.length === 1 ? items[0] : items[items.length - 1]);
    // quantity: "make it two", "change to 3", "two please", "double it", "one more"
    let m = l.match(new RegExp(`\\b(?:make (?:it|that|them)|change (?:it|that) to|set (?:it )?to|make it for|only|just)\\s+(\\d{1,2}|${NUMW})\\b`)) || l.match(new RegExp(`^\\s*(\\d{1,2}|${NUMW})(?:\\s+(?:please|of (?:them|that|those)|instead))?\\s*[.!]?\\s*$`));
    if (m) { const n = numOf(m[1]); if (n !== undefined) return setQty(target([]), n); }
    if (/\bdouble (it|that)\b/.test(l)) return setQty(target([]), target([]).quantity * 2);
    if (/\b(one more|another|add one more|1 more)\b/.test(l)) { const it = target(l.split(/\W+/)); return setQty(it, it.quantity + 1); }
    if ((m = l.match(/\b(?:remove|delete|drop|take out)\s+(?:the\s+)?(.+?)\s*$/))) { const it = items.find((i) => m[1].split(/\W+/).some((w) => w.length > 2 && i.name.toLowerCase().includes(w))); if (it) return removeItem(it); }
    // swap/replace: "swap the paneer for something less spicy"
    if ((m = l.match(/\b(?:swap|replace|change|switch)\s+(?:the\s+|my\s+)?(.+?)\s+(?:for|with|to|into)\s+(.+)$/)) ) return swap(target(m[1].split(/\W+/)), m[2], c);
    if (/\b(less spicy|milder|not so spicy|spicier|more spicy|cheaper|something else|something different|different one)\b/.test(l) && !/\border\b/.test(l)) return swap(target([]), l, c);
    // add something to the same restaurant
    if ((m = l.match(/\b(?:add|also|with|and also|get me)\s+(?:a |an |some |one |another |the )?(.+)$/)) && !/\border\b/.test(l)) {
      const words = m[1].split(/[^a-z]+/).filter((w) => w.length > 2 && core.vocabulary().has(w) && !STOP.has(w));
      if (words.length) return addFromMenu(c, words, parseRequest(l, core.vocabulary()));
    }
    return null;
  }

  async function setQty(it, n) {
    if (n < 1) return removeItem(it);
    const r = await tools.call('add_to_cart', { dish_id: it.dish_id, quantity: n, mode: 'set' });
    if (!r.ok) return say(failText(r.error));
    return previewFlow(`Updated: ${n}× **${it.name}**.`);
  }
  async function removeItem(it) {
    const r = await tools.call('add_to_cart', { dish_id: it.dish_id, quantity: 0, mode: 'set' });
    if (!r.ok) return say(failText(r.error));
    if (r.data.empty) { session.preview = null; session.hasCart = false; return say(`Removed ${it.name}; your cart is empty now. What else would you like?`); }
    return previewFlow(`Removed **${it.name}**.`);
  }
  async function addFromMenu(c, words, s) {
    const menu = await tools.call('get_menu', { restaurant_id: c.restaurant.id });
    if (!menu.ok) return say(failText(menu.error));
    const hit = menu.data.items.filter((i) => i.safe_for_you && i.available && words.every((w) => `${i.name} ${i.description}`.toLowerCase().includes(w))).sort((a, b) => b.rating - a.rating)[0];
    if (!hit) {
      const blocked = menu.data.items.find((i) => !i.safe_for_you && words.every((w) => i.name.toLowerCase().includes(w)));
      return say(blocked ? `I can't add **${blocked.name}**: ${blocked.blocked_reasons.join('; ')}.` : `${c.restaurant.name} doesn't have anything matching "${words.join(' ')}" that fits your profile.`);
    }
    const r = await tools.call('add_to_cart', { dish_id: hit.id, quantity: s.qtyStated ? s.qty : 1, mode: 'add' });
    if (!r.ok) return say(failText(r.error));
    return previewFlow(`Added **${hit.name}** (${inr(hit.price)}).`);
  }
  async function swap(it, wish, c) {
    const menu = await tools.call('get_menu', { restaurant_id: c.restaurant.id });
    if (!menu.ok) return say(failText(menu.error));
    const cur = menu.data.items.find((i) => i.id === it.dish_id);
    const less = /\b(less spicy|milder|mild|not so spicy|not spicy)\b/.test(wish), more = /\b(spicier|more spicy|hotter)\b/.test(wish), cheaper = /\bcheap(er)?\b/.test(wish);
    const words = wish.split(/[^a-z]+/).filter((w) => w.length > 2 && core.vocabulary().has(w) && !STOP.has(w));
    const itemWords = it.name.toLowerCase().split(/\W+/);
    let pool = menu.data.items.filter((i) => i.safe_for_you && i.available && i.id !== it.dish_id && i.diet === cur.diet);
    if (less) pool = pool.filter((i) => i.spice < cur.spice);
    if (more) pool = pool.filter((i) => i.spice > cur.spice);
    if (cheaper) pool = pool.filter((i) => i.price < cur.price);
    if (words.length && !less && !more && !cheaper) pool = pool.filter((i) => words.some((w) => i.name.toLowerCase().includes(w)));
    pool.sort((a, b) => overlap(b.name, itemWords) - overlap(a.name, itemWords) || b.rating - a.rating);
    const pick = pool[0];
    if (!pick) return say(`I couldn't find a better match than **${it.name}** on this menu that fits your profile${less ? ' with less spice' : ''}. Want me to try a different restaurant?`);
    const a = await tools.call('add_to_cart', { dish_id: pick.id, quantity: it.quantity, mode: 'set' });
    if (!a.ok) return say(failText(a.error));
    await tools.call('add_to_cart', { dish_id: it.dish_id, quantity: 0, mode: 'set' });
    return previewFlow(`Swapped **${it.name}** (spice ${cur.spice}) for **${pick.name}** (${inr(pick.price)}, spice ${pick.spice}).`);
  }
}

const overlap = (name, words) => name.toLowerCase().split(/\W+/).filter((w) => w.length > 2 && words.includes(w)).length;
const spiceTxt = (n) => ['', ', mild', ', mild', ', medium spicy', ', hot', ', very hot'][n] || '';
function mergeSlots(a, b) {
  return {
    ...a, ...Object.fromEntries(Object.entries(b).filter(([k, v]) => v !== undefined && !(Array.isArray(v) && !v.length) && k !== 'qty' && k !== 'qtyStated')),
    qty: b.qtyStated ? b.qty : a.qty, qtyStated: a.qtyStated || b.qtyStated, segments: b.segments.length ? b.segments : a.segments, exclude: [...a.exclude, ...b.exclude], signal: true,
  };
}
function noneText(s, limit, results, n) {
  const bits = [];
  if (s.segments[0]) bits.push(`"${s.segments.map((x) => x.join(' ')).join(' + ')}"`);
  if (s.cuisine) bits.push(s.cuisine);
  if (s.minSpice) bits.push('spicy'); if (s.maxSpice !== undefined) bits.push('mild');
  if (s.maxEta) bits.push(`within ${s.maxEta} min`);
  if (Number.isFinite(limit)) bits.push(`up to ${inr(limit)}`);
  const hidden = results.notes?.dishes_hidden_by_your_profile;
  return `I couldn't find an open restaurant with ${bits.join(', ')}${n ? ' that fits the total with delivery and tax' : ''}.${hidden ? ` (${hidden} dishes were hidden because of your diet or allergies.)` : ''} Want me to relax one of those: budget, delivery time or spice?`;
}
function failText(e) {
  const map = {
    ALLERGEN_CONFLICT: `I can't add that: ${e.message}`, DIET_CONFLICT: `I can't add that: ${e.message}`, RESTAURANT_CLOSED: `Sorry, ${e.message}`,
    AGENT_GUARD_NO_YES: 'I need an explicit "yes" from you before placing the order.',
  };
  return map[e.code] || `Sorry, that didn't work: ${e.message}`;
}
