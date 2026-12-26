import { connectMcp, makeTools, newSession, onUserMessage } from './gate.js';
import { runOffline } from './offline.js';
import { restaurantQuestion } from './restaurants.js';
import { cancelRequest } from './cancel.js';
import { fromHinglish } from './hinglish.js';

export function createGenie({ core, mcpUrl, env = process.env }) {
  const sessions = new Map();
  const mode = 'offline';
  const streamDelay = Number(env.STREAM_DELAY_MS ?? 8);

  const sessionFor = (user, id) => {
    const k = `${user.id}:${id}`;
    if (!sessions.has(k)) { if (sessions.size > 500) sessions.delete(sessions.keys().next().value); sessions.set(k, newSession()); }
    return sessions.get(k);
  };

  async function chat({ user, token, sessionId, message, emit, streamTokens = true }) {
    const session = sessionFor(user, sessionId);
    const stats = { toolCalls: 0, toolMs: 0, llmCalls: 0, llmMs: 0, tokensIn: 0, tokensOut: 0 };
    const t0 = Date.now();
    emit('mode', { mode, model: 'rule-based' });
    if (mode === 'offline') message = fromHinglish(message);
    onUserMessage(session, fromHinglish(message)); // so "haan" also counts as yes
    const client = await connectMcp(typeof mcpUrl === 'function' ? mcpUrl() : mcpUrl, token);
    const tools = makeTools({ client, session, emit, stats });
    let text = '';
    // Offline planner produces whole replies; stream them word-group by word-group for the UI.
    const say = async (t) => {
      text = t;
      if (streamTokens) for (const part of t.match(/\S+\s*/g) || []) { emit('token', { text: part }); if (streamDelay) await new Promise((r) => setTimeout(r, streamDelay)); }
      session.history.push({ role: 'user', content: message }, { role: 'assistant', content: t });
      return t;
    };
    try {
      const fresh = core.publicUser(user.id); // always plan against the current profile
      const fact = await cancelRequest(message, core.listOrders(fresh), tools)
        || restaurantQuestion(message, fresh.city, session, core.listOpen);
      if (fact) {
        await say(fact);
        session.history?.push({ role: 'user', content: message }, { role: 'assistant', content: fact });
      }
      if (!fact) await runOffline({ user: fresh, session, message, tools, say, core });
    } finally { await client.close().catch(() => {}); }
    stats.totalMs = Date.now() - t0;
    stats.costUsd = 0; // no external model
    emit('stats', stats);
    return { text, stats, session };
  }

  return { chat, mode, reset: (id) => { for (const k of [...sessions.keys()]) if (k.endsWith(`:${id}`)) sessions.delete(k); }, _sessions: sessions };
}
