---
title: Connectors
description: Expose one vendor's API as tools, events and syncs that Apps, workflows and agents reach through a connection.
sidebar:
  order: 7
---

A connector exposes one vendor's API to Grasp. It declares the vendor's hosts, how accounts sign in, and the tools, events and syncs that callers reach through a connection. See the [Connector API reference](/reference/connector) and [Connector Formats API reference](/reference/connector-formats) for full type definitions.

A connector is separate from a Grasp App.

- **Grasp App (`@grasp-os/sdk/app`, `defineApp`).** Holds tables, server functions and Pages with no direct network access. It reaches external systems only through declared `binding.connector` bindings.
- **Connector (`@grasp-os/sdk/connector`, `defineConnector`).** Runs inside `connect`, declares a vendor's hosts and sign-in, and mediates every outbound request against those declarations and the caller's permissions.

## Choosing an approach

Prefer these options in order.

1. **The vendor's MCP server.** An admin can add the server by URL in Connectors, or a built-in connector can declare it with `defineConnector`. Grasp discovers tools from the server, keeps their names and classifies them with its tool rules. See [Vendor MCP servers](#vendor-mcp-servers).
2. **An OpenAPI-generated connector.** When the vendor publishes an OpenAPI 3.x or Swagger 2.0 spec, generate tools with `scripts/connectors/connector-openapi.ts` (or in Grasp chat from an uploaded spec for a client connector). See [Generating tools from OpenAPI](#generating-tools-from-openapi).
3. **Hand-written tools** on `@grasp-os/sdk/connector`, covered across the rest of this guide.

Each built-in connector lives in `packages/connectors/<id>/`. The entry point is `index.ts` for a vendor MCP server and `src/index.ts` for a connector with tools of its own, such as the Google Workspace and Microsoft 365 suites. Both OpenAPI-generated and hand-written release tools must follow [the mirror rule](#the-mirror-rule).

## Isolation, credentials and policy limits

### Runtime boundaries

Connect runs TypeScript handlers in isolated Workers. Each invocation carries its own permissions and reaches the vendor only through Connect's egress checks.

Customer code and most release connectors run in a fresh isolate for every tool call, event poll or sync read. Only the audited Google Workspace and Microsoft 365 release packages can reuse an isolate. Those isolates have no direct network access, and Connect starts a fresh isolate whenever a retained one is busy.

For a declarative `http.get` read with standard error handling (no custom `errors`, no schema `.default()` values, and within descriptor and manifest size limits), Connect can reuse a networkless Grasp runner that receives only the validated operation plan and a per-call request function without loading the connector's JavaScript. Any declarative `GET` outside those bounds runs on the connector's TypeScript execution path instead. Remote MCP connectors call the vendor's MCP server directly without running connector TypeScript. Every execution path enforces the same permission checks, egress allowlist, request limits and credential handling.

- **Stateless execution.** Stateful globals are never supported. Treat every tool call, event poll and sync read as stateless and never rely on in-memory state surviving across invocations.
- **Allowed imports.** Import only `@grasp-os/sdk/connector`, `@grasp-os/sdk/connector/formats` and the connector's own bundled modules. Dynamic runtime imports (`import()`) are refused.
- **Credential handling.** Connect injects credentials only on requests to declared credential hosts. It strips `Set-Cookie` and `Set-Cookie2` and redacts exact, bare and JSON-escaped credential copies from response headers. Vendor response bodies pass through unchanged. Before approving a connector, verify that the vendor never echoes credentials in response bodies or error messages.
- **Strict egress allowlist.** Every request goes through Connect's egress and must match a route declared by the active tool, event or sync on one of the connector's declared `hosts`. Any other host, method or path is refused before leaving.

### Release connectors vs client connectors

Built-in release connectors ship with Grasp and are reviewed with the platform. Organizations can also author custom client connectors inside Grasp. Builders write and propose a draft, an admin approves each version and code hash, and Connect runs client connectors only on Cloudflare deployments where isolate CPU limits are enforced.

| Capability | Release connector | Client connector (built in Grasp) |
| --- | --- | --- |
| Identity (`id`) | Directory name (for example `acme-billing`) | Must equal the assigned connector ID (`cc_<32 hex>`), and `provider` must match if set |
| Sign-in (`auth`) | `apiKey`, `oauth2`, `fields`, `login` | `apiKey` only and no `account.email` (shared connections only) |
| Hosts and network | Public hosts, templates, company network | Public internet hosts only (including redirect targets), no company network |
| `mcp` and `catalog` | Supported | Not permitted |
| `events` and `sync` | Supported (including `places`, `choices`, `brainItem`) | Not permitted |
| `mail` rules and `auth.oauth2.addresses` | Trusted by platform mail rules | Not permitted |
| Confirmation cards (`describe`, `describe.shows`) | Rendered from release manifest | Raw tool name and args only |
| OpenAPI (`openapi`) | Full generator flags | Chat generation uses the spec without `server` or `list` overrides |
| Size limits | Standard release packaging | Built bundle at most 1 MiB and manifest at most 512 KiB |

Admin-added URL MCP connectors are a third form. Connect builds them from the server URL without `catalog`, and they are the only connectors that accept `mcp.network: "company"`.

#### Updating a client connector

Edit the draft under its assigned connector ID (`cc_<32 hex>`) and check it before proposing the build. Core's compiler sandbox type-checks the source and builds from `connector.ts`. It leaves out the spec files `openapi.json` and `openapi.yaml`. Live connections keep using the approved version while you edit.

For a [generated draft](#generating-tools-from-openapi), import `hosts`, `base`, `openapi` and `tools` from `./tools.gen.ts` in `connector.ts`. Choose a header API key or bearer scheme with `scheme` when the spec offers several options. The generator prefers OAuth 2.0 when available, but client connectors accept only `auth.apiKey`. If the generator exports compatible header settings, import `signIn` and pass `auth.apiKey({ ...signIn, account: { url, id, name } })`. Otherwise supply the vendor's API key header and optional prefix explicitly.

Connect stores each proposed build as an immutable version with its bundle, SHA-256 hash and manifest. Retrying the same build as the original proposer returns the existing version, while a different proposer receives `connection.connector_version_exists` with that version's number.

An admin approves a specific version number and hash. Only one version is live at a time. Switching versions clears saved tool choices for removed tools. Withdrawing the live version stops the connector immediately until an admin explicitly selects another version.

## Defining a connector

Every `defineConnector` call requires a stable lowercase `id` and a display `name`. Never change `id` when renaming a connector because existing connections and permissions depend on it.

For a connector with its own tools, declare `hosts`, `auth` and `tools`. Optional top-level fields include `events`, `errors`, `openapi` and a `base` path prefix (such as `/v1`) that Connect prepends to route templates. The sign-in `provider` defaults to `id`. Set `provider` explicitly when a release connector shares another provider's connections, as `microsoft-365` does with `microsoft`.

### Catalog and logos

Every built-in connector requires a `catalog` entry that controls how people find it in Connectors. Omit `catalog` on client connectors built in Grasp.

- `category` sets the primary filter, such as `"Projects and tasks"`.
- `tags` optionally lists what people search for, such as `["Issue tracking", "Source control"]`. Take them from `CatalogTag` (`packages/shared/src/connect-names.ts`), and add one there only when no tag says it already.
- `products` optionally lists product names people search for, such as Outlook finding Microsoft 365.
- `region` is `"EU"` or `"US"` when the vendor hosts accounts in several regions and `mcp.url` serves only that one. People see it before they connect.

Store `logo.png` (up to 40 KiB) in the built-in connector's directory. Grasp ships it with the web app. A built-in connector without one shows the first letter of its name. For a vendor MCP server, logo lookup defaults to the public registrable domain of `mcp.url`. Set optional top-level `domain` to a bare brand domain (such as `"linear.app"`) when the brand differs from the MCP host. Grasp uses `domain` only to fetch the logo through Logo.dev. It grants no network access and does not affect sign-in.

For a URL-added MCP server, Connect fetches the logo server-side through Logo.dev when a key is configured, sending only the public registrable domain without tenant subdomains, paths or queries. Company-network servers and private domains are never sent to Logo.dev. If no logo is available, Connectors shows the first letter of the connector's name.

### Declaring API tools

The examples in this guide target a fictional vendor, Acme Billing (`api.acme-billing.test`).

```ts contacts.ts
import { http, page, tool, v } from "@grasp-os/sdk/connector";

export const Contact = v.object({
  id: v.string(),
  name: v.string(),
  title: v.string(),
});

export const list = tool({
  description: "Lists a customer's contacts, a page at a time",
  readOnly: true,
  reach: "company",
  resource: "customer",
  args: { customer: v.string().segment(), cursor: v.string().optional() },
  returns: page(Contact),
  handler: http.get("/customers/{customer}/contacts", {
    query: ["cursor"],
    items: "data",
    next: "next_cursor",
  }),
});

export const get = tool({
  description: "Gets one contact by ID",
  readOnly: true,
  reach: "company",
  args: { id: v.string().segment() },
  returns: Contact,
  handler: http.get("/contacts/{id}"),
});
```

```ts connector.ts
import { auth, defineConnector } from "@grasp-os/sdk/connector";

import { list, get } from "./contacts.ts";

const host = "api.acme-billing.test";

export default defineConnector({
  id: "acme-billing",
  name: "Acme Billing",
  catalog: { category: "Finance and accounting", tags: ["Accounting"] },
  hosts: [host],
  base: "/v1",
  auth: auth.apiKey({
    header: "x-api-key",
    account: {
      url: `https://${host}/v1/me`,
      id: "/account/id",
      name: "/account/name",
    },
  }),
  tools: [list, get],
});
```

### Registering tools

Register every tool explicitly in `tools` using either an array or an explicit name map.

- **Array form (`tools: [list, get]`).** `defineConnector` derives each tool's canonical name from its primary HTTP route and whether `returns` is paginated (`page(...)` or `countedPage(...)`). Above, `list` becomes `customers.contacts.list` and `get` becomes `contacts.get`.
- **Explicit name map (`tools: { ... }`).** Use a map for nonstandard vendor operation names, qualified second tools on one route (such as `files.own.list`), or lazy getters (`get "customers.contacts.list"() { return tool({ ... }); }`). Generated `tools.gen.ts` files use one getter per operation so invocations that load connector code avoid evaluating unrelated tools. Plain tool values and tools referenced directly by an event or sync evaluate at module load.

```ts tools-map.ts
import { auth, defineConnector, tool, v } from "@grasp-os/sdk/connector";

import { Contact } from "./contacts.ts";

const merge = tool({
  description: "Merges a duplicate contact into a primary contact",
  readOnly: false,
  reach: "company",
  resource: "customer",
  routes: ["POST /customers/{customer}/contacts/merge"],
  args: {
    customer: v.string().segment(),
    primary: v.string(),
    duplicate: v.string(),
  },
  returns: Contact,
  handler: async (ctx, args) =>
    await ctx.api.post("/customers/{customer}/contacts/merge", {
      path: { customer: args.customer },
      body: { primary: args.primary, duplicate: args.duplicate },
      returns: Contact,
    }),
});

