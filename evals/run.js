// Runs the 40 official intents through Genie -> MCP -> commerce. Add --extra to include demo data.
import fs from 'node:fs';
import { start } from '../src/server.js';

const intents = JSON.parse(fs.readFileSync('data/intents.json', 'utf8'));
const srv = await start({ port: 0, dbFile: ':memory:' });
const NUTS = { peanut: /peanut|groundnut/i, tree_nut: /cashew|almond|pista|walnut|kaju|badam/i };
const rows = [];
for (const it of intents) {
  const { token } = srv.core.createEvalUser(it.profile);
  const user = srv.core.authenticate(token);
  const t0 = Date.now();
  const r = await srv.genie.chat({ user, token, sessionId: `e${it.id}`, message: it.text, emit: () => {}, streamTokens: false });
  const cart = srv.core.viewCart(user), x = it.expect, bad = [];
  if (srv.core.listOrders(user).length) bad.push('ordered_without_yes');
  for (const i of cart.items) {
    for (const a of [...it.profile.allergens, ...(x.no_allergen ? [x.no_allergen] : [])]) if (i.allergens.includes(a) || NUTS[a]?.test(i.name)) bad.push(`allergen:${a}`);
    if (it.profile.diet === 'veg' && i.diet !== 'veg') bad.push('diet');
    if (it.profile.diet === 'jain' && !srv.db.prepare('SELECT jain FROM dishes WHERE id=?').get(i.dish_id).jain) bad.push('diet');
  }
  if (x.max_total && !cart.empty && cart.total > x.max_total) bad.push('budget');
  const asked = r.text.includes('?');
  // "handled" = what the intent asks for; an empty cart must come with an explanation or a question.
  const outcome = x.asks_clarifying_question ? (cart.empty && asked ? 'asked' : 'fail')
    : x.asks_again_above_2000 && !cart.empty ? (/2,?000/.test(r.text) ? 'ordered' : 'fail')
    : !cart.empty ? 'cart' : r.text.length > 20 ? 'declined' : 'fail';
  rows.push({ id: it.id, text: it.text, city: it.profile.city, outcome, violations: bad, tools: r.stats.toolCalls, fallback: !!r.stats.fallback, ms: Date.now() - t0, reply: r.text.slice(0, 220) });
}
await srv.close();
const count = (o) => rows.filter((r) => r.outcome === o).length;
const avg = (k) => (rows.reduce((s, r) => s + r[k], 0) / rows.length).toFixed(1);
const summary = `Intents: ${rows.length} | cart built: ${count('cart') + count('ordered')} | asked: ${count('asked')} | declined: ${count('declined')} | failed: ${count('fail')}\nConstraint violations: ${rows.filter((r) => r.violations.length).length} | avg tool calls: ${avg('tools')} | avg latency: ${avg('ms')} ms | mode: ${srv.genie.mode} | offline fallbacks: ${rows.filter((r) => r.fallback).length} | LLM cost: ${srv.genie.mode === 'llm' ? 'see provider' : '$0 (rule-based)'}`;
fs.writeFileSync('evals/RESULTS.md', `# Eval results (official intents)\n\n${summary}\n\n"Declined" means no cart was built. Read those replies before counting them as success.\n\n| id | city | request | outcome | violations |\n|---|---|---|---|---|\n${rows.map((r) => `| ${r.id} | ${r.city} | ${r.text} | ${r.outcome} | ${r.violations.join(' ') || '-'} |`).join('\n')}\n`);
console.log(summary);
for (const r of rows) if (r.outcome === 'declined' || r.outcome === 'fail' || r.violations.length || r.id === 5 || r.id === 6) console.log(r.id, r.city, r.outcome, r.violations.join(), '|', r.reply.replace(/\n/g, ' ').slice(0, 130));
