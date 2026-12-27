# Architecture

# Twiggy Genie – System Architecture

## 1. Overall System Architecture

```mermaid
flowchart TB

    subgraph CLIENTS["CLIENT LAYER"]
        B["Browser"]
        C["Claude Desktop"]
        CUR["Cursor"]
        H["Hidden Tests"]
    end

    subgraph APPLICATION["APPLICATION LAYER"]
        REST["REST API<br/>/api/*"]
        GENIE["Genie AI Agent<br/>/api/genie/chat"]
        SSE["Server-Sent Events<br/>/api/events"]
    end

    subgraph MCP_LAYER["MCP COMMUNICATION LAYER"]
        MCP_CLIENT["MCP Client<br/>User Bearer Token"]
        MCP_SERVER["MCP Server<br/>/mcp"]
    end

    subgraph AGENT["GENIE AGENT COMPONENTS"]
        PLANNER["AI Planner<br/>llm.js / offline.js"]
        GATE["Confirmation Gate<br/>gate.js"]
    end

    subgraph BUSINESS["SHARED BUSINESS LOGIC"]
        CORE["core.js<br/>Single Rule Engine"]
        SAFETY["Safety & Validation"]
        ORDER["Order Processing & Confirmation"]
    end

    subgraph DATABASE["DATABASE LAYER"]
        DB[("SQLite Database")]
        USERS["Users & Sessions"]
        MENU["Restaurants & Dishes"]
        CART["Carts & Cart Items"]
        CONFIRM["Order Confirmations"]
        ORDERS["Orders & Order Events"]
    end

    B --> REST
    B --> GENIE
    B --> SSE

    C -->|"Bearer Token"| MCP_SERVER
    CUR -->|"Bearer Token"| MCP_SERVER
    H -->|"Bearer Token"| MCP_SERVER

    GENIE --> PLANNER
    PLANNER --> MCP_CLIENT
    MCP_CLIENT -->|"MCP over HTTP"| MCP_SERVER
    MCP_CLIENT --> GATE
    GATE --> MCP_CLIENT

    REST --> CORE
    MCP_SERVER --> CORE

    CORE --> SAFETY
    CORE --> ORDER

    SAFETY --> DB
    ORDER --> DB

    DB --- USERS
    DB --- MENU
    DB --- CART
    DB --- CONFIRM
    DB --- ORDERS

    ORDERS -.->|"Order Updates"| SSE
    CART -.->|"Cart Updates"| SSE
```

## 2. Order Confirmation and Security Workflow

```mermaid
flowchart TD

    A["User Requests Food"] --> B["Search Restaurants & Dishes"]

    B --> C["Add Items to Cart"]

    C --> D["Preview Order"]

    D --> E["Generate Confirmation ID"]

    E --> F["Store User ID, Cart Hash, Total & Expiry"]

    F --> G["Display Order Preview"]

    G --> H{"User Explicitly Confirms?"}

    H -->|"No"| I["Modify or Clear Cart"]

    I --> D

    H -->|"Yes"| J["Agent Confirmation Gate"]

    J --> K["Validate Confirmation ID"]

    K --> L["Revalidate Cart & Safety Rules"]

    L --> M{"All Valid?"}

    M -->|"No"| N["Reject Order"]

    M -->|"Yes"| O["Execute SQLite Transaction"]

    O --> P["Create Order & Mark Confirmation as Used"]

    P --> Q["Return Order Details"]
```

## 3. Technology Stack

| Component | Technology |
|---|---|
| Frontend | HTML, CSS, JavaScript |
| Backend | Node.js |
| Database | SQLite |
| AI Agent | Genie AI |
| AI Integration | MCP |
| Communication | REST API, HTTP, SSE |
| Authentication | Bearer Token |
| Security | Confirmation Gate, Cart Hash Validation, Safety Checks |
| Deployment | Docker, Render |

## 4. Key Architecture Features

- **Shared Business Logic:** `core.js` provides common business rules for REST and MCP operations.
- **AI-Based Food Ordering:** Genie uses an AI planner and an offline planner to understand food requests.
- **MCP Integration:** Genie communicates with the MCP server through an MCP client using a Bearer token.
- **Order Security:** Orders require a valid preview and explicit user confirmation.
- **Cart Validation:** Cart hash, user identity, confirmation expiry, and replay checks protect the order process.
- **Database Management:** SQLite stores users, sessions, restaurants, dishes, carts, confirmations, and orders.
- **Real-Time Updates:** Server-Sent Events communicate cart and order updates to the browser.
- **Food Safety:** Diet, allergen, dish availability, and restaurant opening-hour checks are performed during order validation.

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

## A second eval finding: silent substitution
A sweep of unseen phrasings showed Genie quietly dropping or swapping items ("filter coffee" ignored, "butter naan" matched to a paneer dish). The safety gates were never at risk (nothing was ordered without a preview and a yes, and no allergen or diet rule was broken), but the user was misinformed. Fix: in a multi-item request a part with a word that is on no menu is left out and announced, quantities are read per item, and cuisine-only fallbacks say they are fallbacks.