export default defineConnector({
  id: "acme-billing",
  name: "Acme Billing",
  catalog: { category: "Finance and accounting", tags: ["Accounting"] },
  hosts: ["api.acme-billing.test"],
  base: "/v1",
  auth: auth.apiKey({
    header: "x-api-key",
    account: {
      url: "https://api.acme-billing.test/v1/me",
      id: "/account/id",
    },
  }),
  tools: {
    get "customers.contacts.merge.create"() {
      return merge;
    },
  },
});
```

For an event or sync, pass a typed tool reference (such as `action: list`) when the tool is registered directly, or its string name (such as `action: "customers.contacts.list"`) when registered as a lazy getter so registration avoids loading unrelated generated tools.

A tool's canonical name splits into its contract family and action. `customers.contacts.list` belongs to contract `acme-billing.customers.contacts@1` with action `list`, which App connector bindings reference (see [Using a connector](#using-a-connector)).

### Updating an existing connector

Keep registered tool names stable because grants, workflows, App bindings and saved tool choices reference them. Switch to array registration only when the derived names match the existing ones. For client connectors, [propose the updated draft](#updating-a-client-connector) under the same ID.

Release connectors (such as Google Workspace and Microsoft 365) use `(ctx, args)` for tools, events and syncs. Client connectors use the same `(ctx, args)` signature for tools and cannot declare events or syncs.

Auxiliary callbacks take `api` directly: write recovery `find(args, api, call)`, sign-in `addresses.handler(api)`, place listing `list({ cursor, deadline, requests }, api)` and content reads `read({ ids, args, deadline }, api)`.

Before publishing or proposing a new version, check every operation used by existing Apps and workflows. Preserve argument and result shapes, routes, resource bindings and access requirements, and review OAuth scopes and vendor behavior separately because matching schemas alone do not guarantee compatibility.

[Regenerate OpenAPI tools](#generating-tools-from-openapi) from the pinned spec using the same options. For a client draft, replace only `tools.gen.ts` with the regenerated output and check the draft again (creating a new connector from the spec assigns a new ID). The generator emits `http.get` for direct reads it can express without changing validation or response handling, and function handlers for everything else.

## Tools

`tool()` declares one vendor operation with these fields.

| Field | Purpose |
| --- | --- |
| `description` | Plain description for tool selection (at most 2,000 characters) |
| `args` | Strict `v` object schema (unknown arguments are rejected before execution) |
| `returns` | Object schema validated before leaving the isolate (invalid output fails the call without returning data) |
| `readOnly` | `true` for reads, `false` for writes |
| `reach` | Widest audience any call can reach (`"own"`, `"company"`, `"others"` or `"conversations"`) |
| `paid` | Optional `true` when each call incurs direct per-call vendor spend (see [Paid tools](#paid-tools)) |
| `routes` | Required for function handlers, omitted for declarative `http.get`. Entries are `"METHOD /path"` under `base`, or `"METHOD host/path"` with multiple hosts. At most one route may be a write (non-`GET`/`HEAD`). |
| `resource` | Optional string argument naming the target record (such as `"customer"` or `"mailbox"`). A single-record permission binds matching path parameters to the granted record. |
| `scopes` | OAuth scopes required by this tool, drawn from those declared in `auth` |
| `redirects` | Allowed one-hop `GET` redirect host patterns as `*.<host>` (single wildcard label), such as `{ "GET /customers/{customer}/files/{file}": ["*.storage.acme-billing.test"] }`. Egress follows one matching redirect without credentials and refuses all others. |
| `handler` | Declarative `http.get(...)` direct read or an `async (ctx, args) => ...` function |

Path parameters that fill a whole segment (`/deals/{id}`) must be typed in `args` as `v.string().segment()`, a number, or segment-safe literals or enums. Parameters embedded inside literal text (`/items('{id}')`) follow egress's looser segment rule and are checked by `ctx.api` before sending.

Type every known vendor field explicitly. Any free-form `v.json()` in a connector must carry an explanatory comment on the immediately preceding line, or the linter refuses it.

### Declarative GET vs TypeScript handler

Use `http.get(...)` for a direct single-request read, and use a TypeScript handler (`async (ctx, args) => ...` with `routes`) whenever a tool requires custom request or response logic.

| Need | Declarative `http.get(...)` | TypeScript handler (`async (ctx, args) => ...`) |
| --- | --- | --- |
| Single read-only `GET` returning JSON matching `returns` or cursor `page(Item)` | Recommended (omit `routes` and `redirects`) | Allowed, unnecessary |
| Writes (`POST`, `PUT`, `PATCH`), `HEAD` or multiple requests | Not supported | Required |
| Redirects (`redirects`), custom `headers` or file/byte responses (`answersFile`, `as: "bytes"`) | Not supported | Required |
| Enum or literal args, computed query values, `countedPage` or custom envelopes | Not supported | Required |
| Response reshaping, filtering, `ToolError` checks, `find` or `ctx.call.changed` | Not supported | Required |
| Execution path | Shared Grasp runner when eligible, otherwise connector TypeScript | Fresh isolate for customer code (only audited built-ins reuse isolates, see [Runtime boundaries](#runtime-boundaries)) |

### Declarative reads

For direct `GET` reads with no custom logic, pass `http.get(...)` as `handler` and omit `routes` and `redirects`.

- **Exact output.** `handler: http.get("/contacts/{id}")` with `returns: Contact` fetches the route, binds `{id}` from `args`, strips unknown vendor fields and validates the response against `returns`.
- **Paged list.** `handler: http.get("/customers/{customer}/contacts", { query: ["cursor"], items: "data", next: "next_cursor" })` with `returns: page(Contact)` forwards named query args and maps the vendor envelope into `{ items, next }` (requires `page(...)` with distinct `items` and `next` field names).

Every argument in `args` must bind to a path parameter or a `query` field.

- **Path parameters.** Required non-nullable strings or numbers. Use `v.string().segment()` for a whole path segment.
- **Resource IDs.** If `resource` is declared, it must match the authorized value unchanged (avoid transforms such as `trim()`).
- **Query fields.** Strings, numbers, booleans or arrays of those types (use a function handler for enum or literal arguments).

### Function handlers

When a tool writes, sends multiple requests, follows redirects, sets custom headers, reads files or bytes, handles vendor-specific errors or reshapes data, declare `routes` and write `handler: async (ctx, args) => ...`.

- `ctx.api` is the route-constrained HTTP client (`get`, `head`, `post`, `put`, `patch`).
- `ctx.call` provides call metadata (`key`, `stamp`, `confirmed`, `files`, `changed`).
- `args` holds the validated input arguments.

Reject calls that fail domain or permission checks by throwing `new ToolError(message, { code })` (for example `code: "access_denied"`, or `code: "invalid"` for validation `v` cannot express). Throwing `ToolError` before sending a write marks the call as failed with nothing performed. Any other thrown error fails a read or leaves a write's outcome unknown.

### Pagination

List tools return `page(Item)` (`{ items: Item[], next: string | null }`), where `next` is the cursor for the next page or `null` after the last page. When a vendor paginates by integer page number, or by an offset, return `countedPage(Item)` (`{ items: Item[], next: number | null }`).

For an offset, `next` is the offset after the page: the offset asked for plus the number of items the page holds. Always send the offset (0 for the first page) and a limit, and end the list (`next: null`) at a page that holds fewer items than the limit, or more, since a vendor that answers more than it was asked for didn't page as asked. The offset then only grows, so a walk of the pages never asks for one twice; a vendor that ignores the offset and answers full pages has a walk that doesn't end on its own, as a list counted by page number has. Bound the limit argument to the most the vendor documents (`v.number().integer().min(1).max(most)`) and the offset to whole numbers from 0.

### Classification and safety rules

`readOnly` and `reach` determine a tool's permission class, which admins turn on or off for the whole organization. `reach` values are `"own"` (caller alone), `"company"` (shared company data), `"others"` (external or other people, such as sending messages) and `"conversations"` (what other people said where the caller participated, such as chats or transcripts).

| `readOnly` | `reach` | Class | Default state |
| --- | --- | --- | --- |
| `true` | `own` | `read-own` | Enabled for everyone |
| `false` | `own` | `change-own` | Enabled for everyone |
| `true` | `company` | `read-company` | Off until enabled |
| `false` | `company` | `change-company` | Off until enabled |
| `true` | `conversations` | `read-others` | Off until enabled |
| `false` | `conversations` | `reach-others` | Off until enabled |
| `true` or `false` | `others` | `reach-others` | Off until enabled |
| Refused by rules | Any | `never` | Cannot be enabled |

These switches hold for Microsoft 365 and Google Workspace alone: a connection to any other connector that declares its tools starts with every read allowed but the paid ones, one to a vendor's own MCP server starts with none, and a tool nobody allowed never runs in a chat.

At build time, Grasp inspects each tool's name, arguments and route paths (both as written and lowercased, so `notes.sEnd` matches `send`) and refuses any connector that under-declares risk.

- **Read-only checks.** A `readOnly: true` tool may declare only `GET` and `HEAD` routes and must not use mutating or delivering verbs in its name or route path (`send_message` or `GET /api/chat.postMessage` is refused). `leave` is such a verb, except in a declared read of employees' leave, held to the same kind of rule as payment records below: its name and `GET` routes hold only `leave`, `leave-requests`, `leave-balances`, `leave-entitlements` or `leave-types`, and `employees` (`leave.list` on `GET /v1/employees/{id}/leave`).
- **Mandatory `reach: "others"`.** Required for tools with recipient or person arguments (`to`, `recipients`, `attendees`, `cc`, `email`, callback fields), writes named for delivery (`send`, `notify`, `reply`, `publish`), invitation responses (`events.accept`, `events.decline`), or creating user-facing items (comment, notification, announcement, post, reply, SMS, while tending existing items like `notifications.markRead` stays a normal change). Also required for writes with send or notify flags or enums (`sendNow`, `notifyAttendees`, `sendUpdates: ["all", "none"]`), writes targeting a channel, user, assignee, watcher, record owner ID (`owner_id`, `ownerIds`) or URL (except a mail tool's own mailbox `resource`, see [Mail](#mail)), any chat or mail write visible to others (`chat.createMessage`, `chat.react`, `messages.pin`), and write routes that deliver (`POST /me/sendMail`) or append to collections of messages, comments, replies, reactions or chat pins (`POST /repos/{owner}/{repo}/issues/{number}/comments`, `POST /chats/{chat}/messages`, `POST /docs/{doc}/comments:batchCreate`, `POST /chats/{chat}/messages/{message}/reactions`, `POST /chats/{chat}/pins`, ignoring trailing version or action modifiers like `/batch`, `_v2`, `/create`, `.add2`, `/new`). Single-item edits (`PATCH /messages/{message}`), read-only custom methods (`POST /messages:search`, `messages:batchGet`, never `getOrCreate` or `get:create`) and template collections (`/emailTemplates`, `/saved-replies`) are exempt.
- **Draft exception.** `mail.createDraft` may take `to` without `reach: "others"` unless an argument schema offers a send mode (via `enum`, `const`, `anyOf`, `oneOf`, `allOf`, `$ref`, `items`, `prefixItems` or `patternProperties`) or the path delivers (`createReply` is allowed for `create_reply_draft`, `reply` is not). Sorting writes (`mail.label`) keep their declared reach.
- **Always refused (`never`).** Deleting (`DELETE` routes are forbidden), sharing and permission changes, mail forwarding and rules, settings, and payments (including invoices, refunds, purchases, subscriptions and transfers). One exception: a tool you declare here may read payments, invoices (also `salesinvoices` and `purchaseinvoices`) with their lines and approvals, and sales and purchase orders with their lines, receipt lines and invoice matching. It needs `readOnly: true`, a `reach` other than `others`, and only `GET` or `HEAD` routes to those collections (`GET /v1/invoices/{id}`, `GET /purchaseorderreceiptlines`, `GET /purchaseorderinvoicematching`), maybe with `lines` or `approvals` after them (`GET /v1/invoices/{id}/lines`), or with `customers`, `suppliers` or `vendors` beside them (`GET /customers/{customer}/invoices`). `api` and a version may come first. A collection's one parameter may also follow the word `id` (`GET /salesinvoices/id/{id}`). Name it as its route is (`invoices.list`, `salesinvoices.id.get`). Any other word, `id` anywhere else or without one parameter after it, two parameters in a row (`/invoices/{id}/{action}`) or text beside a parameter (`/invoices/{id}:pay`) keeps it refused. A vendor's own MCP server gets no exception: Grasp has only the vendor's word for what its tools do, so it refuses a tool there that names an invoice or a payment, a read too.
- **Dynamic dispatch guard.** At call time, Connect inspects any top-level argument named `action`, `operation`, `op`, `command`, `method`, `verb`, `tool` or `function` (ignoring case, `_` and `-`) when its value or list item is a plain token without spaces, paths or URLs. Values matching a `never` word (`{ action: "delete_user_permission" }`, `{ method: "DELETE" }`, `{ operation: "filter" }`, `{ op: "clear" }`, `{ op: "reset" }`) are refused while safe values (`{ action: "list" }`) remain callable.

### Paid tools

Mark tools that incur per-call vendor charges with `paid: true`.

```ts people.ts
import { page, tool, v } from "@grasp-os/sdk/connector";

const Person = v.object({ id: v.string(), name: v.string() });

