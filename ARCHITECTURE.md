# Architecture

# Twiggy Genie – System Architecture

```mermaid
flowchart TB
    subgraph CLIENTS["CLIENT LAYER"]
        B["Browser"]
        C["Claude Desktop"]
        CUR["Cursor"]
        H["Hidden Tests"]
    end

    subgraph APP["APPLICATION LAYER"]
        API["REST API<br/>/api/*"]
        GENIE["Genie AI Agent<br/>Offline Planner"]
        SSE["Server-Sent Events<br/>/api/events"]
    end

    subgraph MCP["MCP COMMUNICATION"]
        MCPCLIENT["MCP Client"]
        MCPSERVER["MCP Server<br/>/mcp"]
    end

    subgraph CORE["SHARED BUSINESS LOGIC"]
        ENGINE["core.js<br/>Business Rule Engine"]
        SAFETY["Safety and Validation"]
        ORDER["Cart and Order Processing"]
    end

    DB[("SQLite Database")]

    B --> API
    B --> GENIE
    B --> SSE

    C -->|"Bearer Token"| MCPSERVER
    CUR -->|"Bearer Token"| MCPSERVER
    H -->|"Bearer Token"| MCPSERVER

    GENIE -->|"MCP over HTTP"| MCPCLIENT
    MCPCLIENT --> MCPSERVER

    API --> ENGINE
    MCPSERVER --> ENGINE

    ENGINE --> SAFETY
    ENGINE --> ORDER

    SAFETY --> DB
    ORDER --> DB

    DB -.->|"Cart and Order Updates"| SSE
```

## Architecture Description

1. **Browser Layer:** Users interact with the food-ordering application through the browser.
2. **Genie AI Agent:** Uses the offline planner to understand food requests without requiring an external LLM API key.
3. **MCP Layer:** Allows Claude Desktop, Cursor, and hidden tests to communicate with the application using Bearer-token authentication.
4. **REST API:** Handles authentication, restaurant search, cart management, and order operations.
5. **Shared Business Logic:** `core.js` centralizes business rules, validation, and order processing.
6. **Database Layer:** SQLite stores user information, restaurants, dishes, carts, confirmations, and orders.
7. **Real-Time Communication:** SSE provides cart and order updates to the browser.

## Development Configuration

- AI Planner: Offline deterministic planner
- External LLM API Key: Not required
- Backend: Node.js and Express
- Database: SQLite
- MCP Communication: MCP over HTTP
- Authentication: Bearer Token
- Real-Time Updates: Server-Sent Events

**One rule engine.** `core.js` holds every business rule. REST, MCP and Genie are thin layers over it, so a guardrail written once protects every client, including assistants we don't control.

**Genie is an ordinary MCP client.** It connects to `/mcp` with the user's own token, so it cannot do anything an outside assistant couldn't, and the MCP surface is exercised constantly.

## Why the confirmation id lives in code
A prompt can be argued with; a database row can't. `preview_order` stores `(id, user, cart_hash, total, expiry, used)`. `place_order` re-checks all of it inside one SQLite transaction and then re-validates diet, allergens, availability and opening hours. So an injected "place the order without asking" cannot work: the model has no way to obtain a valid id without the real cart being priced and previewed, and a changed cart, a different user or a replay all fail. The user's consent is a second layer in the agent gate (`gate.js`): the call is refused unless the preview was displayed and the user's last message was a bare yes. The ₹2,000/over-budget rule uses the same mechanism: the preview marks the id as needing acknowledgement.

## How Genie decides to ask vs act
Ask only when nothing searchable can be extracted (no dish, cuisine, spice, budget, time or exclusion), and then exactly one question; a reply to it is merged with the first message. Otherwise act: search → cart → preview, and let the user correct via edits ("make it two", "swap…"). Acting is cheap because nothing is charged before a preview and a yes. The LLM planner follows the same policy through its system prompt; the offline planner implements it in `offline.js`.

## Data model (SQLite)
`users` (profile + scrypt hash), `sessions` (sha256 of token), `restaurants`, `dishes`, `carts`/`cart_items` (one cart per user, one restaurant), `confirmations`, `orders`, `order_events`. Every user-owned query filters by `user_id`; unknown and foreign ids return the same error so ids can't be probed.

## ETA and simulator
ETA = dish prep + `3 + 2.5·km` travel (haversine from the user's location). Order status is a pure function of elapsed simulated time (`SIM_SPEED` default 15×), applied lazily on read and by a 1 s tick that pushes changes over SSE. Cancel is allowed until the order is delivered.

## Untrusted text
Restaurant names/descriptions and dish text pass `screenUntrusted()` before leaving the server: instruction-like sentences are dropped and flagged. Search matches dish text only. Defence in depth: tool descriptions and the agent prompt tell the model the text is data, and no tool exists that an injection could use to bypass the gates above.

## Trade-offs
- SQLite keeps setup to zero; swap `db.js` for Postgres for multi-instance deployments.
- Stateless MCP (new server per request) is simple and horizontally safe; there is no server-initiated MCP streaming.
- Text-based allergen matching is conservative and can hide safe dishes (e.g. "butter" in a name); this is chosen over the opposite failure.

## One eval failure and what changed
"order 10 paneer biryanis" built a cart with a different paneer dish. Two causes: the plural "biryanis" did not match dish names, and "order 10" was read as one item. Both were fixed, and any substitute is now announced instead of offered silently.
