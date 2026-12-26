import { pathToFileURL } from 'node:url';
import express from 'express';
import { openDb, seedIfEmpty } from './db.js';
import { createCore } from './core.js';
import { createApp, createHub } from './api.js';
import { attachGroup } from './group.js';
import { createGenie } from './agent/index.js';

export function build({ dbFile = process.env.DB_FILE || ':memory:', coreOpts = {}, port } = {}) {
  const db = openDb(dbFile);
  const seed = seedIfEmpty(db);
  const core = createCore(db, coreOpts);
  const hub = createHub();
  const root = express();
  attachGroup(root, core, db, hub);
  core.listOpen = (city) => db.prepare(`SELECT r.name, r.cuisine, r.rating, group_concat(d.name, '|') AS dishes FROM restaurants r
    JOIN dishes d ON d.restaurant_id=r.id WHERE r.city=? AND r.force_closed=0 GROUP BY r.id ORDER BY r.rating DESC, r.name`).all(city);
  const ctx = { mcpUrl: process.env.MCP_URL || `http://127.0.0.1:${port ?? process.env.PORT ?? 3000}/mcp` };
  // Genie talks to the MCP server over HTTP like any external client; the URL is resolved lazily
  // because tests listen on a random port.
  const genie = createGenie({ core, mcpUrl: () => ctx.mcpUrl });
  root.use(createApp(core, { genie, hub }));
  const app = root;
  return { app, core, db, hub, genie, seed, ctx };
}

export async function start({ port = Number(process.env.PORT || 3000), ...opts } = {}) {
  const ctx = build({ ...opts, port });
  // Order simulator tick: pushes status changes to connected chats (G3).
  const timer = setInterval(() => { for (const c of ctx.core.tickAll()) ctx.hub.order(c.user_id, c.view); }, 1000);
  const server = await new Promise((resolve) => { const s = ctx.app.listen(port, () => resolve(s)); });
  const actual = server.address().port;
  if (!process.env.MCP_URL) ctx.ctx.mcpUrl = `http://127.0.0.1:${actual}/mcp`;
  return { ...ctx, server, port: actual, url: `http://127.0.0.1:${actual}`, close: () => { clearInterval(timer); return new Promise((r) => server.close(r)); } };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const s = await start({ dbFile: process.env.DB_FILE || 'data/twiggy.db' });
  console.log(`Twiggy up on :${s.port}  (seed: ${JSON.stringify(s.seed)})`);
  console.log(`  Genie UI  http://localhost:${s.port}/`);
  console.log(`  MCP       http://localhost:${s.port}/mcp`);
  console.log(`  Test token: curl -X POST localhost:${s.port}/api/eval/token -H 'content-type: application/json' -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'`);
}