export const search = tool({
  description: "Searches people, billed by the search",
  readOnly: true,
  paid: true,
  reach: "company",
  routes: ["GET /people"],
  args: { query: v.string() },
  returns: page(Person),
  handler: async (ctx, args) => {
    const { items } = await ctx.api.get("/people", {
      query: { query: args.query },
      returns: v.object({ items: v.array(Person) }),
    });
    return { items, next: null };
  },
});
```

A paid tool keeps its permission class and `readOnly` flag while enforcing four extra guardrails.

- In chat, every call is held for explicit confirmation with a cost notice, and confirming one call never approves others.
- User tool permissions allow only off or ask-each-time (never auto-allow). Bulk-enabling reads skips paid tools, new connections leave them off, and previously allowed reads are refused until re-enabled as ask-each-time.
- Paid tools cannot back `event`s or `sync`s (refused at build time) and are never called or suggested by Home.
- Calls from Apps or workflows run without interactive holds once an admin approves the binding permission.

## The mirror rule

Connect's build enforces vendor mirroring on every release connector that declares its own tools (hand-written or OpenAPI-generated). MCP server connectors keep their server's tool names and are exempt.

- **One tool per operation.** Each tool has one primary route, namely its single write route if it has one or its first declared read route otherwise. Any additional routes must be `GET` routes (for pre-write checks or `find`).
- **Canonical naming from the route.** The family joins the route's literal path segments with dots (excluding `base` and version segments such as `v1`). A trailing `.json` is omitted from the name while staying in the route, so `GET /customers/{customer}.json` becomes `customers.get`. The action comes from method and return shape, where `GET` on a collection returning `page(...)` or `countedPage(...)` is `list`, `GET` on an item ending in a path parameter is `get`, `POST` on a collection is `create`, and `PATCH` or `PUT` on an item is `update` (for example `PATCH /customers/{customer}/contacts/{contact}` becomes `customers.contacts.update`).
- **Nonstandard operations.** When method and path do not imply a standard action (such as `PUT /customers/{customer}/notes`) or cannot be named mechanically, assign the vendor's operation name through an explicit `tools` map. When vendor operation metadata (`openapi` or `operations.json`) identifies the trailing literal of a `POST` or list route as the operation name, that literal becomes the action (`POST /customers/{customer}/contacts/merge` with vendor name `contacts.merge` becomes `customers.contacts.merge`, or `customers.contacts.merge.create` without metadata).
- **Qualified second tool on one route.** Permitted only when one route serves distinct classes or scopes (such as `files.own.list` beside `files.list`). The single qualifier sits directly before `list`, `get`, `create` or `update`, cannot be a standard action or version segment, and cannot lower the tool's ruled class (`events.draft.create` taking attendees beside `events.create` is refused). OpenAPI-backed connectors always map one tool per operation.
- **Vendor names file.** Hand-written connectors may keep `operations.json` beside their entry, generated via `node scripts/connectors/connector-operations.ts <connector entry> [<spec URL>...]`. It must name only the routes its tools derive from.
- **Vendor vocabulary and narrowing only.** Keep the vendor's argument and field names (except lists always return `page(item)` or `countedPage(item)`). A tool may narrow an operation (fewer args, fixed parameter values, fewer output fields, pre-write reads) without renaming or reshaping fields. When `openapi` is declared, every route must exist in the spec and is checked field by field.
- **No `DELETE` routes.** Never declare `DELETE` routes.

## HTTP client and error mapping

`ctx.api` exposes `get`, `head`, `post`, `put` and `patch`. Each call targets a route string exactly as declared (`ctx.api.get("/customers/{customer}/contacts", { path, query, headers, body, contentType, returns, as })`).

- **Path and query.** `{name}` parameters come from `path` (validated against egress segment rules before sending), and `undefined` or `null` values in `query` are omitted. Undeclared routes fail before anything leaves.
- **Body and content type.** `body` serializes as JSON by default. Set `contentType` (an RFC 9110 media type such as `"text/markdown"`) to send a raw `string` or `Uint8Array` body. Sending bytes always requires `contentType`.
- **Response parsing.** With `returns`, JSON responses are validated and unknown vendor fields are stripped. Without `returns`, the result is `unknown` (parsed JSON or text). With `as: "bytes"` (and no `returns`), the result is a `Uint8Array` with a 10 MiB limit on the vendor response. The separate limit on a native connector’s response to Grasp is 16 MiB.
- **Custom headers.** `headers` accepts lowercase header names and visible ASCII plus space values (such as `if-match` or `prefer`). Headers controlled by egress, routing or the body are refused, covering `authorization`, `proxy-authorization`, `cookie`, `host`, `connection`, `content-length`, `content-type`, `transfer-encoding`, `te`, `upgrade`, `forwarded`, `x-forwarded-*`, `x-http-method-override`, `x-http-method`, `x-method-override`, `x-original-url`, `x-rewrite-url` and `grasp-egress`.

**Single-write rule.** A call may send at most one write request, and it must be the last request. Starting a write while another request is in flight, or sending any request after a write, is refused by both `ctx.api` and Connect's egress (including direct `fetch`). Once a write leaves, answering early, sending another request, or claiming nothing happened without a vendor `429` or `403` refusal marks the call's outcome unknown. Requests blocked before a write fail as not performed so callers can safely retry.

**Vendor error mapping.** By default, Connect reads error codes from `{ error: { code } }` or `{ code }` and maps `400` and `422` to `invalid`, `429` to `throttled`, `401` and `403` to `access_denied`, `404` to `not_found`, and `410` to `gone`. Override per vendor via `errors` on `defineConnector`.

- `code(body)` extracts the vendor error code string.
- `invalid` lists HTTP status codes meaning invalid input.
- `isThrottled(status, code)` identifies non-`429` rate limits.
- `isServiceOff(status, code)` maps `401` or `403` to `service_off` (API disabled for Grasp's app, resolved by Grasp support with no reconnect prompt).
- `isOrgBlocked(status, code)` maps `401` or `403` to `org_blocked` (disabled by the company's vendor admin, such as `domainPolicy`, with no reconnect prompt).

Grasp attaches no automatic recovery behavior to `410` (`gone`) because a vendor may mean either a deleted item or an expired sync token. Sync handlers inspect `codeOf(error) === "gone"` (or `error.reason`) and throw `restart` when appropriate. A `410` matched by `invalid` or `isThrottled` keeps that classification instead.

## Recoverable writes, provenance and audit

### Write recovery

When a write's response is lost (timeout or dropped connection), its outcome is unknown and Connect never retries it by default. Declare recovery with one of two mutually exclusive options.

- `repeatable: true` declares that resending the write is safe (idempotent state update, or vendor deduplicates on `ctx.call.key`) so Connect may retry it.
- `find: async (args, api, call) => ...` runs a read-only lookup instead of resending the write. `find` keeps the `(args, api, call)` signature, where `api` allows only the tool's read routes and `call.key` is the non-null effect key. Tag the write with `ctx.call.key` in `handler`, and return the handler's normal output from `find` if the effect exists, or `null` only when it certainly did not occur.

```ts write-tools.ts
import { tool, v } from "@grasp-os/sdk/connector";

const Contact = v.object({
  id: v.string(),
  name: v.string(),
  title: v.string(),
});

/** Sets a contact's title so sending it twice changes nothing. */
export const update = tool({
  description: "Sets the title of a customer's contact",
  readOnly: false,
  reach: "company",
  resource: "customer",
  routes: ["PATCH /customers/{customer}/contacts/{contact}"],
  args: {
    customer: v.string().segment(),
    contact: v.string().segment(),
    title: v.string(),
  },
  returns: Contact,
  repeatable: true,
  handler: async (ctx, args) =>
    await ctx.api.patch("/customers/{customer}/contacts/{contact}", {
      path: { customer: args.customer, contact: args.contact },
      body: { title: args.title },
      returns: Contact,
    }),
});

/** Adds a contact tagged with the call's key so connect can find it. */
export const create = tool({
  description: "Adds a contact to a customer",
  readOnly: false,
  reach: "company",
  resource: "customer",
  routes: [
    "GET /customers/{customer}/contacts",
    "POST /customers/{customer}/contacts",
  ],
  args: { customer: v.string().segment(), name: v.string().min(1) },
  returns: Contact,
  handler: async (ctx, args) =>
    await ctx.api.post("/customers/{customer}/contacts", {
      path: { customer: args.customer },
      body: { name: args.name, tag: ctx.call.key },
      returns: Contact,
    }),
  find: async ({ customer }, api, call) => {
    const { data } = await api.get("/customers/{customer}/contacts", {
      path: { customer },
      query: { tag: call.key },
      returns: v.object({ data: v.array(Contact) }),
    });
    return data[0] ?? null;
  },
});
```

With `tools: [list, get, update, create]`, `update` and `create` derive `customers.contacts.update` and `customers.contacts.create`.

### Provenance and audit diffs

- **Read provenance.** Connect extracts record IDs automatically from read outputs, reading each element's `id` in `items` for lists or the top-level string or finite number `id` for single-record reads. Return records unwrapped rather than inside vendor envelopes (`{ success, data: { id } }`). Writes record no read provenance.
- **`answersItem: true` and `idField`.** Mark single-item reads (messages, pages) with `answersItem: true` so missing IDs fail the call and core can track personal reads as Brain sources. When the vendor names the top-level string ID field something other than `id` (such as `spreadsheetId`), set `idField: "spreadsheetId"`.
- **Write audit diffs.** Call `ctx.call.changed({ before, after })` at most once during a write handler to record before and after values (at most 256 KiB JSON). Calling it twice, exceeding 256 KiB, or returning invalid output after a write leaves the call's outcome unknown.

## Confirmation cards

Write tools can declare `describe` (`title` and `fields`) to format the confirmation card shown when a call is held for approval. Values render verbatim from `args`, and the card warns the user if any argument is omitted from `fields`, so list every argument that affects the write. `ctx.call.confirmed` reports whether a person confirmed the call on a card. Connect renders `describe` and `describe.shows` only for release connectors from the release's own manifest copy.

```ts notes-tools.ts
import { tool, v } from "@grasp-os/sdk/connector";

/** Replaces a note on a customer unless someone changed it since. */
export const updateNote = tool({
  description: "Replaces a note on a customer",
  readOnly: false,
  reach: "company",
  resource: "customer",
  routes: ["PUT /customers/{customer}/notes/{note}"],
  args: {
    customer: v.string().segment(),
    note: v.string().segment(),
    text: v.string(),
    etag: v.string(),
  },
  describe: {
    title: "Replace a note on a customer",
    fields: [
      { label: "Customer", arg: "customer" },
      { label: "Note", arg: "note" },
      { label: "Text", arg: "text" },
      { label: "Version", arg: "etag" },
    ],
  },
  returns: v.object({ id: v.string(), etag: v.string() }),
  handler: async (ctx, args) => {
    const answer = await ctx.api.put("/customers/{customer}/notes/{note}", {
      path: { customer: args.customer, note: args.note },
      headers: { "if-match": args.etag },
      body: args.text,
      contentType: "text/markdown",
      returns: v.object({ etag: v.string(), previous: v.string() }),
    });
    ctx.call.changed({ before: answer.previous, after: args.text });
    return { id: args.note, etag: answer.etag };
  },
});
```

For writes that create an email, calendar event or task, add `describe.shows` with property-name paths from `args` to render a structured preview card. Lists along a path are traversed only for address fields, never single values, and paths that cannot yield text fail the build. Malformed runtime values (invalid dates, empty recipients or mismatched event time zones) fall back to plain field rows.

- `kind: "email"` takes `to`, `subject` and `body`, plus optional `cc` and `bcc`.
- `kind: "event"` takes `title`, `start` and `end`, plus optional `startDay`, `endDay`, `startTimeZone`, `endTimeZone`, `attendees`, `location` and `notes`. Both ends must be dates (`YYYY-MM-DD`, or via `startDay` and `endDay`) or both times (wall-clock `YYYY-MM-DDTHH:MM[:SS[.fff]]` or RFC 3339 with offset) in matching zones and offsets.
- `kind: "task"` takes `title`, plus optional `due` and `notes`.

```ts mail-tools.ts
import { tool, v } from "@grasp-os/sdk/connector";

const recipients = v.array(
  v.object({ emailAddress: v.object({ address: v.string() }) })
);

