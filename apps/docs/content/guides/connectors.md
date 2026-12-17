---
title: Connectors
description: One vendor's API as tools, events and syncs that Apps, workflows and agents reach through a connection.
sidebar:
  order: 7
---

A connector exposes one vendor's API to Grasp. It declares the vendor's hosts, how accounts sign in, and the tools, events and syncs that callers use through a connection.

A connector is separate from a Grasp App:

- A **Grasp App** (`@grasp-os/sdk`, `defineApp`) has tables, server functions and Pages, and no network access of its own. It calls external systems only through declared `binding.connector` bindings.
- A **connector** (`@grasp-os/sdk/connector`, `defineConnector`) runs inside `connect`, declares a vendor's hosts and sign-in, and mediates every outbound request against those declarations and the caller's permissions.

## Choosing an approach

Prefer these options in order:

1. **The vendor's MCP server.** An admin can add the server by URL in Connectors. A built-in connector can declare the same server with `defineConnector`. Grasp discovers tools from the server, keeps their names and classifies them using its tool rules. See [Vendor MCP servers](#vendor-mcp-servers).
2. **An OpenAPI-generated connector.** When the vendor publishes an OpenAPI 3.x or Swagger 2.0 spec, generate tools from it with `scripts/connector-openapi.ts`. See [Generating tools from OpenAPI](#generating-tools-from-openapi).
3. **Hand-written tools** on `@grasp-os/sdk/connector`, covered in the rest of this guide.

Each built-in connector lives in `packages/connectors/<id>/`. The entry point is `index.ts` for a vendor MCP server and `src/index.ts` for the Google Workspace and Microsoft 365 suites. Both OpenAPI-generated and hand-written tools must follow [the mirror rule](#the-mirror-rule).

## Isolation, credentials and policy limits

### Runtime boundaries

Connect runs TypeScript handlers in isolated Workers. Each invocation gets its own permissions and can reach the vendor only through Connect's egress checks.

Customer code and most release connectors get a fresh isolate for each tool call, event poll or sync read. Only the audited Google Workspace and Microsoft 365 release packages can reuse an isolate. Those isolates have no direct network access. If the isolate is busy, Connect starts a fresh one before dispatching the operation.

For a declarative `http.get` read with standard error handling (no custom `errors`, no schema `.default()` values, and within descriptor and manifest size limits), Connect can reuse a networkless Grasp runner that receives only the validated operation plan and a request function scoped to the current call, without loading the connector's JavaScript. When a declarative `GET` does not qualify for that runner, Connect runs it on the connector's TypeScript execution path instead. Remote MCP connectors continue to call the vendor's MCP server directly without running connector TypeScript. Every execution path enforces the same permission checks, egress allowlist, request limits and credential handling.

- **Stateless execution:** Stateful globals are never a supported API. Handlers must treat every tool call, event poll and sync read as stateless and never rely on in-memory state surviving across invocations.
- **Allowed imports:** `@grasp-os/sdk/connector`, `@grasp-os/sdk/connector/formats`, and the connector's own bundled modules. Dynamic runtime imports (`import()`) are refused.
- **Credential handling.** Connect injects credentials only when sending a request to a declared credential host. It strips `Set-Cookie` and `Set-Cookie2` and redacts exact, bare and JSON-escaped copies of credentials in response headers. Vendor response bodies pass through unchanged. Before approving a connector, check that the vendor never echoes credentials in a response body, including error messages.
- **Strict egress allowlist:** Every request goes through connect's egress and must match a route declared by the active tool (or event/sync) on one of the connector's declared `hosts`. Any other host, method or path is refused before leaving.

### Release connectors vs client connectors

Built-in connectors ship in a Grasp release and are reviewed with the platform. Organizations can also build custom client connectors in Grasp (proposed by builders, approved by an admin per version and code hash, and run only on Cloudflare deployments where isolate CPU limits are enforced).

| Capability | Release connector | Client connector (built in Grasp) |
| --- | --- | --- |
| Identity (`id`) | Directory name (e.g. `acme-billing`) | Must equal the assigned connector ID (`cc_<32 hex>`), as must `provider` if set |
| Sign-in (`auth`) | `apiKey`, `oauth2`, `fields`, `login` | `apiKey` only; no `account.email` (shared connections only) |
| Hosts & network | Public hosts, templates, company network | Public internet hosts only (including redirect targets); no company network |
| `mcp` & `catalog` | Supported | Not permitted |
| `events` & `sync` | Supported (including `places`/`choices`, `brainItem`) | Not permitted |
| `mail` rules & `auth.oauth2.addresses` | Trusted by platform mail rules | Not permitted |
| Confirmation cards (`describe`, `describe.shows`) | Rendered from release manifest | Raw tool name and args only |
| OpenAPI (`openapi`) | Full generator flags | Held strictly to spec (no `server` or `list` overrides) |
| Size limits | Standard release packaging | Built bundle <= 1 MiB; manifest <= 512 KiB |

Admin-added URL MCP connectors are a third form: generated from the server URL without `catalog`, and the only connectors that accept `mcp.network: "company"`.

#### Updating a client connector

Edit the draft under the existing connector ID (`cc_<32 hex>`), check it, then propose the build. Live connections keep using the approved version while you edit.

Connect stores each proposed build as an immutable version with its bundle, SHA-256 hash and manifest. Retrying the same build as the original proposer returns the existing version. A different proposer gets `connection.connector_version_exists` with that version's number.

An admin approves the version number and hash. Only one version is live at a time. Switching versions clears saved choices for removed tools. Withdrawing the live version stops the connector immediately. An admin must explicitly select another version to resume it.

## Defining a connector

Every `defineConnector` declaration has a stable lowercase `id` and a display `name`. Keep the ID unchanged when renaming a connector. Existing connections and permissions depend on it.

For a connector with its own tools, declare the exact `hosts`, `auth` and `tools`. Optional fields include `events`, `errors`, `openapi` and a `base` path prefix such as `/v1`, which Connect prepends to route templates. The sign-in `provider` defaults to `id`. Set it explicitly when a release connector uses another provider's connections, as `microsoft-365` does with `microsoft`.

### Catalog and logos

Every built-in connector requires a `catalog` entry. It controls how people find the connector in Integrations. Omit it for client connectors built in Grasp.

- `category` sets the primary filter, such as `"Projects and tasks"`.
- `tags` optionally lists search terms, such as `["Issue tracking", "Engineering"]`.
- `products` optionally lists products people can search for by name. For example, searching for Outlook finds Microsoft 365.

Each built-in connector has a `logo.png` (up to 40 KiB) in its own directory. Grasp ships it with the web app. For a vendor MCP server the default lookup uses the public registrable domain of `mcp.url`. If the brand uses a different domain, set the optional top-level `domain` to that bare domain, such as `"linear.app"`. Grasp uses it only to prepare the logo through Logo.dev. It grants no network access and has no effect on sign-in.

For an MCP server added by URL, Connect looks up the logo through Logo.dev on the server side when a key is configured. It sends only the public registrable domain, excluding tenant subdomains, paths and queries. Company-network servers and private domains are never sent to Logo.dev. If no logo is available, Integrations shows the first letter of the name.

### Declaring API tools

The examples in this guide target a fictional vendor, Acme Billing (`api.acme-billing.test`):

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
  catalog: { category: "Finance and accounting", tags: ["Billing"] },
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

Register every tool explicitly in the connector's `tools` field. Either form works.

- **Array form (`tools: [list, get]`)**: `defineConnector` derives each tool's stable canonical name from its primary HTTP route and whether `returns` has a page shape (`page(...)` or `countedPage(...)`). Above, `list` becomes `customers.contacts.list` and `get` becomes `contacts.get`.
- **Explicit name map (`tools: { ... }`)**: Use an object map when a tool has a nonstandard vendor operation name, when registering a qualified second tool on the same route (such as `files.own.list`), or when exposing tools as lazy getters (`get "customers.contacts.list"() { return tool({ ... }); }`). Generated `tools.gen.ts` files use a getter per operation so calls that load connector code can skip unrelated tools. Plain tool values and any tool referenced by an event or sync are evaluated on module load.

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
  catalog: { category: "Finance and accounting", tags: ["Billing"] },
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

For an event or sync, prefer a typed reference such as `action: list` when you register the tool directly in an array or name map. For a lazy getter, use its string name, such as `action: "customers.contacts.list"`. This keeps registration from evaluating unrelated generated tools.

A tool's canonical name splits into its family and action: `customers.contacts.list` belongs to contract `acme-billing.customers.contacts@1` with action `list` (used by App connector bindings; see [Using a connector](#using-a-connector)).

### Updating an existing connector

Keep registered tool names stable. Grants, workflows, App bindings and saved tool choices refer to those names. Switch to array registration only when the derived names match. For client connectors, [propose the updated draft](#updating-a-client-connector) under the same ID.

Release connectors such as Google Workspace and Microsoft 365 use `(ctx, args)` for tools, events and syncs. Client connectors use the same signature for tools. They cannot declare events or syncs.

| Before | Current SDK |
| --- | --- |
| Connector `name` (stable ID) and `title` (display name) | `id` and `name`, respectively |
| `catalog.group` and `catalog.categories` | `catalog.category` and `catalog.tags` |
| Tool `handler(args, api, call)` | `handler({ api, call }, args)` |
| Event `poll({ args, cursor }, api)` | `handler({ api, cursor }, args)` |
| Sync `read({ args, checkpoint, mode }, api)` | `handler({ api, checkpoint, mode }, args)` |

Auxiliary callbacks keep their direct `api` parameter: write recovery `find(args, api, call)`, sign-in `addresses.handler(api)`, place listings `list({ cursor, deadline, requests }, api)` and content reads `read({ ids, args, deadline }, api)`.

Before publishing or proposing a new version, check the operations that existing Apps and workflows use. Keep the same argument and result shapes, routes, resource bindings and access requirements. Review OAuth scopes and vendor behavior separately — matching schemas alone cannot establish compatibility.

[Regenerate OpenAPI tools](#generating-tools-from-openapi) from the pinned spec with the same options. For a client draft, replace only `tools.gen.ts` with that output and check the draft again; creating another connector from the spec assigns a new ID. The generator emits `http.get` for direct reads it can express without changing validation or response handling, and function handlers for everything else.

## Tools

`tool()` declares one vendor operation:

- `description`: plain description for tool selection (<= 2,000 chars).
- `args`: strict `v` object shape. Unknown arguments are rejected before execution.
- `returns`: object schema. Output is validated against it before leaving the isolate; invalid output fails the call without returning data.
- `readOnly`: `true` for reads, `false` for writes.
- `reach`: widest audience any call can reach — `"own"` (the caller alone), `"company"` (shared company data), `"others"` (external or other people, e.g. sending messages), or `"conversations"` (what other people said where the caller participated, e.g. chats or transcripts).
- `paid`: optional `true` when each call incurs direct per-call vendor spend. See [Paid tools](#paid-tools).
- `routes`: required for function handlers (omitted for declarative `http.get` handlers). Each entry is `"METHOD /path"` under `base`, or `"METHOD host/path"` when the connector declares multiple hosts. At most one route may be a write (non-`GET`/`HEAD`). Path parameters that fill a whole segment (`/deals/{id}`) must be typed in `args` as `v.string().segment()`, a number, or segment-safe literals/enums; parameters embedded inside literal text (`/items('{id}')`) follow egress's looser segment rule and are checked by `ctx.api` before sending.
- `resource`: optional string argument naming the target record (e.g. `"customer"` or `"mailbox"`). A permission scoped to one record binds any path parameter of that name to the granted record.
- `scopes`: OAuth scopes required by this tool, chosen from those declared in `auth`.
- `redirects`: for a tool's own `GET` routes, allowed one-hop redirect hosts as `*.<host>` (single wildcard label), e.g. `{ "GET /customers/{customer}/files/{file}": ["*.storage.acme-billing.test"] }`. Egress follows one matching redirect without sending credentials; all other redirects are refused.
- `handler`: either a declarative `http.get(...)` direct read or an `async (ctx, args) => ...` function.

Type every known vendor field explicitly. Any free-form `v.json()` in a connector must carry a comment on the immediately preceding line explaining why; the linter refuses undocumented `v.json()`.

### Declarative GET vs TypeScript handler

Use `http.get(...)` for a direct single-request read, and an SDK TypeScript handler (`async (ctx, args) => ...` with `routes`) whenever a tool needs custom request or response logic:

| Need | Declarative `http.get(...)` | TypeScript handler (`async (ctx, args) => ...`) |
| --- | --- | --- |
| Single read-only `GET` returning JSON matching `returns` or cursor `page(Item)` | Yes (omit `routes` and `redirects`) | Allowed, but unnecessary |
| Writes (`POST`/`PUT`/`PATCH`), `HEAD`, or multiple requests | No | Required |
| Redirects (`redirects`), custom `headers`, or file/byte responses (`answersFile`, `as: "bytes"`) | No | Required |
| Enum/literal args, computed query values, or `countedPage`/custom envelopes | No | Required |
| Response reshaping, filtering, `ToolError` checks, `find`, or `ctx.call.changed` | No | Required |
| Execution path | Shared Grasp runner when eligible, otherwise the connector's TypeScript handler | Fresh isolate for customer code. Only audited built-ins can reuse an isolate. See [Runtime boundaries](#runtime-boundaries). |

### Declarative reads

For direct `GET` reads with no custom logic, pass `http.get(...)` as `handler` and omit `routes` and `redirects`:

- **Exact output:** `handler: http.get("/contacts/{id}")` with `returns: Contact` fetches the route (binding `{id}` from `args`), drops unknown vendor fields, and validates the response against `returns`.
- **Paged list:** `handler: http.get("/customers/{customer}/contacts", { query: ["cursor"], items: "data", next: "next_cursor" })` with `returns: page(Contact)` forwards the named query args and maps the vendor's envelope fields into `{ items, next }` (requires `page(...)` with distinct `items` and `next` field names).

Every argument in `args` must bind to a path parameter or a `query` field:

- **Path parameters:** required non-nullable strings or numbers; use `v.string().segment()` for a whole path segment.
- **Resource IDs:** if `resource` is declared, it must match the authorized value unchanged (avoid transforms such as `trim()`).
- **Query fields:** strings, numbers, booleans or arrays of those types (use a function handler for enum or literal arguments).

### Function handlers

When a tool writes, sends multiple requests, follows redirects, sets custom headers, reads files/bytes, handles vendor-specific errors or reshapes data, declare `routes` and write `handler: async (ctx, args) => ...`:

- `ctx.api`: the route-constrained HTTP client (`get`, `head`, `post`, `put`, `patch`).
- `ctx.call`: call metadata (`key`, `stamp`, `confirmed`, `files`, `changed`).
- `args`: validated input arguments.

Reject calls that fail domain or permission checks by throwing `new ToolError(message, { code })` (for example `code: "access_denied"` or `code: "invalid"` for validation `v` cannot express). Throwing a `ToolError` before sending a write marks the call as failed with nothing performed; any other thrown error fails a read or leaves a write's outcome unknown.

### Pagination

List tools return `page(Item)` (`{ items: Item[], next: string | null }`), where `next` is the cursor for the next page or `null` after the last page. When a vendor paginates by integer page number, use `countedPage(Item)` (`{ items: Item[], next: number | null }`).

### Classification and safety rules

`readOnly` and `reach` determine a tool's permission class, which admins enable per organization or team:

| `readOnly`       | `reach`         | Class            | Default state        |
| ---------------- | --------------- | ---------------- | -------------------- |
| `true`           | `own`           | `read-own`       | Enabled for everyone |
| `false`          | `own`           | `change-own`     | Enabled for everyone |
| `true`           | `company`       | `read-company`   | Off until enabled    |
| `false`          | `company`       | `change-company` | Off until enabled    |
| `true`           | `conversations` | `read-others`    | Off until enabled    |
| `false`          | `conversations` | `reach-others`   | Off until enabled    |
| `true` / `false` | `others`        | `reach-others`   | Off until enabled    |
| Refused by rules | Any             | `never`          | Cannot be enabled    |

At build time, Grasp inspects each tool's name, arguments and route paths (both as written and lowercased, so `notes.sEnd` matches `send`) and refuses any connector that under-declares risk:

- **Read-only checks:** A `readOnly: true` tool may declare only `GET`/`HEAD` routes and must not use mutating or delivering verbs in its name or route path (`send_message` or `GET /api/chat.postMessage` is refused).
- **`reach: "others"` is required for:**
  - Any tool with recipient/person arguments (`to`, `recipients`, `attendees`, `cc`, `email`, callback fields).
  - Writes named for delivery (`send`, `notify`, `reply`, `publish`), invitation responses (`events.accept`, `events.decline`), or creating user-facing items (comment, notification, announcement, post, reply, SMS — though tending to existing items like `notifications.markRead` is a normal change).
  - Writes with send/notify flags or enums (`sendNow`, `notifyAttendees`, `sendUpdates: ["all", "none"]`).
  - Writes targeting a channel, user, assignee, watcher, record owner ID (`owner_id`, `ownerIds`), or URL (except a mail tool's own mailbox `resource`; see [Mail](#mail)).
  - Any chat or mail write visible to others (`chat.createMessage`, `chat.react`, `messages.pin`).
  - Write routes whose path delivers (`POST /me/sendMail`) or appends to a collection of messages, comments, replies, reactions, or chat pins (`POST /repos/{owner}/{repo}/issues/{number}/comments`, `POST /chats/{chat}/messages`, `POST /docs/{doc}/comments:batchCreate`, `POST /chats/{chat}/messages/{message}/reactions`, `POST /chats/{chat}/pins`, ignoring trailing version/action modifiers like `/batch`, `_v2`, `/create`, `.add2`, `/new`). Single-item edits (`PATCH /messages/{message}`), read-only custom methods (`POST /messages:search`, `messages:batchGet`, but not `getOrCreate` or `get:create`), and template collections (`/emailTemplates`, `/saved-replies`) are exempt.
  - **Draft exception:** `mail.createDraft` may take `to` without `reach: "others"` unless an argument schema offers a send mode (via enum, `const`, `anyOf`, `oneOf`, `allOf`, `$ref`, `items`, `prefixItems` or `patternProperties`) or the path delivers (`createReply` is allowed for `create_reply_draft`, `reply` is not). Sorting writes (`mail.label`) keep their declared reach.
- **`never` (always refused):** Deleting (`DELETE` routes are forbidden), sharing and permission changes, mail forwarding/rules, settings, and payments (including invoices, refunds, purchases, subscriptions and transfers — even read-only `GET /customers/{customer}/invoices` is refused).
- **Dynamic dispatch guard:** At call time, a top-level argument named `action`, `operation`, `op`, `command`, `method`, `verb`, `tool` or `function` (case-, `_`- and `-`-insensitive) is checked when its value (or list item) is a plain token without spaces, paths or URLs. Values matching a `never` word (`{ action: "delete_user_permission" }`, `{ method: "DELETE" }`, `{ operation: "filter" }`, `{ op: "clear" }`, `{ op: "reset" }`) are refused while safe values (`{ action: "list" }`) remain callable.

### Paid tools

Mark tools that incur per-call vendor charges with `paid: true`:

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

A paid tool keeps its class and `readOnly` flag, with these guardrails:

- In chat, every call is held for explicit confirmation with a cost notice (confirming one call never approves others).
- User tool permissions allow only off or ask-each-time (never auto-allow); bulk-enabling reads skips paid tools, new connections leave them off, and previously allowed reads are refused until re-enabled as ask-each-time.
- Paid tools cannot carry `event`s or `sync`s (refused at build time) and are never called or suggested by Home.
- Calls from Apps or workflows run without interactive holds once an admin grants the binding permission.

## The mirror rule

Connect's build enforces vendor mirroring on every release connector with tools of its own (hand-written or OpenAPI-generated). MCP server connectors keep their server's tool names and are exempt.

- **One tool per operation:** Each tool has one primary route — its single write route if it has one, otherwise its first declared read route. Any additional routes must be `GET`s (for pre-write checks or `find`).
- **Canonical naming from the route:** The family is the route's literal path segments joined by dots (excluding `base` and version segments such as `v1`). A `.json` at the end of the path is ignored in the name and kept in the route, so `GET /customers/{customer}.json` is `customers.get`. The action follows from method and shape:
  - `GET` on a collection returning `page(...)` or `countedPage(...)` -> `list`
  - `GET` on an item (ending in a path parameter) -> `get`
  - `POST` on a collection -> `create`
  - `PATCH` or `PUT` on an item -> `update` For example, `PATCH /customers/{customer}/contacts/{contact}` is `customers.contacts.update`.
- **Nonstandard operations:** When the method and path do not imply a standard action (e.g. `PUT /customers/{customer}/notes`) or the path cannot be named mechanically, use the vendor's operation name via an explicit `tools` map. When vendor operation metadata (`openapi` or `operations.json`) identifies the trailing literal of a `POST` or list route as the operation name, that literal becomes the action (`POST /customers/{customer}/contacts/merge` with vendor name `contacts.merge` becomes `customers.contacts.merge`; without it, `customers.contacts.merge.create`).
- **Qualified second tool on one route:** Permitted only when one route serves distinct classes or scopes (for example, `files.own.list` beside `files.list`). The single qualifier sits directly before `list`, `get`, `create` or `update`, cannot be a standard action or version, and cannot lower the tool's ruled class (`events.draft.create` taking attendees beside `events.create` is refused). OpenAPI-backed connectors always have one tool per operation.
- **Vendor names file:** Hand-written connectors may keep `operations.json` beside their entry, generated via `node scripts/connector-operations.ts <connector entry> [<spec URL>...]`. It must name only the routes its tools derive from.
- **Vendor vocabulary and narrowing only:** Keep the vendor's argument and field names (except lists always return `page(item)` / `countedPage(item)`). A tool may narrow an operation (fewer args, fixed parameter values, fewer output fields, pre-write reads) but may not rename or reshape fields. When `openapi` is declared, every route must exist in the spec and is checked field by field.
- **No `DELETE` routes.**

## HTTP client and error mapping

`ctx.api` exposes `get`, `head`, `post`, `put` and `patch`. Each call targets a route string exactly as declared (`ctx.api.get("/customers/{customer}/contacts", { path, query, headers, body, contentType, returns, as })`):

- **Path and query:** `{name}` parameters come from `path` (validated against egress segment rules before sending); `undefined` and `null` values in `query` are omitted. Undeclared routes fail before anything leaves.
- **Body and content type:** By default `body` is serialized as JSON. Set `contentType` (an RFC 9110 media type such as `"text/markdown"`) to send a raw `string` or `Uint8Array` body; bytes always require `contentType`.
- **Response parsing:** With `returns`, the JSON response is validated and unknown vendor fields are stripped. Without `returns`, the result is `unknown` (parsed JSON, or text if non-JSON). With `as: "bytes"` (no `returns`), the result is a `Uint8Array` within connect's response size limit.
- **Custom headers:** `headers` accepts lowercase header names and visible ASCII + space values (e.g. `if-match`, `prefer`). Headers controlled by egress, routing or the body are refused: `authorization`, `proxy-authorization`, `cookie`, `host`, `connection`, `content-length`, `content-type`, `transfer-encoding`, `te`, `upgrade`, `forwarded`, `x-forwarded-*`, `x-http-method-override`, `x-http-method`, `x-method-override`, `x-original-url`, `x-rewrite-url` and `grasp-egress`.

**Single-write rule:** A call may send at most one write request, and it must be its last request. Starting a write while another request is in flight, or sending any request after a write, is refused by both `ctx.api` and connect's egress (including direct `fetch`). Once a write leaves, answering early, sending another request, or claiming nothing happened (without a vendor `429` or `403` refusal) marks the call's outcome unknown. Requests blocked before a write fail as not performed so callers can safely retry.

**Vendor error mapping (`errors` on `defineConnector`):** By default connect reads error codes from `{ error: { code } }` (or `{ code }`), maps `400`/`422` to `invalid`, `429` to `throttled`, `401`/`403` to `access_denied`, `404` to `not_found`, and `410` to `gone`. Override per vendor with:

- `code(body)`: extracts the vendor error code string.
- `invalid`: array of HTTP statuses that mean invalid input.
- `isThrottled(status, code)`: identifies non-`429` rate limits.
- `isServiceOff(status, code)`: maps a `401`/`403` to `service_off` (API disabled for Grasp's app; resolved by Grasp support, no reconnect prompt).
- `isOrgBlocked(status, code)`: maps a `401`/`403` to `org_blocked` (disabled by the company's vendor admin, e.g. `domainPolicy`; no reconnect prompt).

Grasp does not attach automatic recovery behavior to `410` (`gone`) because a vendor may mean either a deleted item or an expired sync token; sync handlers inspect `error.details?.code === "gone"` (or `error.reason`) and throw `restart` when appropriate. A `410` matched by `invalid` or `isThrottled` keeps that classification instead.

## Recoverable writes, provenance and audit

### Write recovery

If a write's response is lost (timeout or dropped connection), its outcome is unknown and connect never retries it by default. Declare recovery with one of two mutually exclusive options:

- `repeatable: true`: resending the write is safe (idempotent state update, or vendor deduplicates on `ctx.call.key`). Connect may retry it.
- `find: async (args, api, call) => ...`: read-only lookup invoked instead of re-sending the write. Notice `find` keeps the `(args, api, call)` signature, where `api` allows only the tool's read routes and `call.key` is the non-null effect key. Tag the write with `ctx.call.key` in `handler`, and return the handler's normal output from `find` if the effect exists, or `null` **only** if it certainly did not occur.

```ts write-tools.ts
import { tool, v } from "@grasp-os/sdk/connector";

const Contact = v.object({
  id: v.string(),
  name: v.string(),
  title: v.string(),
});

/** Sets a contact's title: sending it twice changes nothing. */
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

/** Adds a contact, tagged with the call's key, so connect can find it. */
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

- **Read provenance:** Connect automatically extracts record IDs from read tool outputs — either each element's `id` in `items` (lists), or the top-level `id` (single-record reads; string or finite number). Return records unwrapped rather than inside vendor envelopes (`{ success, data: { id } }`). Writes record no read provenance.
- **`answersItem: true` and `idField`:** Mark single-item reads (messages, pages) with `answersItem: true` so missing IDs fail the call and core can track personal reads as Brain sources. If the vendor names the top-level string ID field something other than `id` (such as `spreadsheetId`), set `idField: "spreadsheetId"`.
- **Write audit diffs:** Call `ctx.call.changed({ before, after })` at most once during a write handler to record before/after values (<= 256 KiB JSON). Calling it twice, exceeding 256 KiB, or returning an invalid output after a write leaves the call's outcome unknown.

## Confirmation cards

Write tools can declare `describe` (`title` and `fields`) to format the confirmation card shown when a call is held for approval. Values are displayed verbatim from `args`, and the card warns the user if any argument is omitted from `fields` — list every argument that affects the write. `ctx.call.confirmed` indicates whether a person confirmed this call on a card. Connect renders `describe` and `describe.shows` only for connectors bundled in Grasp's release (from the release's own manifest copy).

```ts notes-tools.ts
import { tool, v } from "@grasp-os/sdk/connector";

/** Replaces a note on a customer, unless someone changed it since. */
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

For writes that create an email, calendar event or task, add `describe.shows` with property-name paths from `args` to render a structured preview card (lists along a path are traversed only for address fields, never single values; paths that cannot yield text fail the build; malformed runtime values such as invalid dates, empty recipients or mismatched event time zones fall back to field rows):

- `kind: "email"`: `to`, `subject`, `body` (optional: `cc`, `bcc`).
- `kind: "event"`: `title`, `start`, `end` (optional: `startDay`, `endDay`, `startTimeZone`, `endTimeZone`, `attendees`, `location`, `notes`). Both ends must be dates (`YYYY-MM-DD`, or via `startDay`/`endDay`) or both times (wall-clock `YYYY-MM-DDTHH:MM[:SS[.fff]]` or RFC 3339 with offset) in matching zones and offsets.
- `kind: "task"`: `title` (optional: `due`, `notes`).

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

- **Returning files (`answersFile: true`):** Declare `as: v.enum(["text", "base64"])` in `args` and return `{ name, contentType, encoding, content }` using `contentAs(bytes, args.as)` (throws `ToolError` with `too_large` past the read size limit). Use `checkReadable(size)` to reject oversized files before downloading, and `fromBase64` / `toBase64` when vendors wrap file bytes in JSON. Workflows can store the result directly as a run file.
- **Accepting files (`takesFiles: true`):** Use the SDK's `attachments` schema as `args.attachments` (names, types, sizes, SHA-256 digests). Connect verifies every file's size and digest before calling the handler; read the verified bytes with `attachedFiles(args.attachments, ctx.call)`.

```ts file-tools.ts
import {
  attachedFiles,
  attachments,
  contentAs,
  tool,
  ToolError,
  v,
} from "@grasp-os/sdk/connector";

/** Reads a file on a customer, which the vendor serves from its storage. */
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

/** Puts one file on a customer, under the file's ID. */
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

Always parse or serialize HTML, XML, ZIP archives, MIME messages and mail address headers with `@grasp-os/sdk/connector/formats` rather than hand-rolled parsers. It is a separate entrypoint so only connectors that import it bundle its parsers (importing it includes all of them):

- `readHtml(html)`: spec-compliant browser HTML parser (`htmlNamespace` distinguishes HTML from SVG/MathML). Rejects nesting > 512 or element/attribute amplification past input length with `ToolError` (`too_large`).
- `readXml(xml, { open, close, text })`: strict XML 1.0 + namespaces event parser. Rejects malformed XML or DTDs (`invalid`) and nesting > 128 (`too_large`).
- `unzip(bytes, wanted)`: extracts requested entries by `name` and declared unzipped `size` up to 32 MiB combined (`too_large`; non-ZIP fails with `invalid`). Note that CPU usage during inflation is bounded by the isolate CPU limit.
- `zip(files)`: writes deterministic ZIP bytes.
- `mimeMessage(message)`: builds RFC 5322 message bytes with text/HTML body and optional `attachedFiles`. Validate addresses with `v.string().email()`, pass `ctx.call.stamp`, and check threading IDs with `isMessageId(value)` before setting `inReplyTo` or `references`.
- `addressesOf(header)`: strict RFC 5322 address header parser (including obsolete forms and groups; decodes encoded words; preserves address case; returns `[]` on invalid headers or `undisclosed-recipients:;`).

## Mail

Release connectors that touch email declare `mail` on each mail tool:

- `mail: true`: reads email, or sorts/modifies a mailbox without mailing anyone.
- `mail: { recipients: [...] }`: sends or drafts email, naming the args that hold recipient addresses (directly or inside objects).

A mail tool's `resource` is its mailbox argument (whatever the vendor calls it). Platform mail rules enforce that:

- Chat agents reach only the connection's own mailbox or an admin-configured shared mailbox addressed by email (aliases like `me` are refused with `connect.mailbox_not_address`).
- Sorting writes (`mail: true`) do not automatically escalate to `reach: "others"` unless a route path delivers.
- Confirmation cards for writes flag when the turn read mail from outside the company.
- Core records workflow-sent mail and its recipients. When `ctx.call.stamp` is non-null, mail tools must attach it to the outgoing message or draft as the `stampHeader` header so watched mailboxes recognize run-sent mail.

`mail` declarations are trusted only for release-bundled connectors; client connectors cannot declare `mail`.

## Authentication

Connect runs sign-in and stores all credentials outside connector code. Four schemes are available under `auth`:

- `auth.apiKey({ header, prefix?, hosts?, account, ownReader? })`: sends a pasted key in `header` (after optional `prefix`, e.g. `"Bearer "`).
- `auth.oauth2({ authorizeUrl, tokenUrl, revokeUrl?, revokeByHand?, scopes, hosts?, account | idToken, ... })`: OAuth 2.0 authorization code with PKCE and refresh. Deployment environment config holds Grasp's OAuth client ID and secret by `provider` name — never in connector source. Without `revokeUrl`, disconnecting deletes tokens only; `revokeByHand` links admins to the vendor's connected-apps page when revocation fails.
- `auth.fields({ fields, account, headers, check, hosts? })`: shared admin connections sending multiple user-supplied fields in headers. See [Multi-field header sign-in](#multi-field-header-sign-in).
- `auth.login({ fields, account, request, token, expiresIn?, hosts? })`: shared admin connections exchanging credentials for a session token or cookie. See [Session logins](#session-logins).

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

`account` specifies a `GET` to a credential host using the new token/key, plus JSON Pointers to the account's stable `id` and optional `name` and `email`. A vendor-vouched `email` allows personal connections; without it, connections are shared and admin-only.

### Credential hosts and response scrubbing

When a connector declares multiple `hosts`, `auth` must list `hosts` — the subset that receives credentials (including the `account` lookup host). Requests to other declared hosts and redirect targets go without credentials.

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

Rate limits from a credential host (or a route's redirect target) pause the connection for all callers; rate limits from non-credential hosts fail the call as `unavailable` without pausing the connection. Before connector code sees a response, connect removes `Set-Cookie`/`Set-Cookie2` and scrubs exact, bare and JSON-escaped credential copies from response headers (not bodies).

### Per-connection host templates

Use host templates in `hosts` when each connection targets a different vendor subdomain or server:

- `{name}.<host>`: single DNS label before a fixed suffix (e.g. `{company}.acme-billing.test`).
- `{name}`: whole host (e.g. an on-prem server) — supported only with `auth.apiKey`, `auth.fields` or `auth.login`, and only for shared admin connections.

Connector code never learns the concrete host: routes reference the template, connect substitutes it on egress, and raw `fetch` uses `.invalid` placeholders (`company.acme-billing.test.invalid`, `host.invalid`).

- For `apiKey`, `fields` and `login`, the admin enters a bare lowercase DNS hostname (punycode `xn--` for IDNs) in the Connectors form. IPs, schemes, ports, paths, non-matching suffixes, private networks, cloud metadata addresses, address-carrying wildcard DNS and Grasp's own hosts are refused at connect time and re-checked on every request.
- For `oauth2`, `hostsFrom` maps each template to a JSON Pointer in the token response (pointing to a host or HTTPS origin), and the account must use `account` lookup (not `idToken`).

Resolved hosts are sealed with the credential — moving to another host creates a separate connection.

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

`auth.fields` collects multiple plain `v.string()` inputs for shared admin connections (such as HTTP Basic or key + secret + account number) and injects them into headers on egress:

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

- `account` names the non-secret identifier field shown in the UI; all other fields are stored as secrets.
- `headers` (<= 16 entries, lowercase names, no routing/body headers — same restriction as `auth.apiKey.header`): each value is a whole-field placeholder (`"{administration}"`), a brace-free constant, or `{ prefix?, base64 }` (UTF-8 base64 after `prefix`). Every declared field must appear in at least one header; fields are never interpolated as plain text. Direct header and `account` fields must be visible ASCII with internal spaces only; base64-only fields accept arbitrary text.
- `check` runs one `GET` on a credential host when connecting and keeps the connection only if the JSON response contains a string or number at `holds`.

### Session logins

`auth.login` exchanges admin-supplied plain `v.string()` fields for a session token or cookie on shared connections, re-authenticating automatically when sessions expire:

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

- `request`: HTTPS `POST` (no query string) to a credential host with `json` or `form` body. Every field must be sent via whole-value placeholders (`"{password}"`) or constants — never string-spliced.
- `token`: `{ from, header, prefix? }` (JSON Pointer to token) or `{ cookie }` (extracts that cookie name only, ignoring `Domain`/`Path` and all other cookies).
- `expiresIn`: optional JSON Pointer to lifetime in seconds (falls back to JWT `exp`, else 1 day; always clamped between 2 minutes and 1 day).
- **Failure and retry rules:** A `400`/`401`/`403` login deletes stored fields and marks the connection as needing sign-in. A `5xx`/`408`/network failure keeps fields and pauses for 1 minute (or `retry-after`, up to 1 hour). Any other non-session response (`2xx` without token, redirect, `404`/`422`/`429`) pauses from 1 minute up to 1 hour based on elapsed time since expiry/last good login. On a `401` during an API call, connect re-logs in once (at most once every 2 minutes), replays `GET`/`HEAD` requests, and returns `401` to write callers without replaying the write.
- Release connectors using `auth.login` or `auth.fields` show one form input per field (labelled with the declared field name, untranslated; `account` visible, others masked) and may connect over the company network.

### Suite OAuth

For multi-tenant suites whose accounts belong to an organization's tenant (`microsoft` Entra GUID or `google` hosted domain), `auth.oauth2` supports tenant pinning and suite-level options:

- `tenant`: `"guid"` or `"domain"`. Connect substitutes `{tenant}` (lowercase) in endpoint paths (never hosts), `params`, and `idToken` issuer/claims.
- `refusedTenants`: lowercase tenant values rejected outright (e.g. consumer/personal account tenants).
- `params`: extra authorization parameters (cannot override redirect URI, state, PKCE, client, scopes or response mode).
- `idToken` (alternative to `account`): reads account identity from the OpenID ID token, verifying exact `issuer`, `claims` (case-insensitive or `true`), `sameIssuer` (absent or equal to `issuer`), `subject`, `name`, `email`, and optional `userinfo` re-verification on token renewal.
- `rights`: maps scopes to `signIn` (always requested), tool `classes`, `implied` transitive scopes (acyclic), and `sharedMailbox` (`reach` requires `reach-others`). Requires RFC 6749 §3.3 scope list in token responses; enabling a new class prompts affected connections to reconnect.
- `scopePrefix`, `scopeAliases` (for `openid`, `profile`, `email`, `offline_access`), `renewalRequires` (subset of `signIn` when `rights` is set), and `grant: "account"` (avoids revoking old tokens while the same account holds a live grant).
- `extraGrants` (release connectors only): separate read-only admin connections (`directory`, `documents`) with dedicated deployment OAuth clients, exact `scopes`, `requires`, and optional `anyTenant` (`at`, `claim`, `params`) on `directory`.
- `ownReader`: `"address"` or `"subject"` — how the signed-in account appears in Brain item `readers` (required for `brainItem` syncs; also supported on `auth.apiKey`).
- `addresses` (release mail connectors only): `{ routes, handler: async (api) => ({ receives, sends }) }` (note: callback takes `api` directly) read on connect to record vendor-verified addresses for the account (<= 64 KiB per response, <= 10 s total; failures keep previous addresses).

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

To expose a vendor's MCP server, pass `mcp` to `defineConnector` instead of `hosts`, `auth`, `tools` and `events`. Tools come from the server's `tools/list` and are classified by Grasp's tool rules.

```ts tracker.ts
import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "tracker",
  name: "Tracker",
  catalog: { category: "Projects and tasks", tags: ["Issue tracking"] },
  mcp: { url: "https://mcp.tracker.example/mcp", registration: "dcr" },
});
```

`mcp.url` must be HTTPS without credentials, query or fragment (plain `http` is allowed only with `network: "company"` on URL-added connectors). `registration` is one of:

- `"dcr"`: dynamic client registration on first connection.
- `"client"`: admin enters the company's vendor OAuth client ID and secret (stored sealed, never in source). Re-entering the client or changing `mcp.url` drops tokens without revoking them and prompts users to sign in again. Pin the vendor's sign-in in `oauth`, as for `"grasp"`, unless its endpoints differ per customer.
- `"grasp"`: uses Grasp's registered OAuth app from deployment env `APP_OAUTH_CLIENTS` under `connector:<id>` (falling back to `"client"` if unset). Must pin exact vendor metadata URLs in `oauth` (`issuer`, `authorizationEndpoint`, `tokenEndpoint`, optional `revocationEndpoint`) so Grasp's secret is never sent to unexpected endpoints.
- `{ header: "X-Api-Key" }`: per-user API key sent in that header.

A pinned sign-in must match the vendor's metadata exactly, for Grasp's app and for a company's client alike: connect refuses any other issuer or endpoint before it sends the client's secret. A connector already set up at another sign-in stops using its client: users sign in again, after an admin re-enters the company's client where it uses one. Where `oauth` leaves out `revocationEndpoint`, one the vendor's metadata names is ignored and disconnecting only deletes the tokens in Grasp. With a company's client and no `oauth`, a revocation endpoint is used only on the token endpoint's host. With `"dcr"`, Grasp revokes wherever the metadata says.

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
    },
  },
});
```

Mark paid MCP servers with `paid: true` or `paid: { except: [...] }` (listing only free tools so newly added or renamed vendor tools default to paid):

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

`network: "company"` (URL-added connectors only) reaches an internal MCP server exclusively over the deployment's company network with shared connections and `{ header }` authentication.

Before adding a vendor MCP server to a release, inspect it from the repo root (set `MCP_CHECK_TOKEN` or `MCP_CHECK_HEADER="Name: value"` to list tools and classes):

```sh
node scripts/connector-entry-check.ts https://mcp.tracker.example/mcp
```

## Generating tools from OpenAPI

Generate mirror-compliant tools from an OpenAPI 3.x or Swagger 2.0 spec (JSON or YAML, <= 16 MiB, valid HTTPS server) from the repo root:

```sh
node scripts/connector-openapi.ts packages/connectors/acme-billing/src \
  https://api.acme-billing.test/openapi.yaml --reach company
```

Options:

- `--reach own|company|others`: default reach (defaults to `others`; tool rules may still require higher reach).
- `--scheme <name>`: pick a security scheme (defaults to OAuth 2.0 when available). Non-bearer HTTP schemes (e.g. `basic`) emit no `signIn`; declare `auth.fields` by hand. Query/cookie API-key operations are skipped.
- `--methods GET,...`: restrict generated HTTP methods.
- `--file <path>`: read a local downloaded spec without fetching (query/fragment/credentials are stripped from the recorded source URL).
- `--server <URL>`: override the spec's server URL (supports `{name}.<host>` templates, refuses bare `{host}`).
- `--list <property>` and `--page <parameter>`: map untyped or cursorless list endpoints to `page`/`countedPage`.

The generator saves the spec (`openapi.yaml` or `openapi.json`) and writes `tools.gen.ts` exporting `openapi`, `hosts`, `base`, `signIn` and `tools` (a lazy getter map). Never hand-edit `tools.gen.ts` — re-run the generator instead. Your entry passes these into `defineConnector`, adding `id`, `name`, `auth` (with `account`), and optional `events`, and adds no extra tools outside the spec. Include `catalog` for a built-in connector only.

Connect's build verifies the spec SHA-256 against `openapi.sha256`, checks `base` and host alignment, and checks every tool against its spec operation field by field. Skipped operations (`DELETE`, payments, untypeable or unnameable routes) are printed with reasons; untyped fields become `v.json()`, and untyped whole responses become `{ answer }`. Client connectors built in Grasp cannot declare `openapi.server` or `openapi.list`.

## Recorded fixtures

Connectors can keep real vendor responses beside their entry in `fixtures.json`. During connect's build, every case is replayed on `workerd` against the built bundle with the fixture as its sole network. The build fails if outputs or requests diverge, if pagination loops or fails to terminate, if a list records only one page, or if an error case fails with the wrong error code.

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

Case fields:

- `tool` and `args`: read-only tool only (writes are never recorded). Pass IDs, never personal data, in `args`.
- `cursor`: for list tools, the argument carrying `next`. Recording follows up to 10 pages and requires at least 2 pages to verify pagination.
- `error`: expected failure code (`invalid`, `access_denied`, `service_off`, `org_blocked`, `not_found`, `gone`, `conflict`, `throttled`, `unavailable`, `failed`).
- `personal` / `secret`: narrow field names for PII and non-connection secrets (omit `secret` when unused; avoid numeric-only fields like postcodes in `personal`).

Binary responses, undeclared-host downloads, and non-deterministic requests (current timestamps, random nonces) cannot be recorded.

**Privacy and scrubbing rules:** Always record against a Grasp-owned test account containing made-up data and review diffs like code. As a second layer of defense, the recorder enforces:

- Request headers are dropped; response headers keep only `content-type`, `link` and `retry-after`.
- Connection credentials (API keys, OAuth tokens, non-account `auth.fields` values and derived headers, `auth.login` tokens/cookies) are **never** scrubbed — any appearance (raw, percent-encoded, JSON-escaped or base64) aborts recording. A mid-recording session re-login also aborts.
- `secret` values are replaced with `[credential]` (values < 8 chars only when matching a whole JSON value).
- `personal` strings (in JSON) and email addresses (anywhere) are replaced consistently with `person-1` / `person-1@example.com` (as whole JSON values and as word-bounded substrings >= 4 chars in text).
- Any unredactable leak (e.g. inside a base64 cursor) aborts recording. Final case outputs are re-generated by replaying the scrubbed recording and re-checked for leaks.

Record from the repo root (load `RECORD_CREDENTIAL` from an env file or secret manager rather than shell history; pass JSON for `auth.login`/`auth.fields`):

```sh
RECORD_MADE_UP_DATA=yes \
RECORD_CONNECTOR=packages/connectors/acme-billing/src/index.ts \
RECORD_CREDENTIAL=<credential> \
vp test run --project @grasp-os/connect test/fixtures.live.test.ts -u
```

## Events

Events let workflows start on external changes (release connectors only). Declare them with `event()` inside `defineConnector`'s `events` map. Connect serves them via MCP Events (`events/list`, `events/poll`) on the connector's TypeScript execution path, with permissions and egress scoped per poll.

`event()` fields:

- `description`: short English sentence describing what happened (<= 2,000 chars; snapshotted on triggers when added).
- `action`: either a **typed read-only tool variable** registered on the same connector (e.g. `action: list`) or its **string tool name** (e.g. `"customers.contacts.list"`). Must be a non-paid, read-only tool on the same connector. Polls inherit that tool's routes, credential hosts and permission; triggers only fire when granted read access to that tool.
- `args`: optional strict `v` object. If `action` declares a `resource`, `args` must require it as a string; all other arguments must be optional.
- `payload`: strict object schema with no `v.json()`. Keep occurrences small (<= 16 KiB JSON); workflows fetch full records with tools.
- `handler: async (ctx, args) => ...`: receives `ctx.api`, `ctx.cursor` (`string | null`), and validated `args`. Returns `{ events, cursor, hasMore, truncated? }`.

**Polling contract:**

- Polls are stateless: store position in `cursor` (<= 4 KiB).
- When `ctx.cursor === null`, return `{ events: [], cursor, hasMore: false }` positioned past all existing records (no backfill).
- For timestamp-based APIs that re-return items at the boundary timestamp, store short ID digests (e.g. 8-byte SHA-256 hex) beside the timestamp in `cursor` so cursor size stays bounded.
- Each occurrence has `{ id, timestamp, data, version? }`: `timestamp` is RFC 3339; `id` + `version` percent-encoded must be <= 512 chars. Include `version` (e.g. `updated_at`) when multiple updates to one record should emit distinct events.
- Return <= 100 events per poll. Set `hasMore: true` to schedule an immediate follow-up poll, and `truncated: true` if the vendor dropped history between cursors (audited).
- Each poll has a 10-second budget (shared across a connector's polls per sync cycle). Individual malformed or oversized occurrences are dropped and counted (with user notification and audit) so one bad record never stalls the cursor; truncate untrusted free text to `payload` limits. Structural errors (bad cursor, > 100 events) fail the whole poll without advancing the cursor.

This example assumes the vendor returns the oldest records first, includes the boundary timestamp and uses one fixed-width UTC format for every timestamp. Fewer than 100 records may share a timestamp. Otherwise one page of ties can prevent the cursor from advancing. Use a vendor continuation token or a stable timestamp and ID cursor when those guarantees are missing.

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

Syncs keep a set of vendor records up to date a page at a time from a checkpoint (release connectors only, including Google Workspace and Microsoft 365 mail, calendar, personal drive and shared drive/library sources; custom client connectors cannot declare `events` or `sync`). Declare them with `sync()` inside `defineConnector`'s `events` map beside events; they are advertised on `events/list` with `_meta["grasp-os/sync"]: true` and polled through `events/poll`. Workflow triggers start on `event`s, not `sync`s.

`sync()` fields:

- `description`: summary for the manifest (<= 2,000 chars).
- `action`: typed read-only tool variable (e.g. `list`) or string tool name on the same connector (non-paid).
- `routes`: optional extra `GET`/`HEAD` routes (non-delivering, on connector hosts) such as change feeds:
  - When `action` has a `resource`, each route must name `{resource}` as its sole path parameter — unless none of the action's own routes puts `resource` in the path (e.g. query-parameter scoping like Drive's `?driveId=...`), in which case routes may omit it (taking no other path parameter) and stay on the action's hosts. Because egress cannot bind the place on query-scoped routes, the sync handler must verify access to `args.place` and exclude records outside that place (leaving them out in `listing` and reporting them in `deleted` during `changes`).
  - When `action` has no `resource`, routes take no path parameters, except routes extending one of the action's `GET` routes with fixed trailing segments on the same host (e.g. `GET /files/{file}/permissions` under `GET /files/{file}`).
- `place`: required string schema **if and only if** `action` has a `resource`; passed to the handler as `args.place` (syncs take no other arguments).
- `record`: strict object schema (no `v.json()`) with a required string `id` (<= 1,024 chars); <= 16 KiB JSON per record.
- `handler: async (ctx, args) => ...`: receives `ctx.api`, `ctx.checkpoint` (`string | null`), `ctx.mode` (`"listing"` or `"changes"`), and `args` (`{ place }` when `place` is declared). Returns `{ records, deleted?, checkpoint, hasMore }`.

**Modes, checkpoints and page guarantees:**

- **Caller-driven modes:** The caller chooses `ctx.mode`; the connector never switches mode on its own.
- **`listing`:** Reads every record starting from `ctx.checkpoint === null`. Leave `deleted` empty except for explicit refusals of [Brain items](#brain-items). Capture the starting change/delta token **before** reading the first page and carry it in the listing checkpoint so the final listing page (`hasMore: false`) returns the initial `changes` checkpoint without missing concurrent edits.
- **`changes`:** Reads incremental updates and `deleted` IDs from a non-null `changes` checkpoint.
- **Checkpoints and restarts:** Checkpoints are <= 4 KiB and should tag their mode. Throw `new ToolError(msg, { code: "restart" })` when a kept vendor token expires (e.g. translating `gone`/410, or `404` for a kept token) or a checkpoint is unrecognized so the caller discards it and restarts from a fresh `listing`. Let initial-page (`ctx.checkpoint === null`) errors fail normally instead of throwing `restart` (`restart` on `checkpoint === null` fails normally anyway). Throw a plain `Error` for a wrong-mode checkpoint (caller bug). Repeated restarts before any `changes` page succeeds back off (dropping to hourly after a second consecutive restart).
- **Stateless pages and budgets:** Each page runs with per-invocation permissions and egress within the 10-second poll timeout and 50-request limit. Do not rely on stateful globals between pages, and keep per-page fan-out (such as permission reads) bounded so a page finishes in time and hands remaining work to the next page via `checkpoint`.
- **Page limits and folding:** Each page returns <= 100 `records` and <= 100 `deleted` IDs, and `hasMore: true` must advance `checkpoint`. Duplicate IDs in `records` keep the last entry; an ID present in both `records` and `deleted` is dropped from both (fold mixed vendor feeds by ID first so the latest entry wins).
- **Dropping bad items:** Invalid/oversized individual records or deleted IDs are dropped and reported in `_meta["grasp-os/dropped"]` and `_meta["grasp-os/dropped-ids"]`. A `listing` preserves named dropped IDs and skips sweeping unseen items if unnamed records were dropped. Any drop in `changes` applies the page and schedules a fresh `listing`.

```ts items-sync.ts
import { sync, ToolError, v } from "@grasp-os/sdk/connector";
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

const Position = v.union(
  v.object({ listing: v.object({ cursor: v.string(), token: v.string() }) }),
  v.object({ changes: v.string() })
);
type Position = Infer<typeof Position>;

const positionOf = (checkpoint: string): Position => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(checkpoint);
  } catch {
    parsed = undefined;
  }
  const checked = Position["~standard"].validate(parsed);
  if (checked.issues !== undefined) {
    throw new ToolError("Not a checkpoint of this sync", { code: "restart" });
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
  const token =
    position?.listing.token ??
    (
      await api.get("/customers/{customer}/changes/latest", {
        path: { customer },
        returns: v.object({ token: v.string() }),
      })
    ).token;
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
    if (error instanceof ToolError && error.details?.code === "gone") {
      throw new ToolError("The customer's changes from there are gone", {
        code: "restart",
      });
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

A release sync with a `place` (and name matching `^[a-z][a-z0-9-]{0,63}$`) may declare either `places` (places on a personal connection, such as mailbox folders) or `choices` (places on a shared connection for an admin to pick, each `{ place, title, within: string | null }`), never both. Connect lists them, stores admin picks by sync name, and reads only the place a listener names.

Set `membership: true` inside `choices` only when a complete listing proves membership, as for Google shared drives. The Brain reads only picks in the last complete listing. A partial or failed listing preserves that result. Omit the marker for search results such as SharePoint sites, where a missing result does not mean access was revoked.

Each takes `routes` (non-delivering `GET`/`HEAD` routes that must **not** overlap any route of `action` or the sync, since listing path parameters are unbound) and `list: async ({ cursor, deadline, requests }, api) => ...`:

- Respect the soft budget (`deadline` at 15 s, `requests` at 50); hard limits are 50 requests and 30 s.
- Return `{ places, cursor }` or `{ choices, cursor }`. `cursor` is `null` when done, or <= 2,048 chars of `[A-Za-z0-9_.~=+!*-]` that advances (throw `ToolError` with `code: "restart"` if expired).
- Each place ID is one segment <= 256 chars (no `/ \ ? # % ; :` or control chars; not `.`, `..` or `own`), accepted unchanged by `place`. One invalid place rejects the whole listing read.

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

A release sync with `record: brainItem` syncs mail, files and calendar events into the Brain (requires `ownReader` on `auth`).

When a fresh check on the current listing page confirms an item is missing or access is denied, include its ID in `deleted`. The Brain removes that item immediately, even on a first listing with no readable records. A missing entry in a listing alone never qualifies as an explicit refusal. Authentication failures and throttling should fail the page.

By default, an empty listing keeps unseen items. Set `confirmEmpty: true` only when two consecutive complete empty listings reliably mean that the source is empty. The Brain can then remove the remaining items.

`brainItem` is a strict object:

- `id`, `version`, `title` (<= 1,024 chars; longer `title` truncated on a character boundary).
- `kind`: `"mail"`, `"file"` or `"event"`.
- `changedAt`: RFC 3339 timestamp with offset.
- `readers`: array of `{ kind: "account" | "group" | "tenant", id }` (<= 1,024 chars) or `{ kind: "link" }` (grants access to no one), or `null` if readers could not be read completely or are not mirrored. Fitting fails closed: invalid individual readers are dropped; non-array or > 16 KiB `readers` becomes `null`; invalid `changedBy`/`partOf` become `null`; invalid core fields drop the item. On personal syncs `readers: null` restricts the item to the owner alone, and on shared connections (such as picked shared drives or SharePoint libraries) access follows the connection's admin-chosen Brain audience. Connect hashes the full record (including `readers`), so permission changes propagate even when `version` does not change.
- `changedBy`, `partOf` (parent item ID for attachments): string or `null`.

If a record fails validation but its ID is known, Grasp keeps that ID for reconciliation. On personal files with mirrored permissions, Grasp withdraws unverified sharing until a valid record arrives. The next valid record is processed even if its version and readers match the last valid record.

**Content reads (`content`):** Only `brainItem` syncs declare `content`, which the Brain invokes to fetch item bodies for indexed IDs (<= 50 IDs and <= 50 requests per call, 15 s soft / 30 s hard timeout, <= 8 MiB combined JSON for content + `about`):

- `routes`: extra non-delivering `GET`/`HEAD` routes that must not overlap `action` or sync routes. May use `{item}`, parts from `itemId`, the place parameter, and `free`. Egress binds `{item}` and `itemId` parts to one requested ID at a time (preventing cross-item part mixing) and binds the place parameter to the sync's place.
- `itemId`: up to 8 unambiguous ID templates (<= 256 chars each, `/` or `:` separators, e.g. `["{message}", "{message}/{attachment}"]`) when IDs decompose into path parameters.
- `free`: optional last-segment parameter under `{item}` or `itemId` parts for ephemeral child IDs looked up at read time (such as Gmail attachment IDs), never for independent containers or children with distinct readers.
- `redirects`: allowed `*.<host>` storage redirect patterns for `content.routes` `GET`s.
- `read: async ({ ids, args, deadline }, api) => ...`: returns `{ id, content, about?, version?, moved?, unavailable? }[]`, where `content` is `{ type: "text", text }`, `{ type: "file", contentType, base64 }`, or `null`. Include `version` whenever readers can change between listing and content read. If an item changed mid-read, return `content: null, moved: true` (with the new `version` if known) rather than bare `null` (which removes the item). If access to an item is temporarily refused, return `{ id, content: null, unavailable: true }` to remove its copy and allow a later listing to restore it even at the same version. An authentication failure fails the read. Stop starting new reads at `deadline` and omit unread IDs so the Brain requests them next.

Use `contentBytes(content, about)` to count the UTF-8 bytes of both JSON values against the 8 MiB limit. Leave items that exceed the remaining budget for the next read. If one item exceeds the entire limit, return `content: null` without facts for that item.

For personal mail and calendar events, return `about` with the content read. The Brain keeps these facts with the current source for Home. Keep them out of page records, shared sources, attachments, files and missing content. Do not copy the body into the facts. Use `brainContentVersion(providerVersion)` as the message or event version so the next listing refreshes its content when the format changes.

Use provider fields for facts. The title and message body can contain arbitrary text, including lines that resemble headers. Home reads the sender, links, invitation details and times directly from the facts.

- Mail uses `mailAbout(message, headers)`. Provide `at` (receipt time in milliseconds), `title`, `thread`, `sent`, `inInbox`, `category`, `from`, `fromName`, `to`, `link` and `bodyLength`. Use only direct recipients for `to` and an empty string for an unknown thread. For `category`, use `primary | promotions | updates | forums | social | null`. Use null for unknown sender details, links, `sent` or `inInbox`. The helper lowercases addresses, discards recipient lists longer than 50 and derives `automated` and `viaService` from provider headers.
- Calendar uses `eventAbout(event)`. Provide `at` and `end` (start and end in milliseconds), `title`, `allDay`, `pending`, `organizer`, `attendees`, `myResponse`, `location`, `joinUrl`, `eventUrl`, `html` and `bodyLength`. Each person has a nullable `name` and `address`. Attendees also have a `response`. The helper converts Google and Microsoft responses to `organizer | accepted | tentative | declined | pending | null`. Set `pending` only for a timed single invitation awaiting the person's response. Set `html` for descriptions containing HTML.
- `bodyLength` counts UTF-16 code units in the body at the end of the text. Compute it from the exact string you return. A body with no text has length zero.
- For HTML mail, return `{ type: "file", contentType: "text/html", headers, base64 }` with header lines as plain text and only the HTML body in `base64`. Set `bodyLength` to zero. Grasp measures the body after extracting its Markdown.

The serialized facts can occupy up to 64 KiB. Use ISO dates with a time zone offset for stored times. Titles and addresses have a limit of 1,024 characters, links 2,048. Meetings include up to 80 attendees.

```ts brain-items.ts
import { brainItem, sync, toBase64, v } from "@grasp-os/sdk/connector";
import type { Api, BrainContent } from "@grasp-os/sdk/connector";

const requestsPerCall = 50;

const File = v.object({
  id: v.string(),
  name: v.string(),
  etag: v.string(),
  modified: v.string(),
  sharedWith: v.array(v.string()),
});

const FilesPage = v.object({
  files: v.array(File),
  next: v.string().nullable(),
});

const contentOf = async (
  api: Api,
  id: string
): Promise<{ read: BrainContent; requests: number }> => {
  const { text } = await api.get("/v1/files/{item}/text", {
    path: { item: id },
    returns: v.object({ text: v.string().nullable() }),
  });
  if (text !== null) {
    return { read: { id, content: { type: "text", text } }, requests: 1 };
  }
  const bytes = await api.get("/v1/files/{item}/download", {
    path: { item: id },
    as: "bytes",
  });
  return {
    read: {
      id,
      content: {
        type: "file",
        contentType: "application/octet-stream",
        base64: toBase64(bytes),
      },
    },
    requests: 2,
  };
};

export const files = sync({
  description: "The account's files",
  action: "files.list",
  record: brainItem,
  handler: async (ctx) => {
    const page = await ctx.api.get("/v1/files", {
      query: { page: ctx.checkpoint ?? undefined },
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
      checkpoint: page.next ?? "done",
      hasMore: page.next !== null,
    };
  },
  content: {
    routes: ["GET /v1/files/{item}/text", "GET /v1/files/{item}/download"],
    redirects: { "GET /v1/files/{item}/download": ["*.storage.files.example"] },
    read: async ({ ids, deadline }, api) => {
      const read: BrainContent[] = [];
      let left = requestsPerCall;
      for (const id of ids) {
        if (Date.now() >= deadline || left < 2) {
          break;
        }
        const each = await contentOf(api, id);
        read.push(each.read);
        left -= each.requests;
      }
      return read;
    },
  },
});
```

## Using a connector

Once an account is connected, callers reach its tools through explicit permissions:

- **Grasp Apps:** Declare `binding.connector("billing", { contract: "acme-billing.customers.contacts@1", actions: ["list"] })` in `grasp.config.ts` (for release connector contracts), get admin approval, and call `await ctx.connections.billing.list({ ... })` from an action. See [Server functions](/guides/server-functions).
- **Workflows:** Declare a `connectors` binding and call the tool by its full name (`"action": "customers.contacts.list"`) in a `call` step. Every retry of a step sends the same `ctx.call.key` for recoverable writes. See [Workflows](/guides/workflows).
- **Workflow triggers:** Pick a connection and one of its declared `event`s under **When it runs**; requires admin approval both to start the workflow and to read the event's backing tool on that connection.
- **Chat:** The agent discovers tools via `connectionsSearch` / `connectionsDescribe` and invokes them via `connectionsCall`, subject to the organization's tool-class policy and confirmation holds. See [Server functions](/guides/server-functions).
