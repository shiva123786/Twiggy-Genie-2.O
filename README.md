# Twiggy Genie

Order food from any MCP-capable AI assistant, or from Twiggy's own chat (Genie). Three pieces in one Node service:

| Piece | Where |
|---|---|
| Commerce API (auth, search, menus, cart, orders, simulator) | `src/core.js`, `src/api.js`, SQLite |
| Twiggy MCP server (Streamable HTTP at `/mcp`, bearer auth per user) | `src/mcp.js` |
| Genie web agent (streaming chat, tool trace, live cart + order tracker) | `src/agent/*`, `public/index.html` |

See [ARCHITECTURE.md](ARCHITECTURE.md) for design decisions.

## Run it

```bash
npm install
npm start            # http://localhost:3000  (UI)   http://localhost:3000/mcp  (MCP)
npm test             # 19 tests
npm run eval         # end-to-end evals, writes evals/RESULTS.md
```
Requires **Node 22.13+** (uses the built-in `node:sqlite`, so there is no native compile step and no C++ build tools are needed). The first start seeds `data/twiggy.db` from `data/*.json`. Docker: `docker build -t twiggy . && docker run -p 3000:3000 twiggy`. `render.yaml` is included for Render.

### Get a test token (as the automated tests do)
```bash
curl -X POST http://localhost:3000/api/eval/token -H 'content-type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
# -> {"token":"tw_..."}   (fresh user with that profile)
```
`diet`: `veg | jain | eggetarian | nonveg`. Cities: Bengaluru, Hyderabad, Mumbai, Delhi, Chennai, Pune. Real accounts: `POST /api/auth/signup` and `/api/auth/login` return the same kind of token. Set `EVAL_TOKEN_ENABLED=false` to turn the eval endpoint off in production.

### Connect a real MCP client
MCP Inspector: `npx @modelcontextprotocol/inspector` → transport *Streamable HTTP*, URL `http://localhost:3000/mcp`, header `Authorization: Bearer <token>`.

Claude Desktop / Cursor (via `mcp-remote`):
```json
{ "mcpServers": { "twiggy": { "command": "npx",
  "args": ["mcp-remote", "http://localhost:3000/mcp", "--header", "Authorization: Bearer <token>"] } } }
```

### MCP tools
`search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order` (returns `confirmation_id`), `place_order` (requires it), `track_order`, `cancel_order`. All have typed input and output schemas (zod). Tool errors come back as `isError` results with `{error:{code,message}}`.

### Genie's LLM
Genie uses a deterministic rule-based planner. No API key is needed.

## Guardrails (all in code)
- **Allergens / diet**: one function (`checkDish`) used by search, menus, `add_to_cart`, `preview_order` and `place_order`. It also scans dish text, because structured allergen lists can be incomplete (the seed data contains such traps).
- **Confirmation**: `place_order` needs the `confirmation_id` from `preview_order`: single-use, 5-minute expiry, bound to a hash of the exact cart and to the user. Editing the cart or profile invalidates it.
- **₹2,000 / over budget**: preview sets `requires_extra_confirmation`; `place_order` refuses without `acknowledge_extra_confirmation=true`, and Genie only sets that after a second explicit "yes".
- **Injected restaurant text**: descriptions/dish text are sanitised server-side (instruction-like sentences are removed and flagged) and tool results carry an untrusted-data notice; the agent system prompt repeats the rule. Matching never reads restaurant descriptions.
- **Genie gate**: `place_order` is blocked unless a preview was shown and the user's latest message was a bare "yes" (`src/agent/gate.js`).

## Not done / limits
- Not deployed and no GitHub repo created from here; use the Dockerfile/`render.yaml`, and create the public repo yourself after the brief unlocks.
- SQLite (Node built-in `node:sqlite`, prints an ExperimentalWarning) on one instance; sessions for Genie's chat history are in memory.

## Extra features
- **Safe Table (group orders):** add one dish, click "Share table", send the link. No dish containing any guest's allergen can be added, by chat, MCP or a guest. Shows a bill split. Tables are in memory and reset on restart. Anyone with the link can join.
- **Voice:** speak your request (Chrome or Edge) and have replies read aloud. Speech is never auto-sent.
- **Hinglish:** common phrases in the offline planner, e.g. "teekha khana 300 ke andar, bina moongphali".


## Evals
`npm run eval` runs the 40 official intents and writes `evals/RESULTS.md`. Last run, offline planner:

Intents: 40 | cart built: 18 | asked: 6 | declined: 16 | failed: 0
Constraint violations: 0 | avg tool calls: 2.2 | avg latency: 41.5 ms | mode: offline | offline fallbacks: 0 | LLM cost: $0 (rule-based)

A declined intent is not counted as success. Guardrail checks are in `test/checklist.test.js`.

## Data
`data/` holds the official twiggy_genie_v1 files, unchanged. Optional demo data (`extra_*.json`) loads with `npm run start:extra`; keep it off for graded tests.