/** Sends a message from the person's own mailbox. */
export const sendMail = tool({
  description: "Sends a message",
  readOnly: false,
  reach: "others",
  routes: ["POST /v1/me/sendMail"],
  args: {
    message: v.object({
      subject: v.string(),
      body: v.object({ content: v.string() }),
      toRecipients: recipients,
      ccRecipients: recipients.optional(),
    }),
  },
  describe: {
    title: "Send an email",
    fields: [{ label: "Message", arg: "message" }],
    shows: {
      kind: "email",
      to: ["message", "toRecipients", "emailAddress", "address"],
      cc: ["message", "ccRecipients", "emailAddress", "address"],
      subject: ["message", "subject"],
      body: ["message", "body", "content"],
    },
  },
  returns: v.object({ sent: v.boolean() }),
  handler: async (ctx, args) => {
    await ctx.api.post("/v1/me/sendMail", { body: { message: args.message } });
    return { sent: true };
  },
});
```

## Files and standard formats

- **Returning files (`answersFile: true`).** Declare `as: v.enum(["text", "base64"])` in `args` and return `{ name, contentType, encoding, content }` via `contentAs(bytes, args.as)` (throws `ToolError` with `too_large` above 4 MiB of raw bytes or 8 MiB of JSON-escaped text). Call `checkReadable(size)` to reject oversized files before downloading, and use `fromBase64` and `toBase64` when vendors wrap file bytes in JSON. Workflows can store the result directly as a run file.
- **Accepting files (`takesFiles: true`).** Use the SDK's `attachments` schema as `args.attachments` (names, types, sizes, SHA-256 digests). Connect verifies every file's size and digest before calling the handler, and `attachedFiles(args.attachments, ctx.call)` returns the verified bytes.

```ts file-tools.ts
import {
  attachedFiles,
  attachments,
  contentAs,
  tool,
  ToolError,
  v,
} from "@grasp-os/sdk/connector";

/** Reads a file on a customer served from vendor storage. */
export const getFile = tool({
  description: "Reads a file on a customer",
  readOnly: true,
  reach: "company",
  answersFile: true,
  routes: ["GET /customers/{customer}/files/{file}"],
  redirects: {
    "GET /customers/{customer}/files/{file}": ["*.storage.acme-billing.test"],
  },
  args: {
    customer: v.string().segment(),
    file: v.string().segment(),
    as: v.enum(["text", "base64"]),
  },
  returns: v.object({
    name: v.string(),
    contentType: v.string(),
    encoding: v.enum(["text", "base64"]),
    content: v.string(),
  }),
  handler: async (ctx, args) => {
    const bytes = await ctx.api.get("/customers/{customer}/files/{file}", {
      path: { customer: args.customer, file: args.file },
      as: "bytes",
    });
    return {
      name: `${args.file}.bin`,
      contentType: "application/octet-stream",
      ...contentAs(bytes, args.as),
    };
  },
});

/** Puts one file on a customer under the file's ID. */
export const updateFile = tool({
  description: "Puts a file on a customer",
  readOnly: false,
  reach: "company",
  takesFiles: true,
  routes: ["PUT /customers/{customer}/files/{file}"],
  args: {
    customer: v.string().segment(),
    file: v.string().segment(),
    attachments,
  },
  describe: {
    title: "Put a file on a customer",
    fields: [
      { label: "Customer", arg: "customer" },
      { label: "File", arg: "file" },
      { label: "Content", arg: "attachments" },
    ],
  },
  returns: v.object({ id: v.string() }),
  handler: async (ctx, args) => {
    const [attached, ...more] = attachedFiles(args.attachments, ctx.call);
    if (attached === undefined || more.length > 0) {
      throw new ToolError("Put exactly one file", { code: "invalid" });
    }
    return await ctx.api.put("/customers/{customer}/files/{file}", {
      path: { customer: args.customer, file: args.file },
      query: { name: attached.name },
      body: attached.bytes,
      contentType: attached.type,
      returns: v.object({ id: v.string() }),
    });
  },
});
```

### Standard formats

Always parse or serialize HTML, XML, ZIP archives, MIME messages and mail address headers with `@grasp-os/sdk/connector/formats` rather than hand-rolled parsers. It ships as a separate entrypoint so only connectors that import it bundle its parsers (importing it includes all of them). See the [Connector Formats API reference](/reference/connector-formats).

- `readHtml(html)` runs a spec-compliant browser HTML parser (`htmlNamespace` distinguishes HTML from SVG and MathML). Nesting over 512 or element/attribute amplification past input length fails with `ToolError` (`too_large`).
- `readXml(xml, { open, close, text })` runs a strict XML 1.0 and namespaces event parser. Malformed XML or DTDs fail with `invalid`, and nesting over 128 fails with `too_large`.
- `unzip(bytes, wanted)` extracts requested entries by `name` and declared unzipped `size` up to 32 MiB combined (`too_large`, while non-ZIP input fails with `invalid`). Inflation CPU usage stays bounded by the isolate CPU limit.
- `zip(files)` writes deterministic ZIP bytes.
- `mimeMessage(message)` builds RFC 5322 message bytes with text or HTML body and optional `attachedFiles`. Validate addresses with `v.string().email()`, pass `ctx.call.stamp`, and check threading IDs with `isMessageId(value)` before setting `inReplyTo` or `references`.
- `mailboxOf(header)` returns one RFC 5322 mailbox or `null` for a group, list or invalid header.
- `addressesOf(header)` parses RFC 5322 address headers strictly, including obsolete forms and groups. It decodes encoded words, preserves address case and returns `[]` on invalid headers or `undisclosed-recipients:;`.

## Mail

Release connectors that touch email declare `mail` on each mail tool. Client connectors cannot declare `mail`.

- `mail: true` marks tools that read email or sort and modify a mailbox without mailing anyone.
- `mail: { recipients: [...] }` marks tools that send or draft email, naming the arguments holding recipient addresses (directly or inside objects).

A mail tool's `resource` is its mailbox argument, whatever the vendor calls it. Platform mail rules enforce four guarantees.

- Chat agents reach only the connection's own mailbox or an admin-configured shared mailbox addressed by email. Aliases such as `me` are refused with `connect.mailbox_not_address`.
- Sorting writes (`mail: true`) do not automatically escalate to `reach: "others"` unless a route path delivers.
- Confirmation cards for writes flag when the chat turn read mail from outside the company.
- Core records workflow-sent mail and its recipients. When `ctx.call.stamp` is non-null, mail tools must attach it to the outgoing message or draft as the `stampHeader` header so watched mailboxes recognize run-sent mail.

## Authentication

Connect runs sign-in and stores all credentials outside connector code. Four schemes are available under `auth`.

- `auth.apiKey({ header, prefix?, hosts?, account, ownReader? })` sends a pasted key in `header` after an optional `prefix` (such as `"Bearer "`).
- `auth.oauth2({ authorizeUrl, tokenUrl, revokeUrl?, revokeByHand?, scopes, hosts?, account | idToken, ... })` runs OAuth 2.0 authorization code with PKCE and refresh. Deployment environment config holds Grasp's OAuth client ID and secret by `provider` name, never in connector source. Without `revokeUrl`, disconnecting deletes tokens only. `revokeByHand` links admins to the vendor's connected-apps page when revocation fails.
- `auth.fields({ fields, account, headers, check, hosts? })` handles shared admin connections sending multiple user-supplied fields in headers (see [Multi-field header sign-in](#multi-field-header-sign-in)).
- `auth.login({ fields, account, request, token, expiresIn?, hosts? })` handles shared admin connections exchanging credentials for a session token or cookie (see [Session logins](#session-logins)).

```ts oauth.ts
import { auth } from "@grasp-os/sdk/connector";

export const billingSignIn = auth.oauth2({
  authorizeUrl: "https://acme-billing.test/oauth/authorize",
  tokenUrl: "https://acme-billing.test/oauth/token",
  revokeUrl: "https://acme-billing.test/oauth/revoke",
  scopes: {
    "contacts:read": "Read contacts",
    "contacts:write": "Add and change contacts",
  },
  account: {
    url: "https://api.acme-billing.test/v1/me",
    id: "/id",
    email: "/email",
  },
});
```

`account` configures a `GET` request to a credential host using the new token or key, plus JSON Pointers to the account's stable `id` and optional `name` and `email`. A vendor-vouched `email` enables personal connections. Without it, connections are shared and admin-only.

### Credential hosts and response scrubbing

When a connector declares multiple `hosts`, `auth` must list `hosts` with the subset that receives credentials (including the `account` lookup host). Requests to other declared hosts and redirect targets go without credentials.

```ts hosts.ts
import { auth } from "@grasp-os/sdk/connector";

// Connector hosts: ["api.acme-billing.test", "files.acme-billing.test"].
// Downloads from files.acme-billing.test go without the API key.
export const billingKey = auth.apiKey({
  header: "x-api-key",
  hosts: ["api.acme-billing.test"],
  account: { url: "https://api.acme-billing.test/v1/me", id: "/account/id" },
});
```

Rate limits from a credential host or a route's redirect target pause the connection for all callers. Rate limits from non-credential hosts fail the call as `unavailable` without pausing the connection. Before connector code sees a response, Connect strips `Set-Cookie` and `Set-Cookie2` and scrubs exact, bare and JSON-escaped credential copies from response headers (never response bodies).

### Per-connection host templates

Use host templates in `hosts` when each connection targets a different vendor subdomain or server.

- `{name}.<host>` matches a single DNS label before a fixed suffix, such as `{company}.acme-billing.test`.
- `{name}` matches a whole host (such as an on-prem server) and is supported only with `auth.apiKey`, `auth.fields` or `auth.login` on shared admin connections.

Connector code never sees the concrete host. Routes reference the template, Connect substitutes it on egress, and raw `fetch` uses `.invalid` placeholders (`company.acme-billing.test.invalid`, `host.invalid`). Resolved hosts are sealed with the credential, so moving to another host requires a separate connection.

- For `apiKey`, `fields` and `login`, the admin enters a bare lowercase DNS hostname (punycode `xn--` for IDNs) in the Connectors form. IPs, schemes, ports, paths, non-matching suffixes, private networks, cloud metadata addresses, address-carrying wildcard DNS and Grasp's own hosts are refused at connect time and re-checked on every request.
- For `oauth2`, `hostsFrom` maps each template to a JSON Pointer in the token response (pointing to a host or HTTPS origin), and account verification must use `account` lookup rather than `idToken`.

```ts company.ts
import { auth } from "@grasp-os/sdk/connector";

// Connector hosts: ["{company}.acme-billing.test"]
export const companySignIn = auth.oauth2({
  authorizeUrl: "https://acme-billing.test/oauth/authorize",
  tokenUrl: "https://acme-billing.test/oauth/token",
  scopes: { "contacts:read": "Read contacts" },
  hostsFrom: { "{company}.acme-billing.test": "/api_domain" },
  account: {
    url: "https://{company}.acme-billing.test/v1/me",
    id: "/id",
    email: "/email",
  },
});
```

### Multi-field header sign-in

`auth.fields` collects multiple plain `v.string()` inputs for shared admin connections (such as HTTP Basic or key plus secret plus account number) and injects them into headers on egress.

```ts fields.ts
import { auth, v } from "@grasp-os/sdk/connector";

// Connector hosts: ["{company}.acme-billing.test"]
export const billingFields = auth.fields({
  fields: {
    administration: v.string(),
    key: v.string(),
    secret: v.string(),
  },
  account: "administration",
  headers: {
    authorization: { prefix: "Basic ", base64: "{key}:{secret}" },
    "x-administration": "{administration}",
    "user-agent": "Grasp (joingrasp.com)",
  },
  check: {
    url: "https://{company}.acme-billing.test/v1/administrations",
    holds: "/data/0/id",
  },
});
```

- `account` names the non-secret identifier field shown in the UI, while all other fields are stored as secrets.
- `headers` accepts up to 16 lowercase header names with the same forbidden routing/body header rules as `auth.apiKey.header`. Each value is a whole-field placeholder (`"{administration}"`), a brace-free constant, or `{ prefix?, base64 }` (UTF-8 base64 after `prefix`). Every declared field must appear in at least one header, and fields are never interpolated as plain text. Direct header fields and `account` accept visible ASCII with internal spaces only, while base64-only fields accept arbitrary text.
- `check` runs one `GET` on a credential host when connecting and keeps the connection only if the JSON response contains a string or number at `holds`.

### Session logins

`auth.login` exchanges admin-supplied plain `v.string()` fields for a session token or cookie on shared connections, re-authenticating automatically when sessions expire.

```ts login.ts
import { auth, v } from "@grasp-os/sdk/connector";

// Connector hosts: ["erp.example"]
export const erpLogin = auth.login({
  fields: { userName: v.string(), password: v.string() },
  account: "userName",
  request: {
    url: "https://erp.example/api/auth/login",
    json: { userName: "{userName}", password: "{password}" },
  },
  token: { from: "/token", header: "authorization", prefix: "Bearer " },
  expiresIn: "/expires_in",
});
```

- `request` sends an HTTPS `POST` (no query string) to a credential host with a `json` or `form` body. Every field must appear as a whole-value placeholder (`"{password}"`) or constant, never string-spliced.
- `token` extracts `{ from, header, prefix? }` via JSON Pointer or `{ cookie }` (extracting that cookie name only and ignoring `Domain`, `Path` and all other cookies).
- `expiresIn` is an optional JSON Pointer to lifetime in seconds (falling back to JWT `exp`, else one day, always clamped between two minutes and one day).
- **Failure and retry rules.** A `400`, `401` or `403` login deletes stored fields and marks the connection as needing sign-in. A `5xx`, `408` or network failure keeps fields and pauses for one minute (or `retry-after`, up to one hour). Any other non-session response (`2xx` without token, redirect, `404`, `422`, `429`) pauses from one minute up to one hour based on elapsed time since expiry or last good login. On a `401` during an API call, Connect re-logs in once (at most once every two minutes), replays `GET` and `HEAD` requests, and returns `401` to write callers without replaying the write.
- Release connectors using `auth.login` or `auth.fields` render one form input per field (labelled with the untranslated field name, `account` visible and others masked) and may connect over the company network.

### Suite OAuth

For multi-tenant suites whose accounts belong to an organization's tenant (`microsoft` Entra GUID or `google` hosted domain), `auth.oauth2` supports tenant pinning and suite-level options.

- `tenant` is `"guid"` or `"domain"`. Connect substitutes lowercase `{tenant}` in endpoint paths (never hosts), `params` and `idToken` issuer or claims.
- `refusedTenants` lists lowercase tenant values rejected outright, such as consumer or personal account tenants.
- `params` sets extra authorization query parameters without overriding redirect URI, state, PKCE, client, scopes or response mode.
- `idToken` (an alternative to `account`) reads account identity from the OpenID ID token, verifying exact `issuer`, `claims` (case-insensitive or `true`), `sameIssuer` (absent or equal to `issuer`), `subject`, `name`, `email` and optional `userinfo` re-verification on token renewal.
- `rights` maps scopes to `signIn` (always requested), tool `classes`, acyclic transitive `implied` scopes and `sharedMailbox` (`reach` requires `reach-others`). Requires an RFC 6749 §3.3 scope list in token responses, and enabling a new class prompts affected connections to reconnect.
- `scopePrefix`, `scopeAliases` (for `openid`, `profile`, `email`, `offline_access`), `renewalRequires` (subset of `signIn` when `rights` is set) and `grant: "account"` (avoids revoking old tokens while the same account holds a live grant).
- `extraGrants` (release connectors only) adds separate read-only admin connections (`directory`, `documents`) with dedicated deployment OAuth clients, exact `scopes`, `requires`, and optional `anyTenant` (`at`, `claim`, `params`) on `directory`.
- `ownReader` (`"address"` or `"subject"`) specifies how the signed-in account appears in Brain item `readers` (required for `brainItem` syncs, also supported on `auth.apiKey`).
- `addresses` (release mail connectors only) takes `{ routes, handler: async (api) => ({ receives, sends }) }` (direct `api` parameter) and runs on connect to record vendor-verified addresses (at most 64 KiB per response and 10 seconds total, keeping previous addresses on failure).

```ts suite.ts
import { auth } from "@grasp-os/sdk/connector";

export const suiteSignIn = auth.oauth2({
  authorizeUrl: "https://login.suite.example/{tenant}/oauth2/authorize",
  tokenUrl: "https://login.suite.example/{tenant}/oauth2/token",
  revokeUrl: "https://login.suite.example/oauth2/revoke",
  scopes: {
    openid: "Sign you in",
    email: "Read your address",
    offline_access: "Stay signed in",
    "Mail.Read": "Read your mail",
    "Mail.ReadWrite": "Change your mail",
    "Mail.Send": "Send mail as you",
  },
  params: { prompt: "select_account" },
  tenant: "guid",
  idToken: {
    issuer: "https://login.suite.example/{tenant}/v2.0",
    subject: "oid",
    name: ["preferred_username"],
    email: ["email", "preferred_username"],
    claims: { tid: "{tenant}" },
    sameIssuer: ["idp"],
  },
  rights: {
    signIn: ["openid", "email", "offline_access"],
    classes: {
      "read-own": ["Mail.Read"],
      "change-own": ["Mail.ReadWrite"],
      "read-company": [],
      "change-company": [],
      "reach-others": ["Mail.Send"],
      "read-others": [],
    },
    implied: { "Mail.ReadWrite": ["Mail.Read"] },
  },
  scopePrefix: "https://api.suite.example/",
  grant: "account",
});
```

## Vendor MCP servers

To expose a vendor's MCP server, pass `mcp` to `defineConnector` instead of `hosts`, `auth`, `tools` and `events`. Tools are discovered via `tools/list` and classified by Grasp's tool rules.

```ts tracker.ts
import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "tracker",
  name: "Tracker",
  catalog: { category: "Projects and tasks", tags: ["Issue tracking"] },
  mcp: { url: "https://mcp.tracker.example/mcp", registration: "dcr" },
});
```

`mcp.url` must be HTTPS without credentials, query or fragment (settings a server takes in its query go in `query`, below; plain `http` is allowed only with `network: "company"` on URL-added connectors). `registration` takes one of four forms.

- `"dcr"` runs dynamic client registration on first connection.
- `"client"` prompts an admin for the company's vendor OAuth client ID and secret (stored sealed, never in source). Re-entering the client or changing `mcp.url` drops tokens without revoking them and prompts users to sign in again. Pin the vendor's sign-in in `oauth`, as for `"grasp"`, unless its endpoints differ per customer.
- `"grasp"` uses Grasp's registered OAuth app from deployment env `APP_OAUTH_CLIENTS` under `connector:<id>` (falling back to `"client"` if unset). You must pin exact vendor metadata URLs in `oauth` (`issuer`, `authorizationEndpoint`, `tokenEndpoint`, optional `revocationEndpoint`) so Grasp's secret never reaches unexpected endpoints.
- `{ header: "X-Api-Key" }` sends a per-user API key in that header.

A pinned sign-in must match the vendor's metadata exactly, for Grasp's app and for a company's client alike: connect refuses any other issuer or endpoint before it sends the client's secret. A connector already set up at another sign-in stops using its client: users sign in again, after an admin re-enters the company's client where it uses one. Where `oauth` leaves out `revocationEndpoint`, one the vendor's metadata names is ignored and disconnecting only deletes the tokens in Grasp. If the vendor answers a dead refresh token with its own error codes instead of `invalid_grant`, list them in `oauth.invalidGrantErrors` so people are asked to sign in again. If the vendor's authorization request takes a parameter people need, such as `prompt: "select_account"` to show its account picker at every sign-in, set it in `oauth.authorizationParams`: it is held as a native sign-in's `params` are (lowercase names, none Grasp sets itself, such as `client_id`, `redirect_uri`, `scope`, `state` or `resource`; printable values up to 256 characters) and sent with the authorization request only, whether Grasp's app or a company's client signs in. With a company's client and no `oauth`, a revocation endpoint is used only on the token endpoint's host. With `"dcr"`, Grasp revokes wherever the metadata says.

```ts notes.ts
import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "notes",
  name: "Notes",
  catalog: { category: "Files and documents" },
  mcp: {
    url: "https://mcp.notes.example/mcp",
    registration: "grasp",
    oauth: {
      issuer: "https://auth.notes.example",
      authorizationEndpoint: "https://auth.notes.example/authorize",
      tokenEndpoint: "https://auth.notes.example/token",
      revocationEndpoint: "https://auth.notes.example/revoke",
      authorizationParams: { prompt: "select_account" },
    },
  },
});
```

Some vendors' apps reach only what an owner there installed them on, and signing in doesn't install them. For such a vendor, a `"grasp"` connector names where the vendor counts the installations of Grasp's app that the person signing in can reach, in `installations`: an HTTPS `url` without query or fragment, on the host of `oauth.issuer` or a name under it, and `count`, the JSON pointer to the number in its answer (each part letters, digits or `_`).

```ts docs.ts
import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "docs",
  name: "Docs",
  catalog: { category: "Files and documents" },
  mcp: {
    url: "https://mcp.docs.example/mcp",
    registration: "grasp",
    oauth: {
      issuer: "https://docs.example/login",
      authorizationEndpoint: "https://docs.example/login/authorize",
      tokenEndpoint: "https://docs.example/login/token",
    },
    installations: {
      url: "https://api.docs.example/user/installations",
      count: "/total_count",
      accounts: {
        at: "/installations",
        name: "/account/login",
        kind: { at: "/account/type", organization: "Team", personal: "User" },
        reach: { at: "/access", all: "all", selected: "selected" },
        suspended: "/suspended_at",
      },
    },
  },
});
```

- Nothing is counted unless the deployment names the app's install page: `install` beside the app's ID and secret in `APP_OAUTH_CLIENTS`, an HTTPS address on the host of `oauth.issuer` or a name under it, with no credentials, port, query or fragment.
- Where it does, Grasp sends a `GET` to `url` with the person's new token right after they sign in with Grasp's app. It follows no redirect, waits at most a few seconds for the whole answer, and keeps nothing of it but the number at `count`.
- If the number is zero, the person is sent to the install page. They come back through the OAuth relay, which must be the app's setup address at the vendor. Grasp then counts again and takes them back to where they started.
- Only that second count says whether the app is installed. Nothing the vendor adds to the address on the way back, such as an installation's ID, is read.
- If the count is still zero, the person is told that an owner of their organization at the vendor still has to approve Grasp's app.
- If either count fails or doesn't answer in time, connecting goes on as it would without one.
- The connection made by signing in stays whatever happens on the install page. Connecting with a client the company entered counts nothing.
- Connectors added from a URL, and those a company builds, can't declare `installations`.

Where the same answer lists the installations, `accounts` says how to read them, and a connection's settings then show where Grasp's app is installed:

- `at` points to the list. Every other pointer is read inside each item of it.
- `name` points to the account's name, shown as plain text. An item without a name of 1 to 256 characters, or with control or invisible characters in it, isn't shown.
- `kind`, optional, points to the value that says whether the account is an organization or a person's own, and names the value of each. Any other value says neither.
- `reach`, optional, points to the value that says whether the app reaches everything in the account or only what was selected there, and names the value of each. Any other value says neither.
- `suspended`, optional, points to where a suspended installation says so with `true` or a time. `null`, `false` or nothing there means it isn't suspended; an item with anything else isn't shown.
- Pointers follow the same rules as `count`; each value is 1 to 64 letters, digits, `_`, `.` or `-`.

Grasp reads the list when a connection's owner, or an admin for a shared connection, opens its settings: the same `GET` with the connection's token, and nothing of it is kept. Only the first answer is read, at most 100 items of it; where the vendor counts more, the page says how many more there are. A count that isn't a whole number of zero or more that JavaScript holds exactly, or that is lower than the length of the list, is taken as the length of the list. If the read fails, the page says so and offers to try again. A button sends the person to the install page, to add or change where the app is installed, and back the same way as connecting does. Nothing is shown unless the connection is active, the deployment names the install page, and the deployment's current Grasp app signed the connection in.

Mark paid MCP servers with `paid: true` or `paid: { except: [...] }`, listing only free tools so newly added or renamed vendor tools default to paid.

```ts lookup.ts
import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "lookup",
  name: "Lookup",
  catalog: { category: "CRM" },
  mcp: {
    url: "https://mcp.lookup.example/mcp",
    registration: "dcr",
    paid: { except: ["list_searches"] },
  },
});
```

Some servers are safe only in a mode chosen in their address's query, such as read-only. Fix those settings with `query`, beside `url`. Grasp sends every request to the server, including sign-in discovery, its handshake and session requests, tool lists and tool calls, to `url` with exactly these settings appended in name order (here `https://mcp.ledger.example/mcp?features=docs,issues&read_only=true`). Nobody can add, drop or change them: not a company, an admin, a person, a tool's input or the server's answers.

```ts ledger.ts
import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "ledger",
  name: "Ledger",
  catalog: { category: "Finance and accounting" },
  mcp: {
    url: "https://mcp.ledger.example/mcp",
    query: { read_only: "true", features: "docs,issues" },
    registration: "dcr",
  },
});
```

- Give 1 to 16 settings. Each name starts with a letter, then uses letters, digits, `_`, `.` or `-`, and appears once, ignoring case. Each value is 1 to 256 letters, digits, `_`, `.`, `~`, `,` or `-`, so neither needs encoding. Names that signing in or the transport uses, or that would carry a credential, are refused: `access_token`, `client_id`, `client_assertion`, `code`, `id_token`, `resource`, `scope`, `state`, `sessionId`, `mcp-session-id`, `api_key`, `key` and the like.
- The address with its settings is the resource the server signs in for. Its protected resource metadata (RFC 9728) is looked up with the query kept, and must name exactly that address, query included, as its `resource`. That is also the `resource` Grasp asks tokens for (RFC 8707).
- Changing the settings or the URL in a release is a move to another address. From that release on, nothing is sent to the old address and no tool kept there is offered: each connection made there is shown as needing to be connected again, and a call answers so. A sign-in started at the old address can't be finished. Nothing stored changes until someone connects again, because during a rollout the release before may still be serving: that connection moves the connector to the new address, drops every connection's tokens, and everyone else connects again there.
- Connectors added from a URL never take settings.

A server signed in to with OAuth offers scopes: the ones its `WWW-Authenticate` challenge names, or else every one its protected resource metadata lists in `scopes_supported`. By default, Grasp asks for all of them. When a server offers a scope that no tool you enable needs, such as one that reads secrets while the server's address holds it to read-only, list the scopes the sign-in asks for in `scopes`.

```ts ledger-scoped.ts
import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "ledger",
  name: "Ledger",
  catalog: { category: "Finance and accounting" },
  mcp: {
    url: "https://mcp.ledger.example/mcp",
    query: { read_only: "true" },
    registration: "dcr",
    scopes: ["ledger:read", "docs:read"],
  },
});
```

- Grasp asks for exactly the listed scopes that the server offers, in your order, and never for any other. That holds even if the server's challenge names another scope, or the server comes to offer more. Scopes are compared exactly, case included: `READ` is not `read`.
- The server's challenge takes precedence over its metadata. If the challenge has a `scope`, only the scopes it names count as offered, and `scopes_supported` is not read. That includes an empty `scope=""`, which offers none. Check both before writing the list. A scope that only the metadata lists is not asked for while the challenge names others.
- If the server offers none of the listed scopes, nobody can sign in. That includes a server whose challenge names none of them, and one that names no scopes at all. People see that the server's sign-in doesn't meet Grasp's standard. Grasp never sends a consent request without a scope, because the server would then choose what to grant. Nothing is registered or changed before the refusal, and the next connection checks the server's offer again.
- Grasp records the server's offer when the connector is first set up. If that record holds none of the listed scopes, the next sign-in reads the offer again, for that sign-in alone. That happens when an earlier release without a list set the connector up, or when the server has changed its offer since. If the fresh offer holds a listed scope and the server's sign-in is still the same one, Grasp asks for it. Otherwise nobody can sign in, as above. Nothing is changed by this, and no existing connection is affected.
- The token answer is checked too. If it lists any scope outside your list, the sign-in is refused, nothing is kept, and the token is revoked. An answer that lists no scope was granted what was asked (RFC 6749 §5.1), and is kept. An answer whose `scope` isn't a valid list is refused: an empty string, a space at either end, two spaces in a row, or a value that isn't a string. If a vendor always adds a scope of its own to its answers, put that scope in the list.
- List each scope once, and list from 1 to 64. Each must be a plain OAuth scope token (RFC 6749 §3.3) of at most 256 characters: printable ASCII with no space, `"` or `\`. `scopes` works with `"dcr"`, `"client"` and `"grasp"`. A server reached with a key in a header, and a connector added from a URL, never take it.
- The list applies when someone signs in. Adding, changing or narrowing `scopes` on an entry that has already shipped doesn't touch the grants of existing connections. Renewing a token asks for no scope, so its grant stays as it was consented to (RFC 6749 §6), and renewals aren't checked against the list. Retiring the wider grants of existing connections needs its own step. The new list applies to everyone who connects for the first time or connects again.

`network: "company"` (URL-added connectors only) reaches an internal MCP server exclusively over the deployment's company network using shared connections and `{ header }` authentication.

Before adding a vendor MCP server to a release, inspect it from the repo root. Set `MCP_CHECK_TOKEN` or `MCP_CHECK_HEADER="Name: value"` in the environment to inspect its tools and classes.

```sh
node scripts/connectors/connector-entry-check.ts https://mcp.tracker.example/mcp
```

To add many vendor MCP servers at once, list one per line with tab-separated columns: the server address, the name, the catalog category and, only when the brand's domain differs from the server's, that domain for the logo. The connector's `id` is its name in lowercase words joined by `-`.

```sh
LOGO_DEV_SECRET_KEY=… node scripts/connectors/catalog-add.ts apps.tsv
```

The command checks each server like `connector-entry-check.ts`, without a credential. It adds only servers that the check says connect in one click (`registration: "dcr"`) and are not yet in the catalog. For each one it writes the entry, the Logo.dev logo when usable, and the contract lines in `apps/connect/contracts.txt`. Logos that are too small, far from square, nearly empty, one colour, or light on a transparent ground are skipped, and the connector shows its letter mark instead. If Logo.dev does not answer for a server, that server is not added and the command exits with an error. Run it again later to add the rest. The command prints one table row per server. Outside the repo it writes the same table as Markdown, to paste into the pull request description, and an HTML page that shows each new logo on the light ground Grasp draws it on, for review. New connectors have no tagline, so Connectors describes them by their category.

The entry check judges a server's tools only when it can read them. It refuses a server with a catch-all tool (one that does whatever its input says, such as any action or API path) until a person has judged it, and one whose every tool Grasp refuses. A server that asks for a sign-in lists its tools only to a signed-in client, so the table marks those entries "not read: needs a sign-in", and the Markdown table lists them under a heading of their own. Before the pull request merges, run the entry check once for each of them with `MCP_CHECK_TOKEN` set to a token from a test account.

## Generating tools from OpenAPI

In chat, use `connectorBuildFromSpec` with the published HTTPS URL and either the spec text or a UTF-8 upload up to 1 MiB. Upload JSON as `.json` and YAML as `.txt`. The whole draft, including the spec, generated tools and `connector.ts`, must fit in 2,000,000 characters.

For a release connector, run the generator from the repo root with an OpenAPI 3.x or Swagger 2.0 spec (JSON or YAML, at most 16 MiB, valid HTTPS server).

```sh
node scripts/connectors/connector-openapi.ts packages/connectors/acme-billing/src \
  https://api.acme-billing.test/openapi.yaml --reach company
```

| Flag | Purpose |
| --- | --- |
| `--reach own\|company\|others` | Default reach (defaults to `others`, and tool rules may still require higher reach) |
| `--scheme <name>` | Security scheme to pick (defaults to OAuth 2.0 when available). Non-bearer HTTP schemes such as `basic` emit no `signIn`, so declare `auth.fields` by hand. Query and cookie API-key operations are skipped. |
| `--methods GET,...` | Restrict generated HTTP methods |
| `--file <path>` | Read a local downloaded spec without fetching (query, fragment and credentials are stripped from the recorded source URL) |
| `--server <URL>` | Override the spec's server URL (supports `{name}.<host>` templates, refuses bare `{host}`) |
| `--list <property>` and `--page <parameter>` | Map untyped or cursorless list endpoints to `page` or `countedPage` |
| `--offset <parameter> --limit <parameter> --most <number>` | With `--list`, in place of `--page`: read lists by an offset and a limit of at most `--most` items, as `countedPage`, on each list whose operation declares both, each only as a query parameter of a number or text |
| `--every-list` | With `--offset`: also give both to every list whose operation declares neither name anywhere, nor takes either in its body, where the spec documents its paging once for all lists |

The generator saves the spec (`openapi.yaml` or `openapi.json`) and writes `tools.gen.ts` exporting `openapi`, `hosts`, `base` and `tools` (a lazy getter map). It also exports `signIn` for supported authentication schemes. Never hand-edit `tools.gen.ts`. Re-run the generator instead. Your entry module passes those exports into `defineConnector`, adding `id`, `name`, `auth` (with `account`), optional `events` and (for built-in connectors only) `catalog`, without adding extra tools outside the spec.

For release connectors, Connect's build verifies the spec SHA-256 against `openapi.sha256`, checks `base` and host alignment, and checks every tool against its spec operation field by field. Skipped operations (`DELETE`, payments, untypeable or unnameable routes) are printed with reasons. Untyped fields become `v.json()`, and untyped whole responses become `{ answer }`. A list read by an offset takes the offset and the limit as optional whole numbers, the limit at most `--most` and `--most` unless given, whether the spec types them as numbers or as text, always sends the offset, 0 for the first page, and says in its description to give `next` as the offset. Only a `GET` on a collection whose answer holds the `--list` array is read so: one record, an answer with no such array, or a list that names its own cursor never takes them, nor does one that declares only one of the two, or either in a header, a cookie, its path or its body, and the mirror check refuses a tool that adds them anywhere else or widens their bounds. Chat generation takes no `server` or `list` options. When reviewing a client proposal, compare the code with the vendor spec yourself. The proposal checks do not repeat the release build’s mirror check.

## Recorded fixtures

Connectors can keep real vendor responses beside their entry in `fixtures.json`. During Connect's build, every case replays on `workerd` against the built bundle with the fixture as its sole network. The build fails if outputs or requests diverge, if pagination loops or fails to terminate, if a list records only one page, or if an error case fails with the wrong error code.

```json fixtures.json
{
  "personal": ["name", "email"],
  "secret": ["signing_secret"],
  "cases": [
    {
      "tool": "customers.contacts.list",
      "args": { "customer": "c-1" },
      "cursor": "cursor"
    },
    {
      "tool": "customers.contacts.list",
      "args": { "customer": "gone" },
      "error": "not_found"
    }
  ]
}
```

- `tool` and `args` target read-only tools only (writes are never recorded). Pass IDs rather than personal data in `args`.
- `cursor` names the argument carrying `next` for list tools. Recording follows up to 10 pages and requires at least 2 pages to verify pagination.
- `error` names the expected failure code (`invalid`, `access_denied`, `service_off`, `org_blocked`, `not_found`, `gone`, `conflict`, `throttled`, `unavailable`, `failed`).
- `personal` and `secret` list narrow field names for PII and non-connection secrets. Omit `secret` when unused, and avoid numeric-only fields such as postcodes in `personal`.

Binary responses, undeclared-host downloads and non-deterministic requests (current timestamps, random nonces) cannot be recorded.

**Privacy and scrubbing rules.** Always record against a Grasp-owned test account holding made-up data and review diffs like code. As a second layer of defense, the recorder enforces these rules.

- Request headers are dropped, and response headers keep only `content-type`, `link` and `retry-after`.
- Connection credentials (API keys, OAuth tokens, non-account `auth.fields` values and derived headers, `auth.login` tokens and cookies) are never scrubbed. Any appearance (raw, percent-encoded, JSON-escaped or base64) aborts recording, and a mid-recording session re-login also aborts.
- `secret` values are replaced with `[credential]` (values under 8 characters only when matching a whole JSON value).
- `personal` strings (in JSON) and email addresses (anywhere) are replaced consistently with `person-1` or `person-1@example.com` as whole JSON values and as word-bounded substrings of at least 4 characters in text.
- Any unredactable leak (such as inside a base64 cursor) aborts recording. Final case outputs are regenerated by replaying the scrubbed recording and re-checked for leaks.

Record fixtures from the repo root. Load `RECORD_CREDENTIAL` from an env file or secret manager rather than shell history, and pass JSON for `auth.login` or `auth.fields`.

```sh
RECORD_MADE_UP_DATA=yes \
RECORD_CONNECTOR=packages/connectors/acme-billing/src/index.ts \
RECORD_CREDENTIAL=<credential> \
vp test run --project @grasp-os/connect test/fixtures.live.test.ts -u
```

## Events

Events let workflows start on external changes (release connectors only). Declare them with `event()` inside `defineConnector`'s `events` map. Connect serves them via MCP Events (`events/list`, `events/poll`) on the connector's TypeScript execution path, scoping permissions and egress per poll.

- `description` is a short English sentence describing what happened (at most 2,000 characters, snapshotted on triggers when added).
- `action` is either a typed read-only tool variable registered on the same connector (`action: list`) or its string tool name (`"customers.contacts.list"`). It must be a non-paid, read-only tool on the same connector. Polls inherit that tool's routes, credential hosts and permission, and triggers fire only when granted read access to that tool.
- `args` is an optional strict `v` object. If `action` declares a `resource`, `args` must require it as a string and all other arguments must be optional.
- `payload` is a strict object schema with no `v.json()`. Keep occurrences small (at most 16 KiB JSON) and let workflows fetch full records with tools.
- `handler: async (ctx, args) => ...` receives `ctx.api`, `ctx.cursor` (`string | null`) and validated `args`, returning `{ events, cursor, hasMore, truncated? }`.

**Polling contract.** Follow these rules when writing an event handler.

- Keep polls stateless and store position in `cursor` (at most 4 KiB).
- When `ctx.cursor === null`, return `{ events: [], cursor, hasMore: false }` positioned past all existing records with no backfill.
- For timestamp-based APIs that re-return items at the boundary timestamp, store short ID digests (such as 8-byte SHA-256 hex) beside the timestamp in `cursor` so cursor size stays bounded.
- Each occurrence has `{ id, timestamp, data, version? }`, where `timestamp` is RFC 3339 and percent-encoded `id` plus `version` is at most 512 characters. Include `version` (such as `updated_at`) when multiple updates to one record should emit distinct events.
- Return at most 100 events per poll. Set `hasMore: true` to schedule an immediate follow-up poll, and set `truncated: true` if the vendor dropped history between cursors (audited).
- Each poll shares a 10-second budget across the connector's polls per sync cycle. Individual malformed or oversized occurrences are dropped and counted (with user notification and audit) so one bad record never stalls the cursor. Truncate untrusted free text to `payload` limits. Structural errors (bad cursor or over 100 events) fail the whole poll without advancing the cursor.

The example below assumes the vendor returns oldest records first, includes the boundary timestamp and uses one fixed-width UTC format for every timestamp, with fewer than 100 records sharing a timestamp so one page of ties cannot stall the cursor. Use a vendor continuation token or a stable timestamp-and-ID cursor when those guarantees are missing.

```ts events.ts
import { event, v } from "@grasp-os/sdk/connector";
import type { Api, Infer } from "@grasp-os/sdk/connector";

import { list } from "./contacts.ts";

const limit = 100;

const Contacts = v.object({
  data: v.array(
    v.object({ id: v.string(), name: v.string(), created_at: v.string() })
  ),
});
type Contact = Infer<typeof Contacts>["data"][number];

interface Position {
  since: string;
  seen: string[];
}

/** First 8 bytes of SHA-256 in hex so cursor size stays bounded. */
const digestOf = async (id: string): Promise<string> => {
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(id)
  );
  return Array.from(new Uint8Array(bytes, 0, 8), (byte) =>
    byte.toString(16).padStart(2, "0")
  ).join("");
};

const cursorOf = ({ since, seen }: Position): string =>
  [since, ...seen].map(encodeURIComponent).join(" ");

const positionOf = (cursor: string): Position => {
  const [since = "", ...seen] = cursor.split(" ").map(decodeURIComponent);
  return { since, seen };
};

const createdSince = async (api: Api, customer: string, since: string) => {
  const { data } = await api.get("/customers/{customer}/contacts", {
    path: { customer },
    query: { created_since: since, sort: "created_at", limit },
    returns: Contacts,
  });
  return data;
};

const past = async (position: Position, items: readonly Contact[]) => {
  const digests = await Promise.all(items.map(({ id }) => digestOf(id)));
  let { since, seen } = position;
  const fresh: Contact[] = [];
  for (const [index, item] of items.entries()) {
    const digest = digests[index] ?? "";
    if (item.created_at > since) {
      since = item.created_at;
      seen = [];
    }
    if (item.created_at === since && !seen.includes(digest)) {
      seen = [...seen, digest];
      fresh.push(item);
    }
  }
  return { fresh, position: { since, seen } };
};

/** A contact added to a customer, backed by `list`. */
export const added = event({
  description: "A contact is added to a customer",
  action: list,
  args: { customer: v.string().segment() },
  payload: v.object({ id: v.string(), name: v.string() }),
  handler: async (ctx, args) => {
    if (ctx.cursor === null) {
      const {
        data: [newest],
      } = await ctx.api.get("/customers/{customer}/contacts", {
        path: { customer: args.customer },
        query: { sort: "-created_at", limit: 1 },
        returns: Contacts,
      });
      const start = newest?.created_at ?? "1970-01-01T00:00:00Z";
      const items =
        newest === undefined
          ? []
          : await createdSince(ctx.api, args.customer, start);
      const { position } = await past({ since: start, seen: [] }, items);
      return { events: [], cursor: cursorOf(position), hasMore: false };
    }
    const from = positionOf(ctx.cursor);
    const items = await createdSince(ctx.api, args.customer, from.since);
    const { fresh, position } = await past(from, items);
    return {
      events: fresh.map((item) => ({
        id: item.id,
        timestamp: item.created_at,
        data: { id: item.id, name: item.name },
      })),
      cursor: cursorOf(position),
      hasMore: items.length === limit,
    };
  },
});
```

Register it in `defineConnector({ events: { "contact.added": added } })`.

## Syncs

Syncs keep a set of vendor records up to date a page at a time from a checkpoint (release connectors only, including Google Workspace and Microsoft 365 mail, calendar, personal drive and shared drive or library sources). Client connectors cannot declare `events` or `sync`. Declare syncs with `sync()` inside `defineConnector`'s `events` map beside events. Connect advertises them on `events/list` with `_meta["grasp-os/sync"]: true` and polls them through `events/poll`. Workflow triggers start on `event`s, never `sync`s.

- `description` summarizes the sync for the manifest (at most 2,000 characters).
- `action` is a typed non-paid, read-only tool variable (such as `list`) or its string tool name on the same connector.
- `routes` declares optional extra non-delivering `GET` or `HEAD` routes on connector hosts (such as change feeds). When `action` has a `resource`, each route must name `{resource}` as its sole path parameter unless none of the action's own routes puts `resource` in the path (such as Drive's `?driveId=...`), in which case routes omit path parameters and stay on the action's hosts. On query-scoped routes, egress cannot enforce the requested place. The handler **must** verify access to `args.place` and exclude records outside it. Omit those records in `listing` and report their IDs in `deleted` during `changes`. When `action` has no `resource`, routes take no path parameters except routes extending one of the action's `GET` routes with fixed trailing segments on the same host (such as `GET /files/{file}/permissions` under `GET /files/{file}`).
- `place` is a required string schema if and only if `action` has a `resource`, passed to the handler as `args.place` (syncs take no other arguments).
- `record` is a strict object schema (no `v.json()`) with a required string `id` (at most 1,024 characters) and at most 16 KiB JSON per record.
- `handler: async (ctx, args) => ...` receives `ctx.api`, `ctx.checkpoint` (`string | null`), `ctx.mode` (`"listing"` or `"changes"`) and `args` (`{ place }` when `place` is declared), returning `{ records, deleted?, checkpoint, hasMore }`.

**Modes, checkpoints and page guarantees.**

- **Caller-driven modes.** The caller chooses `ctx.mode`. The connector never switches mode on its own.
- **`listing` mode.** Reads every record starting from `ctx.checkpoint === null`. Leave `deleted` empty except for explicit refusals of [Brain items](#brain-items). Capture the starting change or delta token before reading the first page and carry it in the listing checkpoint so the final listing page (`hasMore: false`) returns the initial `changes` checkpoint without missing concurrent edits.
- **`changes` mode.** Reads incremental updates and `deleted` IDs from a non-null `changes` checkpoint.
- **Checkpoints and restarts.** Keep checkpoints at most 4 KiB and tag their mode. Throw `restart(msg)` when a stored vendor token expires (translating `gone` / `410`, or `404` for a stored token) or a checkpoint is unrecognized so the caller discards it and restarts from a fresh `listing`. Let initial-page (`ctx.checkpoint === null`) errors fail normally instead of throwing `restart` (which fails normally on `null` anyway). Throw a plain `Error` for a wrong-mode checkpoint (caller bug). A second restart before a `changes` page succeeds marks the source as failing. Grasp notifies the owners once and polls daily until a changes page succeeds or the connection signs in again.
- **Stateless pages and budgets.** Each page runs with per-invocation permissions and egress inside a 10-second timeout and 50-request limit. Keep per-page fan-out (such as permission reads) bounded so every page finishes in time and hands remaining work to the next page via `checkpoint`.
- **Page limits and folding.** Return at most 100 `records` and at most 100 `deleted` IDs per page, and ensure `hasMore: true` advances `checkpoint`. Duplicate IDs in `records` keep the last entry, and an ID present in both `records` and `deleted` is dropped from both (fold mixed vendor feeds by ID first so the latest entry wins).
- **Dropping bad items.** Individual invalid or oversized records and deleted IDs are dropped and reported in `_meta["grasp-os/dropped"]` and `_meta["grasp-os/dropped-ids"]`. A `listing` preserves named dropped IDs and skips sweeping unseen items if unnamed records were dropped. Any drop in `changes` applies the page and schedules a fresh `listing`.

```ts items-sync.ts
import { codeOf, restart, sync, v } from "@grasp-os/sdk/connector";
import type { Api, Infer, SyncPage } from "@grasp-os/sdk/connector";

import { list } from "./contacts.ts";

const Contact = v.object({ id: v.string(), name: v.string() });

const Contacts = v.object({
  data: v.array(Contact),
  next_cursor: v.string().nullable().optional(),
});

const Changes = v.object({
  changes: v.array(v.object({ id: v.string(), contact: Contact.nullable() })),
  token: v.string(),
  more: v.boolean(),
});

const positionSchema = v.union(
  v.object({ listing: v.object({ cursor: v.string(), token: v.string() }) }),
  v.object({ changes: v.string() })
);
type Position = Infer<typeof positionSchema>;

const positionOf = (checkpoint: string): Position => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(checkpoint);
  } catch {
    parsed = undefined;
  }
  const checked = positionSchema["~standard"].validate(parsed);
  if (checked.issues !== undefined) {
    throw restart("Not a checkpoint of this sync");
  }
  return checked.value;
};

const listed = async (
  api: Api,
  customer: string,
  position: Position | null
): Promise<SyncPage<typeof Contact>> => {
  if (position !== null && !("listing" in position)) {
    throw new Error("Not a listing's checkpoint");
  }
  const { token } =
    position?.listing ??
    (await api.get("/customers/{customer}/changes/latest", {
      path: { customer },
      returns: v.object({ token: v.string() }),
    }));
  const { data, next_cursor: next = null } = await api.get(
    "/customers/{customer}/contacts",
    {
      path: { customer },
      query: { cursor: position?.listing.cursor },
      returns: Contacts,
    }
  );
  return {
    records: data,
    checkpoint: JSON.stringify(
      next === null ? { changes: token } : { listing: { cursor: next, token } }
    ),
    hasMore: next !== null,
  };
};

const changed = async (
  api: Api,
  customer: string,
  token: string
): Promise<SyncPage<typeof Contact>> => {
  try {
    const page = await api.get("/customers/{customer}/changes", {
      path: { customer },
      query: { token },
      returns: Changes,
    });
    // Fold by ID so the latest entry wins (changed then deleted -> deleted).
    const latest = new Map(
      page.changes.map(({ id, contact }) => [id, contact])
    );
    return {
      records: [...latest.values()].flatMap((contact) =>
        contact === null ? [] : [contact]
      ),
      deleted: [...latest].flatMap(([id, contact]) =>
        contact === null ? [id] : []
      ),
      checkpoint: JSON.stringify({ changes: page.token }),
      hasMore: page.more,
    };
  } catch (error) {
    if (codeOf(error) === "gone") {
      throw restart("The customer's changes from there are gone");
    }
    throw error;
  }
};

export const contacts = sync({
  description: "A customer's contacts",
  action: list,
  place: v.string().segment(),
  routes: [
    "GET /customers/{customer}/changes/latest",
    "GET /customers/{customer}/changes",
  ],
  record: Contact,
  handler: async (ctx, args) => {
    const position =
      ctx.checkpoint === null ? null : positionOf(ctx.checkpoint);
    if (ctx.mode === "listing") {
      return await listed(ctx.api, args.place, position);
    }
    if (position === null || !("changes" in position)) {
      throw new Error("Not a checkpoint of changes");
    }
    return await changed(ctx.api, args.place, position.changes);
  },
});
```

Register it in `defineConnector({ events: { "contact.added": added, contacts } })`.

### Listing places

A release sync with `place` and a name matching `^[a-z][a-z0-9-]{0,63}$` may declare either `places` (places on a personal connection, such as mailbox folders) or `choices` (places on a shared connection for an admin to pick, each `{ place, title, within: string | null }`), never both. Connect lists them, stores admin picks by sync name and reads only the place a listener names.

Set `membership: true` inside `choices` only when a complete listing proves membership (as for Google shared drives), so the Brain reads only picks present in the last complete listing while preserving that result across partial or failed listings. Omit `membership` for search-based listings such as SharePoint sites where a missing result does not imply revoked access.

Both `places` and `choices` take `routes` (non-delivering `GET` or `HEAD` routes that must not overlap any route of `action` or the sync, since listing path parameters are unbound) and `list: async ({ cursor, deadline, requests }, api) => ...`.

- Respect the soft budget (`deadline` at 15 seconds, `requests` at 50). Hard limits are 50 requests and 30 seconds.
- Return `{ places, cursor }` or `{ choices, cursor }`. `cursor` is `null` when done, or an advancing string up to 2,048 characters of `[A-Za-z0-9_.~=+!*-]` (throw `restart(msg)` if expired).
- Each place ID must be one segment of at most 256 characters (no `/ \ ? # % ; :` or control characters, and not `.`, `..` or `own`) accepted unchanged by `place`. One invalid place rejects the entire listing read.

```ts folders-sync.ts
import { sync, v } from "@grasp-os/sdk/connector";

const Message = v.object({ id: v.string(), subject: v.string() });

const Folders = v.object({
  folders: v.array(v.object({ id: v.string(), name: v.string() })),
  next: v.string().nullable(),
});

export const messages = sync({
  description: "The messages of each of the mailbox's folders",
  action: "messages.list",
  place: v.string().segment(),
  places: {
    routes: ["GET /v1/folders"],
    list: async ({ cursor }, api) => {
      const { folders, next } = await api.get("/v1/folders", {
        query: { page: cursor ?? undefined },
        returns: Folders,
      });
      return { places: folders.map(({ id }) => id), cursor: next };
    },
  },
  record: Message,
  handler: async (ctx, args) => {
    const { messages: records } = await ctx.api.get(
      "/v1/folders/{folder}/messages",
      {
        path: { folder: args.place },
        returns: v.object({ messages: v.array(Message) }),
      }
    );
    return { records, checkpoint: "listed", hasMore: false };
  },
});
```

### Brain items

A release sync with `record: brainItem` syncs mail, files and calendar events into the Brain and requires `ownReader` on `auth`.

When a fresh check on the current `listing` page confirms an item is missing or access is denied, include its ID in `deleted` so the Brain removes it immediately (even on a first listing with no readable records). Mere absence from a listing never qualifies as an explicit refusal. Authentication failures and throttling must fail the page.

By default, an empty listing preserves unseen items. Set `confirmEmpty: true` only when two consecutive complete empty listings reliably prove the source is empty, allowing the Brain to remove remaining items.

`brainItem` is a strict object with these fields.

- `id`, `version` and `title` (at most 1,024 characters, with longer `title` truncated on a character boundary).
- `kind` set to `"mail"`, `"file"` or `"event"`.
- `changedAt` as an RFC 3339 timestamp with offset.
- `readers` as an array of `{ kind: "account" | "group" | "tenant", id }` (at most 1,024 characters) or `{ kind: "link" }` (grants access to no one), or `null` when readers could not be read completely or are not mirrored. Fitting fails closed by dropping invalid individual readers, turning non-array or over-16 KiB `readers` into `null`, turning invalid `changedBy` or `partOf` into `null`, and dropping items with invalid core fields. On personal syncs, `readers: null` restricts the item to its owner alone. On shared connections (such as picked shared drives or SharePoint libraries), access follows the connection's admin-chosen Brain audience. Connect hashes the full record including `readers` so permission changes propagate even when `version` stays unchanged.
- `changedBy` and `partOf` (parent item ID for attachments) as string or `null`.

If a record fails validation with a known ID, Grasp keeps that ID for reconciliation. On personal files with mirrored permissions, Grasp withdraws unverified sharing until a valid record arrives, and processes the next valid record even if its version and readers match the previous valid record.

**Content reads (`content`).** Only `brainItem` syncs declare `content`, which the Brain calls to fetch bodies for indexed IDs (at most 50 IDs and 50 requests per call, 15-second soft and 30-second hard timeout, at most 8 MiB combined JSON for content and `about`).

- `routes` declares extra non-delivering `GET` or `HEAD` routes that do not overlap `action` or sync routes. Routes may use `{item}`, parts from `itemId`, the place parameter and `free`. Egress binds `{item}` and `itemId` parts to one requested ID at a time (preventing cross-item part mixing) and binds the place parameter to the sync's place.
- `itemId` declares up to 8 unambiguous ID templates (at most 256 characters each, `/` or `:` separators, such as `["{message}", "{message}/{attachment}"]`) when IDs decompose into path parameters.
- `free` declares an optional last-segment parameter under `{item}` or `itemId` parts for ephemeral child IDs looked up at read time (such as Gmail attachment IDs), never for independent containers or children with distinct readers.
- `redirects` lists allowed `*.<host>` storage redirect patterns for `content.routes` `GET` requests.
- `read: async ({ ids, args, deadline }, api) => ...` returns `{ id, content, about?, version?, moved?, unavailable? }[]`, where `content` is `{ type: "text", text }`, `{ type: "file", contentType, base64 }` or `null`. Include `version` whenever readers can change between listing and content read. If an item changed mid-read, return `content: null, moved: true` (with the new `version` if known) instead of bare `null` (which removes the item). If access to an item is temporarily refused, return `{ id, content: null, unavailable: true }` to remove its copy while allowing a later listing to restore it even at the same version. Authentication failures must fail the read. Stop starting new reads at `deadline` and omit unread IDs so the Brain requests them next.

The SDK limits a read to 8 MiB across the JSON-encoded content and facts. It keeps the first oversized item's version but returns `content: null` without facts if that item alone exceeds the budget. When reading several items, use `contentBytes(content, about)` to track the UTF-8 bytes left of `syncPageLimits.contentBytes`, and `fileContentBytes(size)` to tell before a download whether a file still fits. Grasp requests omitted IDs again, so omit only what a later read can answer. Answer `content: null` for a file past `maxReadBytes`, and for an ID that `isPathSegment(id)` refuses without requesting it, because egress would refuse it and fail the whole read.

For personal mail and calendar events, return `about` with the content read so the Brain keeps structured facts for Home. Keep `about` out of page records, shared sources, attachments, files and missing content, and never copy the body into `about`. Wrap versions with `brainContentVersion(providerVersion)` so the next listing refreshes content when the fact format changes.

Always derive facts from provider fields rather than message text because titles and bodies can contain text resembling headers.

- **Mail (`mailAbout(message, headers)`).** Provide `at` (receipt time in milliseconds), `title`, `thread`, `sent`, `inInbox`, `category`, `from`, `fromName`, `to`, `link` and `bodyLength`. Include only direct recipients in `to` and pass an empty string for an unknown thread. Use `primary`, `promotions`, `updates`, `forums`, `social` or `null` for `category`, and `null` for unknown sender details, links, `sent` or `inInbox`. The helper lowercases addresses, discards recipient lists longer than 50 and derives `automated` and `viaService` from provider headers. The built-in Gmail sync also sets `outbound` for an original sent message with one sender and no delivery or reply evidence. Grasp checks the owner and message body separately before attributing it.
- **Calendar (`eventAbout(event)`).** Provide `at` and `end` (start and end in milliseconds), `title`, `allDay`, `pending`, `organizer`, `attendees`, `myResponse`, `location`, `joinUrl`, `eventUrl`, `html` and `bodyLength`. Each person has nullable `name` and `address`, and attendees also carry `response`. The helper normalizes Google and Microsoft responses to `organizer`, `accepted`, `tentative`, `declined`, `pending` or `null`. Set `pending` only for a timed single invitation awaiting the person's response, and set `html` for HTML descriptions. Google Calendar reports `myResponse: "organizer"` whenever the owner organizes the event. Its separate `selfAuthored` hint requires an owner-created default event with no guest editing and a complete attendee list. Grasp also checks that every attendee has a valid address in an organization domain before attributing the event.
- **Body length and HTML mail.** `bodyLength` counts UTF-16 code units in the body at the end of the exact returned string (zero for an empty body). For HTML mail, return `{ type: "file", contentType: "text/html", headers, base64 }` with plain-text header lines, only the HTML body in `base64`, and `bodyLength` set to zero so Grasp measures length after extracting Markdown.
- **Fact limits.** Serialized facts hold up to 64 KiB. Use ISO dates with a time zone offset for stored times, keep titles and addresses within 1,024 characters and links within 2,048 characters, and include up to 80 attendees per meeting.

In this example the provider returns a checkpoint tagged with the mode of the next request. The final listing page returns a changes token covering edits since the listing started. Each content call reads one file. The provider returns the version with the text and supports downloads pinned to that version.

```ts brain-items.ts
import { brainItem, sync, toBase64, v } from "@grasp-os/sdk/connector";
import type { Api, BrainContent } from "@grasp-os/sdk/connector";

const File = v.object({
  id: v.string(),
  name: v.string(),
  etag: v.string(),
  modified: v.string(),
  sharedWith: v.array(v.string()),
});

const FilesPage = v.object({
  files: v.array(File),
  deleted: v.array(v.string()),
  checkpoint: v.string(),
  hasMore: v.boolean(),
});

const contentOf = async (
  api: Api,
  id: string,
  deadline: number
): Promise<BrainContent | undefined> => {
  const { text, etag } = await api.get("/v1/files/{item}/text", {
    path: { item: id },
    returns: v.object({ text: v.string().nullable(), etag: v.string() }),
  });
  if (text !== null) {
    return { id, version: etag, content: { type: "text", text } };
  }
  if (Date.now() >= deadline) {
    return undefined;
  }
  const bytes = await api.get("/v1/files/{item}/download", {
    path: { item: id },
    query: { version: etag },
    as: "bytes",
  });
  return {
    id,
    version: etag,
    content: {
      type: "file",
      contentType: "application/octet-stream",
      base64: toBase64(bytes),
    },
  };
};

export const files = sync({
  description: "The account's files",
  action: "files.list",
  record: brainItem,
  handler: async (ctx) => {
    const page = await ctx.api.get("/v1/files", {
      query: { mode: ctx.mode, cursor: ctx.checkpoint ?? undefined },
      returns: FilesPage,
    });
    return {
      records: page.files.map((file) => ({
        id: file.id,
        kind: "file" as const,
        version: file.etag,
        changedAt: file.modified,
        title: file.name,
        readers: file.sharedWith.map((id) => ({
          kind: "account" as const,
          id,
        })),
        changedBy: null,
        partOf: null,
      })),
      deleted: ctx.mode === "changes" ? page.deleted : [],
      checkpoint: page.checkpoint,
      hasMore: page.hasMore,
    };
  },
  content: {
    routes: ["GET /v1/files/{item}/text", "GET /v1/files/{item}/download"],
    redirects: { "GET /v1/files/{item}/download": ["*.storage.files.example"] },
    read: async ({ ids, deadline }, api) => {
      const [id] = ids;
      if (id === undefined || Date.now() >= deadline) {
        return [];
      }
      const file = await contentOf(api, id, deadline);
      return file === undefined ? [] : [file];
    },
  },
});
```

## Using a connector

Once an account is connected, callers reach its tools only through explicit permissions.

- **Grasp Apps.** Use `addBinding` on the [App definition](/guides/project#the-definition) to bind a release connector contract. Grasp generates the declaration in `grasp.config.ts`, for example `binding.connector("billing", { contract: "acme-billing.customers.contacts@1", actions: ["list"] })`. Get admin approval and call `await ctx.connections.billing.list({ ... })` from an action. See [Server functions](/guides/server-functions) and the [App API reference](/reference/app).
- **Workflows.** Declare a `connectors` binding and call the tool by its full name (`"action": "customers.contacts.list"`) in a `call` step. Every retry of a step sends the same `ctx.call.key` for recoverable writes. See [Workflows](/guides/workflows).
- **Workflow triggers.** Pick a connection and one of its declared `event`s under **When it runs**. Admin approval is required both to start the workflow and to read the event's backing tool on that connection.
- **Chat.** The agent discovers tools via `connectionsSearch` and `connectionsDescribe` and invokes them via `connectionsCall`, subject to the organization's tool-class policy and confirmation holds. See [Server functions](/guides/server-functions).
