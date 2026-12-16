---
title: Connectors
description: One vendor's API as tools that Apps, workflows and agents call through a connection.
sidebar:
  order: 7
---

A connector is how Grasp reaches one vendor's API, such as a CRM or a project tracker. It declares the vendor's hosts, how a person signs in there, and its tools: each one an operation of the API, with what it takes and what it answers. Apps, workflows and the chat's agent call its tools through a connection someone made, and connect checks every call against the connector's declaration and the caller's permission.

A connector is written on `@grasp-os/sdk/connector`. This guide shows how.

## Before you write a connector

Try these in order:

1. **The vendor's own MCP server.** Where the vendor runs one, an admin adds it by its URL in Connectors. Grasp makes it a connector of one line, and every tool the server lists works under the server's own name, classed by Grasp's rules. See [A vendor's MCP server](#a-vendors-mcp-server).
2. **A connector generated from its OpenAPI spec.** Grasp's generator makes one tool per operation from the vendor's spec. See [Tools from an OpenAPI spec](#tools-from-an-openapi-spec).
3. **Tools written by hand** with `tool()`, as the rest of this guide shows.

The second and third are code in Grasp's repository, each a package under `packages/connectors/`, and reach a deployment with a Grasp release. Their tools mirror the vendor's API: one tool per operation, named after it (see [The mirror rule](#the-mirror-rule)).

## What a connector may do

A connector runs in connect, each call of a tool in an isolate of its own, and holds nothing from one call to the next. Three rules hold for all its code:

- It imports only `@grasp-os/sdk/connector`, the SDK's readers of standard formats in `@grasp-os/sdk/connector/formats` (see [Standard formats](#standard-formats)), and its own files.
- It never sees a token or a key. Connect adds the connection's credential to each request on its way out, after the connector's code is done with it, and only for the hosts the sign-in names. The answers it reads carry no cookies, and no exact copy of the credential in their headers.
- Every request goes through connect's egress, and only to a route the called tool declares, on one of the connector's hosts. Anything else is refused before it leaves.

## A connector

`defineConnector` takes the connector's `name` (lowercase), its vendor's `title` as people read it, every host it may reach (`hosts`, exactly), how a person signs in (`auth`) and its `tools`, by name. `base` is the path every route is under, such as `/v1`: routes are declared without it, and `api` puts it in front. Its connections are its `provider`'s: its `name`, unless it names another, such as a connector `microsoft-365` whose provider is `microsoft`.

The examples in this guide connect to Acme Billing, a made-up vendor whose API is at `api.acme-billing.test`:

```ts connector.ts
import { auth, defineConnector, page, tool, v } from "@grasp-os/sdk/connector";

const host = "api.acme-billing.test";

const Contact = v.object({
  id: v.string(),
  name: v.string(),
  title: v.string(),
});

export default defineConnector({
  name: "acme-billing",
  title: "Acme Billing",
  hosts: [host],
  base: "/v1",
  auth: auth.apiKey({
    header: "x-api-key",
    account: {
      url: `https://${host}/v1/me`,
      id: "/account/id",
      name: "/account/name",
      email: "/account/email",
    },
  }),
  tools: {
    "customers.contacts.list": tool({
      description: "Lists a customer's contacts, a page at a time",
      readOnly: true,
      reach: "company",
      resource: "customer",
      routes: ["GET /customers/{customer}/contacts"],
      args: { customer: v.string().segment(), cursor: v.string().optional() },
      returns: page(Contact),
      handler: async ({ customer, cursor }, api) => {
        const answer = await api.get("/customers/{customer}/contacts", {
          path: { customer },
          query: { cursor },
          returns: v.object({
            data: v.array(Contact),
            next_cursor: v.string().nullable(),
          }),
        });
        return { items: answer.data, next: answer.next_cursor };
      },
    }),
  },
});
```

A tool's name is its family and its action, and both follow from its route: `GET /customers/{customer}/contacts` is `customers.contacts.list` (see [The mirror rule](#the-mirror-rule)). The tools of one family make one contract, named after the connector and the family: `acme-billing.customers.contacts@1`, with the action `list`. That contract is what an App's connection permission names, with the actions it uses (see [Using a connector](#using-a-connector)).

A connector of the release says how the catalog shows it with `catalog`: its `group`, one of Grasp's kinds of app, its `categories`, and the `products` it reaches, by their own names, which a routine naming one of them is matched to. The catalog names it by its `title`.

## Tools

`tool` declares one tool:

- `description`: what it does, for whoever picks a tool, in at most 2000 characters.
- `args`: its arguments, in `v`'s words, as a strict object: a call with any other argument is refused.
- `returns`: what it answers, an object. The answer is checked against it before anyone sees it: one that doesn't fit fails the call, and its caller gets the failure, never the answer.
- `readOnly`: `true` for a tool that only reads, `false` for one that changes something at the vendor.
- `reach`: whom it reaches, as far as any call of it can: `own` (only the person it acts for), `company` (what the company keeps together), `others` (anything that reaches other people, such as sending them something) or `conversations` (what other people said where the person was, such as a chat or a meeting's transcript). With `readOnly`, it decides the tool's class, which an admin allows or not.
- `paid`: `true` for a tool whose every call costs the company money at the vendor, such as a search billed by the result. Optional. See [Paid tools](#paid-tools).
- `routes`: the only requests it may send, as `"METHOD /path"` with `{name}` for a path parameter. A route is a path under the connector's `base`. A connector with several hosts names the host too: `"GET files.acme-billing.test/files/{file}"`. At most one route is a write (anything but GET and HEAD). The argument named after a path parameter that fills a whole segment (`/deals/{id}`) is `v.string().segment()` (exactly what connect's egress sends in such a segment), a number, or fixed values that are each one segment; the build refuses a tool whose path argument is any other text. A parameter inside literal text, such as `/items('{id}')`, is held to a looser rule by the egress, and `api` refuses a value it wouldn't send there before anything goes out.
- `resource`: the one string argument that names the record a call acts on, such as a customer. A permission can be held to one record, and a path parameter of that name is held to the record the call's permission names.
- `scopes`: the OAuth scopes it needs, among those its connector's `auth` asks for.
- `redirects`: for a GET route of its own, the hosts its answer may redirect to, as `*.<host>` where `*` is one label: `{ "GET /customers/{customer}/files/{file}": ["*.storage.acme-billing.test"] }`. Connect's egress follows one such redirect itself, without the token. Any other redirect is refused.
- `handler`: the call, as `(args, api, call)`. It gets the arguments, already checked, and the vendor's API. It refuses a call by throwing a `ToolError` with a `code`, such as `new ToolError("This list is shared", { code: "access_denied" })` or `invalid` for an argument `v` can't check: thrown before the tool's write, the call failed and nothing was done. Anything else it throws fails a read, and leaves a write's outcome unknown.

`readOnly` and `reach` are checked against the rules that class every tool by its name, its arguments and its routes' paths, and a connector that claims less than they find isn't built. The rules read words as written and lowercase too, so `notes.sEnd` sends as `notes.send` does:

- A read-only tool sends only GET and HEAD requests, and its name says no change (`send_message` can't be read-only).
- A tool whose arguments name people it may reach (`to`, `recipients`, `attendees`, `cc`, `email`, a callback) reaches `others`. So do these writes:
  - one named for delivering (send, notify, reply, publish: `messages.send`), or for answering an invitation, which tells its organiser (`events.accept`, `events.decline`);
  - one named for writing what people are sent: a comment, notification, announcement, post, reply or SMS (`issues.addComment`, `comments.create`, `replies.create`). Tending to one that was sent is a change like any other (`notifications.markRead`);
  - one with an argument that sends (`sendNow`, `notifyAttendees`), a flag or an enum that can switch sending or notifying off (`sendUpdates: ["all", "none"]`);
  - one that acts on a channel, a user, an assignee, a watcher, a record's owner by its id (`owner_id`, `ownerIds`) or a URL (but a mail tool's own mailbox, its `resource`: see Mail);
  - any change in a chat or mail, as people there see it: a message written, a reaction or a pin (`chat.createMessage`, `chat.react`, `messages.pin`).

  A draft reaches nobody until someone sends it, so `mail.createDraft` taking `to` is fine, unless an argument of its own offers to send it, however its schema writes the offer: `mode: ["draft", "send"]`, `mode: ["DRAFT", "SENT"]`, `mode: { const: "send" }`, or such values under `anyOf`, `oneOf`, `allOf`, a `$ref`, `items`, `prefixItems` or `patternProperties`. A write that only sorts mail or messages (`mail.label`) reaches whom the connector declares.

- A tool named for what Grasp never does (deleting, sharing and permissions, forwarding and mail rules, settings, payments) is refused whatever it declares, and no route is a DELETE. The rules err towards refusing: payments include invoices, refunds, purchases, subscriptions and transfers, so Acme Billing's `GET /customers/{customer}/invoices` can make no tool, though it only reads.
- A call is refused the same way when its args name such an act as what to do: a top-level `action`, `operation`, `op`, `command`, `method`, `verb`, `tool` or `function` (in any case, with or without `_` and `-`) whose value, or an item of its list, is one plain name the rules refuse (`{ action: "delete_user_permission" }`, `{ method: "DELETE" }`). Only a plain name is read, not text with spaces, a path or a URL, and nothing nested. The tool stays callable with other values (`{ action: "list" }`). A value gets the same answer as a tool of that name, so it errs the same way: `{ operation: "filter" }`, `{ op: "clear" }` and `{ op: "reset" }` are refused too.
- Each route's path is read by the same words, its parameters left out, so a mild name can't hide what a route does. A path that names what Grasp never does refuses the tool ("a route's path names what Grasp never does": `POST /messages/{id}/trash`). A write whose path delivers reaches `others` ("a route's path delivers to people, so it reaches others": `POST /me/sendMail`), but for a draft's own route: `create_reply_draft` may write to `createReply`, never to `reply`. So does a write to a collection of what people say or are sent, whatever the tool is named, a draft too, as the vendor posts what it adds there to people: `issues.comments.create` on `POST /repos/{owner}/{repo}/issues/{number}/comments` declares `reach: "others"`, as do tools on `POST /chats/{chat}/messages`, `POST /messages/{message}/replies` and `POST /docs/{doc}/comments:batchCreate`. The path's last segment says what it writes to, past words for how or which version and verbs that add (`/comments/batch`, `/messages_v2`, `/comments/create`, `/api/comments.add2`, `/messages/new`). A reaction is added to what someone said (`POST /chats/{chat}/messages/{message}/reactions`, `/api/reactions.add`), and so is a pin where the path names a chat (`POST /chats/{chat}/pins`). A route to one item of it edits what is there (`PATCH /messages/{message}`), one custom method that only reads reads it (`POST /messages:search`, `messages:batchGet`, but not `messages:getOrCreate` or `messages:get:create`), and a collection of templates holds something else (`/emailTemplates`, `/saved-replies`). A read-only tool whose path changes or delivers is refused ("it is read-only, but a route's path says it changes or delivers something": `GET /api/chat.postMessage`).

So each tool has one class, from `readOnly` and `reach`: a read of `own` or `company` is `read-own` or `read-company`, and a write `change-own` or `change-company`; `others` is `reach-others`; `conversations` is `read-others` for a read and `reach-others` for a write. An admin says for whom each class is on: nobody, everyone, or some teams. Until they change it, `read-own` and `change-own` are on for everyone and the others for nobody. The chat's agent can't call a tool of a class that is off for the person it acts for. A tool the rules refuse has the class `never`, which no admin can turn on. A call of a tool that changes something can be held for a person to confirm before it goes out. What they see then is the tool's `describe` (see [Confirmation](#confirmation)).

Type every value the vendor gives a shape. A free-form `v.json()` in a connector, such as a vendor's custom fields, carries a comment on the line before it saying why, and the lint refuses one without.

Each call loads the connector anew, so `tools` may give a tool as a getter, `get "customers.contacts.list"() { return tool({ ... }); }`, which runs only when that tool is called, listed or described to connect. A tool that carries an event is read as the connector loads, and a tool given as a plain `tool({ ... })` value is made then too. A connector generated from a vendor's OpenAPI spec gives every tool as a getter.

### Paid tools

Some vendors charge for a call that only reads. Nothing in a tool's name or description says so, so the connector does: `paid: true` on the tool.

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
  handler: async ({ query }, api) => {
    const { items } = await api.get("/people", {
      query: { query },
      returns: v.object({ items: v.array(Person) }),
    });
    return { items, next: null };
  },
});
```

A paid tool keeps its class, and a paid read stays a read. But it asks first, as a change does:

- The chat's agent can't run it on its own: each call is held for the person, whose card says that it costs the company money, and runs once they confirm it. Confirming one call confirms no other.
- Where someone chooses what a tool may do, a paid read is off or asks each time, never allowed to run on its own. Allowing a connection's reads in one press leaves it out, and a new connection starts without it.
- A read someone allowed before the tool was paid is refused at its next call, until they turn it on again to be asked each time.
- It carries no event and no sync, as a poll runs with nobody there to ask: such a connector isn't built.
- A person's Home doesn't use it: it looks nothing up with it and offers no follow-up that calls it. A Home skill that names one works without it.

An App's or a workflow's call of a paid tool isn't held: the permission an admin granted it for that tool is what lets it spend.

## The mirror rule

A connector's tools of its own mirror the vendor's API, so two connectors for one API, written apart, have the same tools under the same names. Connect's build holds every connector of Grasp's release that has tools of its own, generated or written by hand, to this rule, and names each tool that breaks it and why. A connector that serves a vendor's MCP server isn't held to it: its tools keep the server's names.

- **One tool per operation.** A tool is one route of the vendor's API, its primary route: its one write if it has one, or else the first read it declares. Its other routes are GETs: reads before its write, such as a check of whose a record is, or what its `find` reads.
- **Named from its route.** The family is the route's literal segments, joined by dots, without the `base` and without a version segment such as `v1`: `GET /customers/{customer}/contacts` is the family `customers.contacts`. The action follows from the method and the route's shape: `list` for a GET on a collection that answers a page, `get` for a GET on one item (the path ends in a parameter), `create` for a POST on a collection, and `update` for a PATCH or a PUT on one item. So `PATCH /customers/{customer}/contacts/{contact}` is `customers.contacts.update`.
- **Any other route takes the vendor's name.** Where the method and shape name no action, such as a PUT on a collection (`PUT /customers/{customer}/notes`), or the rule can't read the path, the action is the vendor's own name for the operation: `customers.notes.<its name>`. Use the vendor's name: without a spec or `operations.json`, the build checks only that it is no standard action. Where the vendor's names say the last literal of a POST's or a list's route is the operation, that literal is the action: where Acme Billing names `POST /customers/{customer}/contacts/merge` `contacts.merge`, its tool is `customers.contacts.merge`, and without its names, `customers.contacts.merge.create`.
- **A second tool on one route.** Where the vendor serves two things a connector must keep apart on one route, such as a company's records and the person's own, which are different classes, one tool takes the route's name and each other puts one part of its own before the action, saying what it narrows the route to: `GET /files` is `files.list`, and a second tool on it that lists only the person's own files is `files.own.list`. The part is allowed only beside the tool that takes the route's name and only before `list`, `get`, `create` or `update`; it is no standard action and no version. Nor may it class the tool lower than the route's name would: the build reads the part, with the tool's arguments, as the tool rules read any name, so `events.draft.create` beside `events.create` is refused where it takes attendees, as a draft reaches nobody it names. Each tool declares only the routes it sends. A generated connector, or one that declares its vendor's spec, has one tool per operation.
- **The vendor's names.** A generated connector takes them from its spec. One written by hand can keep them in `operations.json` beside its entry, which `node scripts/connector-operations.ts <connector entry> [<spec URL>...]` derives from the vendor's own documents, in Grasp's repository. It must name the route each tool is named from, and no other.
- **The vendor's own words.** Arguments and answer fields keep the vendor's names, and a list answers `page(item)`, `{ items, next }`, whatever the vendor's envelope is.
- **Narrowing, never reshaping.** A tool may take fewer arguments than the operation, fix some of their values, keep fewer fields of the answer, and read before it writes. It may not rename an argument or a field, or answer a shape of its own. Where the connector declares the vendor's spec, every route of every tool must be one of the spec's operations, and each tool is checked against its operation field by field: an argument or a field the spec doesn't have counts as renamed.
- **No DELETE.** No route is a DELETE, and a tool named for what Grasp never does is refused whatever its route (see [Tools](#tools)).

## The API

`api` sends a request to one of the tool's routes, as the route is declared: `api.get("/customers/{customer}/contacts", { path, query, body, returns })`, and `post`, `put`, `patch` and `head` the same way. It fills in each path parameter from `path` as one segment of the path, refusing before anything is sent a value connect's egress wouldn't send there, adds `query` (leaving out undefined and null values) and sends `body` as JSON. A route the tool doesn't declare is refused before anything is sent.

`returns` is optional. With it, the answer is checked against it and typed by it, and one that doesn't fit fails the call. Fields it doesn't name are left out, so a field the vendor adds never breaks a call: name only what the connector reads. Without it, the answer is `unknown`: the JSON, or the text when the answer isn't JSON. Either way, the tool's own `returns` checks what the handler makes of it.

A vendor whose error answers aren't `{ error: { code } }`, or that refuses a request as not valid with another status than 400 or 422, answers a rate limit with another status than 429, refuses a whole service to the app Grasp connects with, or refuses a service the company's own settings switched off, says so in the connector's `errors`: `code(body)` reads the code a caller sees, `isThrottled(status, code)` says which other answer is a rate limit, `isServiceOff(status, code)` says which 401 or 403 refuses a whole service to the app Grasp connects with (an API the vendor has switched off for it), `isOrgBlocked(status, code)` says which 401 or 403 refuses a service because the company's own settings at the vendor switched it off for Grasp (Google Drive's and Gmail's `domainPolicy`), and `invalid` lists the statuses that refuse a request as not valid. A 401 or 403 fails a call as `access_denied`, which may ask its person to connect again; one `isServiceOff` names fails it as `service_off`, and one `isOrgBlocked` names as `org_blocked`. No connection fixes either, so nobody is asked to: Grasp support switches on the first, whoever manages the vendor at the company the second. A 404 fails a call as `not_found`, and a 410 as `gone`: the vendor saying that what was asked for is gone for good, such as an item it deleted or a change token it expired. Which of those it is only the connector can tell, by the vendor's own code (`error.reason`), so Grasp never acts on `gone` by itself: a sync that should start over on it says so (see [Syncs](#syncs)). A 410 that `invalid` lists or `isThrottled` names keeps that meaning instead.

A call sends at most one write, as its last request: a write sent while another request is still out is refused, and once the write is sent, any other request is refused. That's how connect can tell a caller whether nothing was done. Connect's egress holds every request of the call to the same rule, `fetch` too. Once a call's write went out, the call ends with its outcome unknown, whatever it answers, if it sends anything after its write, answers before its write is back, or says it did nothing, or that it was refused access, though its vendor didn't refuse the write with a `429` or a `403`. A request connect holds back fails the call as one that did nothing, so it can be tried again: one connect couldn't check just now, and a write sent while another request of the call is still out, which code that always overlaps them meets every time.

`api` takes more than JSON:

- `headers`: request headers the call adds, such as `if-match` with an etag, or `prefer`. Names are lowercase, and values are visible ASCII and spaces. A header that connect's egress or the body sets is refused before anything is sent: `authorization`, `proxy-authorization`, `cookie`, `host`, `connection`, `content-length`, `content-type`, `transfer-encoding`, `te`, `upgrade`, `forwarded`, any `x-forwarded-*`, the method overrides (`x-http-method-override`, `x-http-method`, `x-method-override`), the path rewrites (`x-original-url`, `x-rewrite-url`) and `grasp-egress`.
- `contentType`: a media type, such as `text/html`. With it, a string `body` or a `Uint8Array` one goes out exactly as it is, under that type. Without it, `body` goes out as JSON. Bytes always need it, and it can't be set without a string or bytes body.
- `as: "bytes"`: the answer is the body's exact bytes, a `Uint8Array`, within the same size limit as any answer. It takes no `returns`.

## Writes that can be recovered

A write whose answer was lost, by a timeout or a dropped connection, has an unknown outcome. By default connect never sends it again, and its caller is told the outcome is unknown. A tool says how its effect can be recovered:

- `repeatable: true`: sending it twice changes nothing, because it sets a state, or the vendor keeps the call's key. Connect may send it again.
- `find`: looks the effect up instead of carrying it out, as `(args, api, call)` like `handler`. It answers what the handler would have answered had the write happened, or `null` only when it certainly didn't. Its `api` has only the tool's reads.

A tool declares one or the other, or neither. `call.key` is the call's effect key: the same for every attempt of one call, and different for any other. A tool that finds its effect gives the key to the vendor with the write, as a tag on what it makes, and looks for it:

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
  handler: async ({ customer, contact, title }, api) =>
    await api.patch("/customers/{customer}/contacts/{contact}", {
      path: { customer, contact },
      body: { title },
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
  handler: async ({ customer, name }, api, call) =>
    await api.post("/customers/{customer}/contacts", {
      path: { customer },
      body: { name, tag: call.key },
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

Each goes into the connector's `tools` under the name its primary route gives it: `"customers.contacts.update": update` and `"customers.contacts.create": create`.

## What a call read and changed

Connect records which of the vendor's records each read returned, by their IDs, from its answer: the `id` of each of its `items`, or else the answer's own `id`, or else nothing. An `id` is a string, or a number, recorded as its text. A handler never reports it, and a write reports nothing: what it answers is what it made or changed, not what it read.

So a list answers `page(item)`, `{ items, next }`, with each item's `id` in it, as the build already requires of a tool named `list`. Where the vendor keeps its list elsewhere, such as under `data`, the handler maps it into `items`, as `customers.contacts.list` above does. A read of one record answers the record itself, with its `id` at the top; one that answers the vendor's envelope instead (`{ success, data: { id } }`) records nothing.

A read that answers one item, such as a message or a page, says `answersItem: true`. Its answer's own `id` then names exactly that item, and one without it fails the call. Core may keep what such a tool reads of the person's own things as a source in the Brain. Where the vendor names an answer's ID otherwise (a Google spreadsheet's `spreadsheetId`), the tool says which string field of its answer it is with `idField: "spreadsheetId"`.

A write reports what it changed with `call.changed({ before, after })`, once, for the audit's record of old and new values. A change past 256 KiB of JSON, or a second one, leaves the call's outcome unknown, as does any answer that isn't what the tool declares once its write went out.

## Confirmation

A write may say how a call reads to the person asked to confirm it: `describe`, a `title` and the args that matter, each under a `label`. The person sees each value exactly as the call holds it, and is told when the call holds more than these show, so list every arg that changes what it does. Without it they see the tool's name and the raw args. `call.confirmed` says whether the person confirmed this call on such a card.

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
  handler: async ({ customer, note, text, etag }, api, call) => {
    const answer = await api.put("/customers/{customer}/notes/{note}", {
      path: { customer, note },
      headers: { "if-match": etag },
      body: text,
      contentType: "text/markdown",
      returns: v.object({ etag: v.string(), previous: v.string() }),
    });
    call.changed({ before: answer.previous, after: text });
    return { id: note, etag: answer.etag };
  },
});
```

It is `customers.notes.update`: a PUT on one note.

A write that makes something a person knows by its look says so in `describe.shows`: an email it sends, an event it puts in a calendar or a task it adds, and where its args hold each of its values, as the property names from the args down. A list on the way is read item by item, so a path can reach the address of each recipient; only addresses are read through lists, and a value the card shows one of (a subject, a time) is never in one. The card then shows the call as that thing, read from those values of the call's own args, whatever the vendor names them. What each value means, such as which is the subject or who is copied, is the declaration's to say, and the card trusts it: what the card guarantees is that every text of a property it shows is on the card. A path at which the args hold no text fails the build. Connect describes a held call only for a connector bundled in Grasp's release, by that release's own copy of its declaration, as it does `describe`.

- `kind: "email"`: `to`, `subject` and `body`, and `cc` and `bcc` where it takes them. Each address is a text: a list of them, or one in each item of lists.
- `kind: "event"`: `title`, `start` and `end`, and `startDay`, `endDay`, `startTimeZone`, `endTimeZone`, `attendees`, `location` and `notes` where it takes them. A time is a wall-clock time (`2026-12-04T14:30`, with seconds and their fraction or without) or a time with its offset (RFC 3339, with seconds). Its day is written out in the reader's language, its time of day too unless it names seconds, when it is shown as written; each time is followed by the offset it carries, and the time zone the input names is shown apart, as that. An all-day event's ends are days (`2026-12-04`), at `start` and `end` or, where the vendor keeps them apart from times, only days at `startDay` and `endDay`; its days are written out in the reader's language, the end day the input's own, which some vendors count as the first day after the event. Both ends are days or both times, in the same time zone with the same offset. `attendees` are addresses, as an email's `to`.
- `kind: "task"`: `title`, and `due` and `notes` where it takes them. `due` is a day (`2026-12-07`), written out in the reader's language, or a time on it, whose time of day and offset are shown as written.

A call whose args don't read as that, such as a day that isn't on the calendar, an email to nobody, a recipient or an attendee without an address, or an event whose ends are in different zones, shows as rows of its values instead.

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
  handler: async ({ message }, api) => {
    await api.post("/v1/me/sendMail", { body: { message } });
    return { sent: true };
  },
});
```

It is `me.sendMail` where the vendor's names say `sendMail` is the operation, and `me.sendMail.create` without them (see [The mirror rule](#the-mirror-rule)).

## Files

A read that answers a file says `answersFile: true`. It takes an `as` arg of `"text"` or `"base64"` and answers `name`, `contentType`, `encoding` and `content`, as `contentAs(bytes, as)` makes the last two. A workflow may then keep the answer as a file of its run instead of passing the bytes on. `contentAs` refuses content past the read limit (`too_large`); `checkReadable(size)` refuses it by the size the vendor reports, before any of it is fetched. `fromBase64` reads base64 or base64url, as some vendors send content inside JSON, and `toBase64` writes it.

A write that attaches files says `takesFiles: true` and has exactly the SDK's `attachments` as its `attachments` arg: each file by name, type, size and SHA-256. A workflow names its run's files, and connect hands the call their bytes beside its args. They are checked against the digests before the handler runs, with none missing or extra, and `attachedFiles(args.attachments, call)` gives each file with its bytes. A handler refuses a call it can't carry out by throwing a `ToolError` before its write.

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
  handler: async ({ customer, file, as }, api) => {
    const bytes = await api.get("/customers/{customer}/files/{file}", {
      path: { customer, file },
      as: "bytes",
    });
    return {
      name: `${file}.bin`,
      contentType: "application/octet-stream",
      ...contentAs(bytes, as),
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
  handler: async ({ customer, file, attachments: named }, api, call) => {
    const [attached, ...more] = attachedFiles(named, call);
    if (attached === undefined || more.length > 0) {
      throw new ToolError("Put exactly one file", { code: "invalid" });
    }
    return await api.put("/customers/{customer}/files/{file}", {
      path: { customer, file },
      query: { name: attached.name },
      body: attached.bytes,
      contentType: attached.type,
      returns: v.object({ id: v.string() }),
    });
  },
});
```

They are `customers.files.get` and `customers.files.update`: a GET and a PUT on one file.

## Standard formats

A connector that reads HTML, XML, a zip archive or a mail's address header a vendor sends, such as a page's markup, a Word document or a message's `From`, reads it with `@grasp-os/sdk/connector/formats`, never with code of its own. It is an entry apart from `@grasp-os/sdk/connector`, so only a connector that imports it carries its parsers; one that does carries all of them, whichever readers it uses.

- `readHtml(html)` builds the tree a browser builds, mending what a browser mends. Each node is an element (`tagName`, `attrs`, `childNodes`), a text (`value`), a comment or a document type, and an element whose `namespaceURI` isn't `htmlNamespace` is a drawing's (SVG) or a formula's (MathML). Markup nested deeper than a browser allows (512 elements), or that would build more elements and attributes than it has characters, is refused with a `ToolError` (`too_large`).
- `readXml(xml, { open, close, text })` reads XML 1.0 with namespaces, strictly, as events in document order: each element as it opens and closes, with its `uri`, `local` name and `attributes`, and each text. XML that isn't well-formed or has a DTD is refused with a `ToolError` (`invalid`), and XML nesting past 128 elements with one (`too_large`).
- `unzip(bytes, wanted)` unzips the entries `wanted` asks for, by each one's `name` and `size` unzipped, as the archive gives it. A deflated entry is unzipped into that size and no further, whatever it holds, and the entries asked for may come to 32 MiB together: past that, `unzip` refuses with a `ToolError` (`too_large`) before unzipping more. That bounds the memory, not the time: every entry asked for is inflated through all of its compressed bytes, which the isolate's CPU limit ends. Anything that isn't a zip archive is refused with a `ToolError` (`invalid`).
- `zip(files)` writes an archive of files by path, and the same files always zip to the same bytes.
- `mimeMessage(message)` writes RFC 5322 message bytes with a text or HTML body and optional attachments. Pass plain addresses checked by `v.string().email()`, the call’s `stamp` and files from `attachedFiles`. Check each threading header value with `isMessageId(value)` before passing it as `inReplyTo` or in `references`.
- `addressesOf(header)` reads the mailboxes an address header names (`From`, `To`, `Cc`, `Reply-To`), in order, by RFC 5322's grammar with its obsolete forms, a group's members in its place. Each has its `address` and its display `name` (`null` when it has none), encoded words decoded. A header the grammar doesn't read, or one naming nobody (`undisclosed-recipients:;`), gives `[]`: nothing is guessed. The address keeps the case it was written in.

## Mail

A tool that reads or changes email says `mail: true`, and a write that mails someone, sending or drafting, says `mail: { recipients: [...] }`, naming the args that hold the addresses it mails, as address strings or within objects. The platform holds mail tools to its mail rules, a mail tool's `resource` being the arg its mailbox is in, whatever the vendor calls it (`mailbox`, `userId`): through one, a chat's agent reaches only the connection's own mailbox (its person's own, or, on a connection made for the company, the company's, open to whom the connection is) or one the company pointed it at for them, named by its email address (an alias such as `me` is refused with `connect.mailbox_not_address`), so its mailbox names nobody a write reaches, and a write of one with a mailbox that mails no one (`mail: true`) only sorts that mailbox's mail, unless a route's path delivers, whatever its name's words (`messages.modify`); a card confirming a write tells the person when the turn read mail, which others wrote; and core records a workflow run's mail with its recipients. What a mail tool declares is trusted this way only for a connector bundled in Grasp's release and reviewed with it.

A mail tool puts `call.stamp`, when a workflow run sends the mail, on what it sends or drafts as the message's `stampHeader` header, so a copy that reaches a watched mailbox names the run that sent it.

## Signing in

Connect runs the sign-in the connector declares, and keeps the token or key:

- `auth.apiKey({ header, prefix, account })`: a key the person pastes, sent in `header` on every request, after `prefix` (such as `"Bearer "`) if there is one.
- `auth.oauth2({ authorizeUrl, tokenUrl, revokeUrl, scopes, account })`: OAuth 2.0 with the authorization code, PKCE and refresh. `scopes` maps each scope it may ask for to what it allows, and its tools' `scopes` are among them. Without `revokeUrl`, disconnecting deletes the tokens only. `revokeByHand` is the page where an account's owner removes Grasp's access themselves, where the vendor has one place for it (its list of connected apps): admins are sent there when connect couldn't revoke a grant. Without it, they are told to look in the app's settings.
- `auth.login({ fields, account, request, token, expiresIn })`: a sign-in with a call, for a system with no API key or OAuth, such as an ERP that takes a user name and a password and answers with a session. See [Session logins](#session-logins).
- `auth.fields({ fields, account, headers, check })`: several fields the person gives, sent in headers on every request, for a system whose key has a secret beside it, or an account number, or that takes a user name and a password as HTTP Basic. See [Sign-ins with several fields](#sign-ins-with-several-fields).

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

`auth.apiKey` and `auth.oauth2` name an `account` lookup: a GET to a URL on one of the hosts the credential goes to, sent with the new token or key, and JSON Pointers into its answer for the account's stable `id` and, if the vendor has them, its `name` and `email`. The email, as the vendor vouches for it, is what lets a person connect their own account. Without it, the vendor's accounts are connected only as shared ones, by an admin.

Grasp's client at the vendor, its ID and secret, is the deployment's, found by the provider's name: a connector never names one.

### Where the credential goes

The credential goes only to the hosts the sign-in names in `hosts`. A request to any other host of the connector goes without it. A connector with one host needs no `hosts`: the credential goes to that host. A connector with several hosts must name them, and its `account` lookup must go to one of them:

```ts hosts.ts
import { auth } from "@grasp-os/sdk/connector";

// The connector's hosts are api.acme-billing.test and
// files.acme-billing.test: downloads from files.acme-billing.test go
// without the key.
export const billingKey = auth.apiKey({
  header: "x-api-key",
  hosts: ["api.acme-billing.test"],
  account: { url: "https://api.acme-billing.test/v1/me", id: "/account/id" },
});
```

A rate limit from a host the credential goes to is the account's: connect pauses the connection for as long as the vendor asks, and every caller waits with it. The answer of a download a route is redirected to (its `redirects`) counts as that route's host's. A rate limit from any other host isn't the account's: the call fails as `unavailable`, with the wait that host asks for, and the connection isn't paused.

Before the connector's code reads an answer, connect drops its `Set-Cookie` and `Set-Cookie2` headers and replaces each copy of the credential in its headers, as sent, bare or JSON-escaped, with `[credential]`. The body comes as the vendor sent it: a vendor that echoes the credential in a body, or encodes it some other way, hands it to the connector's code. A redirect is followed only to a host a route's `redirects` names, and never with the credential.

### Hosts set per connection

A host that differs from one connection to the next is a template in `hosts`:

- `{name}.<host>`: one DNS label in front of a fixed name, such as `{company}.acme-billing.test`.
- `{name}` alone: a whole host, such as a company's own server, with `auth.apiKey`, `auth.fields` or `auth.login` only. Only an admin gives it: its connections are shared ones.

Routes name a template like any other host, and the connector's code never learns the host it stands for: connect fills it in as each request leaves. Code that calls `fetch` itself sends to the template's stand-in, `company.acme-billing.test.invalid` for `{company}.acme-billing.test` and `host.invalid` for `{host}`. With `auth.apiKey`, whoever connects gives each template's host along with the key: the connect form in Grasp's Connectors asks for one address per template, and says that the key goes to a whole host's server. An address is typed as a bare host name, ASCII letters, digits, hyphens and dots, with an internationalized name in its `xn--` form. One that doesn't fit its template is refused with words that say what to enter: an IP address, one with a scheme, a port or a path, one not under the template's fixed name, or a name that can't be a vendor's server (a private network's, a cloud metadata service's, a wildcard DNS name that carries an address, or Grasp's own). Connect checks the host again on every request. The same account at two hosts is two connections. With `auth.oauth2`, the token response names the host. `hostsFrom` maps each template to a JSON Pointer into that response, pointing at a host or an HTTPS origin, and the account is read with a lookup, never from an ID token:

```ts company.ts
import { auth } from "@grasp-os/sdk/connector";

// The connector's hosts are ["{company}.acme-billing.test"].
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

A filled host is read as a URL parser reads it, in lower case, and must fit its template: a DNS name with no address, port, userinfo or path, and for `{name}.<host>` one label in front of the fixed name. Connect checks this before anything is sent there, the account lookup included. A sign-in whose host doesn't fit connects nothing. The hosts are sealed with the credential, so a connection's host never changes: the same account at another host is another connection, and moving to another host means connecting again.

### Sign-ins with several fields

`auth.fields` asks for each field by name and puts them in the headers it names. Connect adds them as each request leaves, so the connector's code never sees a field or a header made of one.

```ts fields.ts
import { auth, v } from "@grasp-os/sdk/connector";

// The connector's hosts are ["{company}.acme-billing.test"].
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

- `fields`: what the person gives, each a plain `v.string()`. `account` names the one that names the account, which is shown; every other field is a secret. The account is that field's value, so the same administration at the same host is the same connection.
- `headers`: what every request carries, by lowercase header name. A value is a field's placeholder, such as `"{administration}"`, replaced by the whole of what the person gave; a constant without braces, such as the name a vendor asks its callers to give in `user-agent`; or `{ prefix, base64 }`, text with fields in it, sent as base64 (of its UTF-8) after `prefix`. Every field is in some header, and there are at most 16. None may be a header that routes a request or describes its body, such as `x-http-method-override`, `x-original-url`, `host` or `content-type`; the same goes for the `header` of `auth.apiKey`. A field is never spliced into a header as plain text. A request of the connector's that sets one of these headers itself goes with connect's. Without a `user-agent` here, a connector's own requests may set one; connect adds none.

  What a person types for a field that is a header as it is, or that names the account, must be visible ASCII, with spaces only inside it: Grasp refuses anything else before it sends a request, and says so. A field that only goes out in `base64` may be any text.

- `check`: one GET with those headers, to a URL on a host the credential goes to, made as the admin connects. The connection is kept only if the vendor answers it with a success whose JSON holds text or a number at `holds`. Point it at something only an answer to a signed-in caller has: some vendors answer a wrong key with a `200` and an error in it.

Its connections are shared ones, made by an admin on the app's page in Grasp's Connectors, in the same form as a [session login](#session-logins)'s: an input for each [host template](#hosts-set-per-connection)'s host, then one per field, labelled with its name as declared. A vendor that later answers `401` refuses that call. The fields stay until an admin gives new ones.

### Session logins

`auth.login` declares the call that signs in, and connect makes it: with the fields the person gave, and again whenever the session runs out. The connector's code never sees the fields, the login's answer or the session.

```ts login.ts
import { auth, v } from "@grasp-os/sdk/connector";

// The connector's one host is erp.example.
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

- `fields`: what the person gives, each a plain `v.string()`. `account` names the one that names the account, which is shown; every other field is a secret. The account is that field's value, so the same user name is the same connection.
- `request`: one POST to `url`, on a host the credential goes to, over HTTPS, with no query string. Its body is `json` or `form` (form-encoded). Each value is a field's placeholder, such as `"{password}"`, replaced by the whole of what the person gave, or a constant without braces. Every field is sent, and nothing is ever spliced into text, so a password holding quotes or braces is sent as it is.
- `token`: where the answer holds the session. `{ from, header, prefix }` reads a token at a JSON Pointer into the answer and sends it in `header` after `prefix`, as an API key is. `{ cookie }` reads the cookie of that name the answer sets and sends it as that one cookie. Its `Domain`, `Path` and other attributes are ignored, and no other cookie is kept.
- `expiresIn`: a JSON Pointer to how many seconds the session lasts, as a number or a string of digits. Without it, a session that is a JWT lasts until its `exp`. Otherwise, it lasts a day. Whatever it says, connect logs in again after two minutes at the earliest and a day at the latest.

A login answered `400`, `401` or `403` marks the connection as needing sign-in. Its fields are deleted, so nothing logs in with them again until a person gives them anew. A login answered anything else without a session, or not at all, keeps the fields and pauses the connection, or longer if the vendor's `retry-after` says so, up to an hour. Where the vendor judged nothing (a `5xx`, a `408`, no answer), the pause is a minute. Where it answered the login any other way without a session (a `2xx` without one, a redirect, which is never followed, or another `4xx`, such as a `404`, a `422` or a `429`), as some vendors answer a wrong password or lock an account, the pause is as long as the session has been gone, from a minute to an hour: counted from when it ran out, or, after a `401` refused it, from the last login that worked, so a login of that kind long after the last good one pauses the connection for up to an hour at once. Such a password is tried again ever more rarely, down to once an hour, but still tried: to stop it, disconnect the connection, or give it the new password, which also ends the pause.

When the vendor refuses a session with a `401`, connect logs in once more, however many calls were refused that session at once. A read (a `GET` or `HEAD`) is sent again with the new session; a write, refused the same way, logs in once more too, but is not sent again: it fails with the `401`, its caller decides, and the call's next request goes with the new session. A call refused the new session too gets the `401`, and doesn't log in again. Nor does any call refused a session within two minutes of its login: a vendor that refuses every session, or refuses for another reason, sees one login every two minutes at most.

A login's connections are shared ones, made by an admin: the account it names has no address that would prove it a person's own. As with an API key, the admin gives each [host template](#hosts-set-per-connection)'s host with the fields, and may reach the connection through the company network: the login and every call then go to the address the admin gave.

An admin connects a native app that signs in with a login on its page in Grasp's Connectors, which shows one input per field, labelled with the field's name as `fields` declares it, untranslated: the account in the clear, every other field hidden. Name the fields as the admin should read them, such as `userName` and `password`. When its connector declares a host template, the form asks for each template's host above the fields.

### A suite's sign-in

A vendor whose accounts belong to a company's own tenant (a directory, a workspace domain) can say what pins the sign-in to it, and more, in the same `auth.oauth2`. Pinning works only for a provider the deployment has a tenant for: today Grasp has one for `microsoft` (the Entra tenant ID) and `google` (the hosted domain), from the deployment's sign-in, and for no other provider. Microsoft 365's and Google Workspace's connectors declare their own, and their clients are their entries in `APP_OAUTH_CLIENTS`, as an app's are. A connector whose sign-in declares a `tenant` makes its provider a suite: Grasp tells which providers of a release are suites by these declarations.

- `tenant`: the kind of the organization's tenant at the vendor, `"guid"` or `"domain"`. Connect fills `{tenant}` in the endpoints' paths (never their hosts), in `params`, and in the ID token's issuer and claims with the organization's own tenant, in lower case.
- `refusedTenants`: tenants of that kind that are no organization's, in lower case, such as the vendor's tenant of personal accounts. No flow is pinned to one, and a flow for any organization (`anyTenant`) whose ID token names one connects nothing.
- `params`: parameters the authorization request adds, such as `prompt`. A record may not set the redirect URI, the state, PKCE, the client, the scopes or the response mode.
- `idToken`, instead of `account`: the account comes from the OpenID ID token the token endpoint answers with. It must come from one of the `issuer`s, exactly, for Grasp's client; each of `claims` must say what it says there (without case) or be `true`; each of `sameIssuer` must be absent or the issuer itself. `subject` names the claim of the account's stable ID, and `name` and `email` the claims its name and address come from, the first that is there. A pinned sign-in checks its tenant in the issuer or a claim, and asks for `openid`. With `userinfo`, the vendor's OpenID userinfo endpoint (on one of the hosts the credential goes to), the address counts only while each renewal confirms it: the renewal's ID token, checked as when connecting, or else the endpoint's answer for the renewed token, naming the same subject and holding the same `claims`. Use it where people are named by address.
- `rights`: what a consent asks for by the tool classes the company has on: `signIn` always, each class's while it is on, `implied` what a scope takes in besides itself (each scope lists everything it takes in, also through the scopes it takes in, never itself, so there are no cycles), and `sharedMailbox` while a shared mailbox is pointed at (`reach` with Reach others on too). Turning a class on asks the connections whose grant lacks its scopes to connect again. Every scope here is one of `scopes`, and each of `scopes` is asked for by the sign-in, a class or a shared mailbox. The vendor's token answer must list the scopes it granted: an answer that lists none, or isn't a list as RFC 6749 §3.3 writes one, counts as listing nothing: it is refused when connecting, and a renewal's keeps the grant it renews. Without `rights`, a consent asks for every scope.
- `scopePrefix`: a URL ending in `/` the vendor's token answer may put before a scope, left out when scopes are compared.
- `scopeAliases`: other names the vendor's token answer may give an OpenID scope (`openid`, `profile`, `email`, `offline_access`) among `scopes`, such as a URI of its own for `email`, which an answer may also leave out. None of them is one of `scopes`, compared without case or `scopePrefix`, and each names one scope only.
- `renewalRequires`: scopes a renewed token must still hold, or its connection is asked to connect again. With `rights`, only scopes of `signIn`, which every consent asks for.
- `grant: "account"`: revoking one token revokes the account's whole grant with Grasp's client, so connect never revokes an old token while the same account holds the grant again.
- `extraGrants`: read-only admin connections apart from the suite's own, by Grasp's names for what reads with them, `directory` and `documents`, which sign in as the suite does. Each has a client of its own, which the deployment holds and the connector never names, asks for exactly its `scopes` (one of them `openid`), and keeps only a token granted none beyond them and every one of `requires`. Only an admin connects one, as the organization's, and no tool call runs on it: only Grasp's own reads use it. `anyTenant`, the directory's only, signs in for any organization: at the tenant `at` of the endpoints (never a tenant of the sign-in's kind), with `params`, where given, as its parameters in place of all of the sign-in's, and held to the tenant the ID token's `claim` names. Only a connector shipped with Grasp has its extra grants read.
- `ownReader`: how the signed-in account appears among the readers of the connector's Brain items (see [Brain items](#brain-items)): `"address"`, by the address the sign-in reads, which needs `email` in `idToken` or `account`; or `"subject"`, by its stable ID (`idToken`'s `subject` or `account`'s `id`). `auth.apiKey` takes it too. A connector whose syncs carry Brain items must declare it.
- `addresses`: how the account's own mail addresses are read each time it connects, with the token just issued: `routes`, the GETs it sends, on the hosts the credential goes to, and a `handler` that answers `receives`, the addresses mail is delivered to it at, and `sends`, those it may send as. Answer only addresses the vendor vouches are the account's (verified ones, say): mail at them counts as the account's own. Only a connector with a mail tool may declare it. Each answer it reads is small (64 KiB at most), the whole read takes at most 10 seconds, and a read that fails leaves the addresses as they were. Only a connector shipped with Grasp has its addresses read.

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

## A vendor's MCP server

Where the vendor runs its own MCP server, the connector serves it: `mcp` takes the server's URL (https, without credentials, query or fragment), how Grasp gets a client there, and optionally `network`. Every tool the server's `tools/list` names is offered under the server's name for it, classed by Grasp's rules, and connect signs in where the server says it does, if it takes a sign-in at all. Such a connector has no `hosts`, `auth` or `tools` of its own, and takes `catalog` as any connector of the release does:

```ts tracker.ts
import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  name: "tracker",
  title: "Tracker",
  catalog: { group: "Projects and tasks", categories: ["Issue tracking"] },
  mcp: { url: "https://mcp.tracker.example/mcp", registration: "dcr" },
});
```

`registration` is one of:

- `"dcr"`: the server registers Grasp itself, on the first connection in a deployment.
- `"client"`: for a server that registers no clients itself. Each company registers an app at the vendor, with the deployment's redirect URL, and its admin enters that app's client ID and secret as they connect it the first time; Grasp keeps them sealed, never in the connector's source, and everyone who connects it signs in through that client. Until then, only an admin can connect it. An admin can enter the client again from the connector's page, when the vendor turns it down or its secret is rotated there; everyone signed in through the old one then signs in again. Grasp drops their tokens without revoking them at the vendor, as the old client's secret may be what no longer works: access given through the old app stays valid there until that app or its secret is turned off at the vendor. A release that changes the server's `url` asks for the client again too.
- `"grasp"`: for a server that registers no clients itself, where Grasp registered its own app at the vendor. It names the vendor's sign-in in `oauth`, each URL exactly as the vendor's metadata names it: `issuer`, `authorizationEndpoint`, `tokenEndpoint`, and `revocationEndpoint` where the vendor has one. Each is an `https` URL on a DNS name, as the URL parser writes it, with no credentials, port, query or fragment. Grasp's secret goes only there: where the server's metadata names any other issuer or endpoint, nobody can connect it, and nothing is sent with Grasp's app, until a release names the new ones. Grasp registers one redirect URL for it, its OAuth relay's, which sends each sign-in back to the deployment that started it, so everyone connects at once and no admin enters anything. Grasp's client ID and secret are the deployment's environment, never its database: in `APP_OAUTH_CLIENTS`, under the key `connector:<name>` (`connector:tracker` for the connector above), read at every sign-in and renewal, so a secret Grasp replaces at the vendor is the one the next request sends, and nobody signs in again. Where the deployment has no such entry (an on-prem install, or a hosted one before the vendor approved Grasp's app), it signs in as `"client"` does: an admin enters the company's own client first. A connector that holds the company's client keeps it, even once Grasp's app is there: only an admin entering a client changes the one it signs in with, and everyone signed in through the old one then signs in again. Should Grasp replace its app with another, everyone signed in through the old one signs in again too.
- `{ header: "X-Api-Key" }`: each person types a key, which goes in that header.
- `"none"`: the server takes no sign-in, as one that serves a vendor's public documentation to anyone. An admin connects it once, for everyone, with nothing to type, and its connection holds no credential; nobody connects it for themselves. Everything else is as for any other connector: an admin allows its tools, permissions decide who uses them, and every call is in the audit log. Connect makes the connection only if the server lists its tools without a credential and names no sign-in in protected-resource metadata. If the vendor puts a sign-in in front of it later, its tools stop with a message that says so, until a release names that sign-in and an admin connects it again. Only a connector of Grasp's release takes it: one made from a server's URL in Connectors always signs in or takes a key.

A server signed in to with Grasp's app names its vendor's sign-in beside it:

```ts notes.ts
import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  name: "notes",
  title: "Notes",
  catalog: { group: "Files and documents" },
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

Where using the server costs the company money, `paid` says so, as `paid: true` does on a tool of the connector's own (see [Paid tools](#paid-tools)): `true` for every tool, or `{ except: [...] }` for every tool but those named, which cost nothing.

```ts lookup.ts
import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  name: "lookup",
  title: "Lookup",
  catalog: { group: "CRM" },
  mcp: {
    url: "https://mcp.lookup.example/mcp",
    registration: "dcr",
    paid: { except: ["list_searches"] },
  },
});
```

Only the tools that cost nothing are named, so a tool the vendor adds or renames later asks first until a release of the connector says it is free.

`network: "company"` says the server sits inside the company's own network: Grasp reaches it through the deployment's company network at the URL's origin alone, never over the internet, and its connections are shared ones only. Such a server may take plain `http`, and takes a key in a header (`registration: { header }`), as its sign-in can't be learned from outside. Only a connector made from a server's URL in Connectors takes it.

Before adding one to Grasp's release, check what the server says of itself, in Grasp's repository, from its root:

```sh
node scripts/connector-entry-check.ts https://mcp.tracker.example/mcp
```

It reports how the server signs in and which `registration` that comes to, without registering a client or signing in. For a server that takes no sign-in it says `"none"`; check in the vendor's documentation that its calls take no key either, as a server may list its tools to anyone and still ask for one when a tool is called. With the server's credential in the environment (`MCP_CHECK_TOKEN`, or `MCP_CHECK_HEADER` as `Name: value`), it also lists each tool with the class Grasp's rules give it.

An MCP server an admin adds by its URL in Connectors becomes this same one-line connector, without `catalog`: Grasp generates it from the URL and the name the admin typed, builds it, and keeps that as the connector's version. The catalog lists it by its name alone.

A connector of Grasp's release that only serves its vendor's MCP server is no package of its own: it is one entry in the list in `apps/connect/vendor-servers.ts`. An entry is data alone, with no import of the SDK: what `defineConnector` takes above, with `catalog` required, as the file's own type `VendorServer` says. Connect's build makes the connector from it, checks it as any other, and ships its manifest alone, since every call goes to the vendor's server. Without that type, the list reads:

```ts vendor-servers.ts
export const vendorServers = [
  {
    name: "tracker",
    title: "Tracker",
    catalog: { group: "Projects and tasks", categories: ["Issue tracking"] },
    mcp: { url: "https://mcp.tracker.example/mcp", registration: "dcr" },
  },
];
```

The entries are in the order the catalog shows them, by name. An entry's `name` is the connector's ID, which its connections are kept by, so it never changes. Each entry also needs its tagline, keyed by that name, in `apps/web/src/connections/descriptions.ts`, with its translations.

## Tools from an OpenAPI spec

Where the vendor publishes an OpenAPI spec (3.x, or Swagger 2.0, as JSON or YAML), Grasp's generator makes one tool per operation from it, named by [the mirror rule](#the-mirror-rule). It runs in Grasp's repository, from its root:

```sh
node scripts/connector-openapi.ts packages/connectors/acme-billing/src \
  https://api.acme-billing.test/openapi.yaml --reach company
```

`--scheme` names the spec's security scheme to sign in with, where it offers several; without it, the generator prefers OAuth 2.0. `--reach` says whom the tools reach, `own`, `company` or `others`. No spec says, so it is `others` unless you say less, and the rules can still find more. `--methods GET` makes tools of those methods alone, such as for a connector that only reads; separate several with commas.

Where a spec can't be fetched, or leaves something out, say it:

- `--file <path>`: the spec, already downloaded, for one published behind a sign-in. Nothing is fetched. The URL is still the address it is published at; its query, its fragment and a user name and password in it are never recorded, as they may be a key.
- `--server <URL>`: the API's address, in place of the spec's servers. Its host may be a [template](#hosts-set-per-connection), such as `'https://{company}.acme-billing.test/v1'`, under the vendor's own name: a whole host (`{host}`) is refused. Where every path in the spec starts with the server's path, that path is taken as the base, and isn't in the tools' names.
- `--list <property>`: where the API's answers hold a list, such as `entries`, when the spec gives an answer no shape or names no cursor in it. A GET on a collection whose answer has no shape, or has a list there, then answers a [page](#lists) of it.
- `--page <parameter>`: with `--list`, the query parameter that counts pages from 1. `next` is then the number of the page after this one, until a page holds nothing, as text or a number, whichever the parameter takes. An argument that isn't a page number gets no `next`, and a parameter that is neither text nor a number, or is text in a format such as a date, counts no pages.
- `--scheme` with an HTTP scheme other than `bearer`, such as `basic` or one of the vendor's own: the spec can't say in full what goes in its header, so there is no `signIn`, and the connector declares its own, often [`auth.fields`](#sign-ins-with-several-fields).

The generator keeps the spec beside the connector as it was fetched (`openapi.yaml` or `openapi.json`) and writes `tools.gen.ts`, which exports:

- `openapi`: the spec's URL, the SHA-256 of its text, and the `--scheme`, `--server`, `--list` and `--page` it was given, with which connect's build reads the spec again. A connector a company builds in Grasp can't declare `server` or `list`: it is held to what its spec says itself.
- `hosts` and `base`: from `--server`, or the first server the spec names.
- `signIn`: OAuth 2.0's authorization code, asking only for the scopes its tools need; a key in a header; or a bearer token, sent as a key in `authorization` after `Bearer `. A spec whose key goes in a query or a cookie gets no `signIn`, and the operations that need that key are skipped.
- `tools`: one getter per operation. A GET or a HEAD reads only, unless the rules find a change in it. A generated tool declares no `resource`. Its description is the operation's summary and what the spec says of its parameters, such as how a date is written.

The connector's entry passes these to `defineConnector` as they are, with `auth: auth.apiKey({ ...signIn, account })` or `auth.oauth2({ ...signIn, account })`, and adds what no spec says: its `name`, its `title`, the `account` lookup and its `events`. It adds no tools: with `openapi` declared, every route of every tool must be one of the spec's operations. Never edit `tools.gen.ts`: run the generator again, which replaces it.

Connect's build holds such a connector to its spec. The spec beside its entry must hash to `openapi.sha256`, its `base` and one of its hosts must be the spec's, and each tool is checked against its operation field by field. So a changed spec means generating the tools again, and a review.

The generator skips an operation it can't type or name, or one Grasp never runs (any DELETE, or payments), and prints each one it skipped with why. It drops an answer field it can't type, and a field with no fixed shape becomes `v.json()`. A whole answer with no fixed shape is given as `{ answer }`. It refuses a whole spec that isn't valid OpenAPI, is larger than 16 MiB, has a reference it can't resolve or names no plain HTTPS server, and says why.

## Lists

`page(Item)` is what a list answers, one page at a time: `{ items, next }`, where `next` is where the next page starts, or `null` after the last. `customers.contacts.list` above takes the next page's start as its `cursor` argument. `next` is text; where the vendor counts its pages in a number, `countedPage(Item)` is the same with `next` a number, so it can be given back as it is.

## Recorded answers

A connector can keep its vendor's real answers beside its entry, in `fixtures.json`. Each case there is one tool called with some arguments, and each call of it: every request it sent, with what the vendor answered, and what the call answered. When a connector has the file, connect's build replays every case on workerd, running the connector's bundle as connect ships it, with the recordings as its only network in place of connect's egress, and refuses the connector when:

- its output doesn't match its recordings: a call answers other than it was recorded answering, or fails where it answered (say, its `returns` doesn't take what the vendor answered), or it sends a request that wasn't recorded, sends one again, or leaves out one that was;
- its paging never ends: past the vendor's last recorded page it still answers a `next`, or a `next` comes back;
- an error maps to the wrong kind: an error case doesn't fail with the kind it names.

Tests use the same recordings as the vendor, so nobody writes a fake of it by hand.

You write the cases; a recording run fills in each call:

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

- `tool` and `args`: a tool that only reads, and what it's called with. A recording run changes nothing at the vendor, so tools that write aren't recorded. The arguments are kept as you wrote them, so call by an id: a case whose arguments hold personal data isn't recorded.
- `cursor`: for a list, the argument the next page's start goes in. The run follows `next` until the vendor's last page, at most 10 pages. A list recorded on one page proves nothing of its paging and is refused, so pick arguments that list a few pages.
- `error`: for a call the vendor refuses, the kind it must fail with, as the vendor's docs say its answer means: `invalid`, `access_denied`, `service_off`, `org_blocked`, `not_found`, `gone`, `conflict`, `throttled`, `unavailable` or `failed`. A vendor that answers its rate limit with a 403 is `throttled`, not `access_denied`.
- `personal`: the fields whose values are personal data, wherever they are. Name them narrowly: every string under a field of that name is replaced, a pipeline's `name` as much as a person's. Leave out a field of digits alone, such as a postcode: its digits are replaced wherever they show, in a date too.
- `secret`: the fields whose values are secrets other than the connection's own, such as a webhook's signing secret or a signed download URL. Leave it out when there are none. A tool whose call reaches a host the connector doesn't declare, such as a download's signed URL, isn't recorded.

A call that doesn't end as its case says, one that fails in a case without `error` or succeeds in one with it, stops the run, with why. So does a request or an answer that isn't text, such as a file's bytes. A request that depends on the time or on chance (a date computed from now, a random nonce) is never sent the same way again, so its case can't replay: record it with arguments that fix those values, or leave it unrecorded.

Nothing secret or personal may be kept. The first guard is how you record: only tools that read, from an account Grasp owns that holds only made-up data, and a person reading the plain-text recording in review, like code. The rules below are the second guard. They find only what they know of, so they catch a slip but can't make an account with real people's data safe to record: an encoding they don't know of gets past them.

- Requests keep no headers, and answers keep only `content-type`, `link` and `retry-after`.
- The connection's own credentials are never replaced: its key or token, or, for a sign-in with fields, every field but the account (the password) and each header made of one, and, for a session login, every session (each one a request carried, and for a cookie, each one the vendor set). A recording that would carry one anywhere, as is, percent-encoded, escaped in JSON or in base64, isn't written, and the run names the case, or the account lookup, that carried it. A vendor whose answers echo one, its account lookup's too, can't be recorded. The account field, such as a user name, isn't a credential, and is kept where the vendor repeats it.
- A recording during which connect signed in again, because the session ran out or the vendor refused it, isn't written: its case would hold the login itself. Record it again.
- Every value under a field `secret` names is replaced by `[credential]` wherever it shows, in the same forms. A secret shorter than 8 characters, more likely a placeholder such as `hidden`, is replaced only where a whole JSON value is it.
- Every string under a field `personal` names, and every email address anywhere, is replaced by a stand-in (`person-1`, or `person-1@example.com` for an address). The same value gets the same stand-in wherever it shows: as a whole value in JSON, and within any text (a URL, a header, a longer string), as a word, when it's at least 4 characters long. So the recording still links what the vendor linked. Personal fields are found in JSON: in an answer that isn't JSON, only email addresses are.
- A recording that would still carry a secret or a personal value where no rule can replace it, such as within a cursor in base64, isn't written. Record that case with other arguments.

A call's output is recorded last, by calling the tool again with only what is kept of its recording as the vendor. So an output holds only stand-ins, whatever the tool makes of them, such as a name it joins from two. Outputs are still checked for the credential and the personal values found, in case the tool decodes one the check couldn't see, such as from an HTML entity.

Record on an account of Grasp's own that holds only made-up data, never a client's, and say so: the run doesn't start without `RECORD_MADE_UP_DATA=yes`. In Grasp's repository, from its root:

```sh
RECORD_MADE_UP_DATA=yes \
RECORD_CONNECTOR=packages/connectors/acme-billing/src/index.ts \
RECORD_CREDENTIAL=<the API key, an access token with the tools' scopes, or a sign-in's fields as JSON> \
vp test run --project @grasp-os/connect test/fixtures.live.test.ts -u
```

For a connector that signs in with `auth.login` or `auth.fields`, `RECORD_CREDENTIAL` is its fields as a JSON object, such as `{"userName": "…", "password": "…"}`. Pass it from an env file or a secret manager rather than typing it on the command line, where your shell's history keeps it.

The run makes each call through connect, as any call goes, and writes `fixtures.json` with what it recorded. Run it again when the vendor's answers change, and review the difference like code.

## Events

An event is what a workflow can start on, such as a deal won or a contact added. A connector declares its `events` by name with `event`, and serves them as MCP's Events extension has it: `events/list` lists them, and `events/poll` answers one poll of one. Connect polls a release's connector's events, each poll in its own isolate as a tool call runs, and workflows' connector triggers start on them: each such trigger names one event of its connection, with the part of it the event's tool takes, if it takes one.

`event` declares one event:

- `description`: what happened, in a short English sentence, such as "A deal is won", of at most 2000 characters. A builder picks the event by it when they add a trigger, and the trigger keeps it as it was then, so its row and an admin's request show those words.
- `action`: one of the connector's own read-only tools, which carries the event. Only a workflow's trigger whose permission allows that tool hears the event, as it could read what the event says with it. A poll sends only that tool's requests, and the connection's credential goes where that tool's calls get it. An event carried by a write, by a [paid tool](#paid-tools), or by a tool the connector doesn't have, isn't built. A trigger keeps the tool its event had when it was made: a release that gives the event another tool, or drops the event, leaves that trigger hearing nothing, and its row says it no longer listens until someone adds it again.
- `args`: its arguments, in `v`'s words, as a strict object, such as a filter. Optional. When the tool has a `resource`, the event requires it too, as a string argument, so a permission held to one customer holds every poll of the event to it. A poll is sent that resource only: any other argument must be optional, and an event that requires one isn't built.
- `payload`: what each occurrence says, a strict object that spells out every field: no free-form `v.json()`. Keep it small: enough to tell what happened and name the record, which a run reads in full with the tools. An occurrence's data is at most 16 KiB of JSON.
- `poll`: one poll, as `({ cursor, args }, api)`. It answers `{ events, cursor, hasMore }`, and `truncated: true` when it goes on from later than its cursor, skipping what happened in between (the vendor no longer has it).

A poll holds nothing from one poll to the next: everything it needs is in its `cursor`, a string of at most 4 KiB that only the connector reads, which connect keeps and sends back. A `null` cursor asks for nothing that happened before: the poll answers no events, and a cursor past everything there already is, so that nothing from before is ever passed on. A vendor that lists "since a time" lists what happened at that very time again, so the cursor holds the time and what it passed on at that time: the next poll skips those, and passes on another of the same time, never skipping or repeating one. Keep a short digest of each of those rather than its ID, so the cursor stays within its 4 KiB however long the vendor's IDs are. Each occurrence has the record's `id`, when it happened (`timestamp`, an RFC 3339 time) and its `data`. Where a record changes and each change is an occurrence, the occurrence names the record's `version` too, such as its update time: an occurrence with the same `id` and `version` as one passed on already is the same one, and isn't passed on again, but a later version is a new one. `hasMore` asks connect to poll again from the new cursor at its next sync, without waiting out the usual minute; a poll answers at most 100 events. A truncated poll's cursor is kept, and its events passed on, as any other's, and the audit log records that some may have been skipped. A poll has 10 seconds, its requests and all, and a connector's polls share about that much of each sync: once they have taken 10 seconds in all, the connector's other sources are polled at the next sync, before any it polled in this one. What a poll answers is checked against what its event declares by the connector's own server, and connect checks its shape, its sizes and its events' name again. An occurrence that doesn't fit, such as one whose `data` its `payload` doesn't take or that is over 16 KiB as JSON, or whose `id` and `version`, percent-encoded, take over 512 characters, is left out alone: the poll's other events are passed on and its cursor kept, so one record the connector can't pass on never stops the event, and the audit log counts what was left out. Each person whose trigger listens there is told the first time a poll leaves records out while it listens, and not again for the polls after it. Once a poll passes on events with none left out, the next record left out tells them again, unless their last such notice is still unread. A poll should cut free text written by people outside the company (a mail's subject, a form's comment) down to what its `payload` allows, so a third party can't choose which of their records are left out. Anything else that isn't what the event declares, such as a missing cursor or more than 100 events, fails the poll, keeping nothing of it, and the next poll goes on from the same cursor.

```ts events.ts
import { event, v } from "@grasp-os/sdk/connector";
import type { Api, Infer } from "@grasp-os/sdk/connector";

/**
 * A customer never has this many contacts added in one instant, so a
 * cursor holds at most this many digests of 17 characters: some 1.7 KB.
 */
const limit = 100;

const Contacts = v.object({
  data: v.array(
    v.object({ id: v.string(), name: v.string(), created_at: v.string() })
  ),
});
type Contact = Infer<typeof Contacts>["data"][number];

/**
 * Where a poll goes on from: a time, and the digests of the contacts of
 * that time it passed on (`digestOf`).
 */
interface Position {
  since: string;
  seen: string[];
}

/**
 * A contact's ID as the cursor keeps it: the first 8 bytes of its
 * SHA-256, in hex, whatever the ID's length. Two of the at most 100
 * contacts of one instant share one with a chance below one in a thousand
 * trillion.
 */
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

/** A customer's contacts added at `since` or later, oldest first. */
const createdSince = async (api: Api, customer: string, since: string) => {
  const { data } = await api.get("/customers/{customer}/contacts", {
    path: { customer },
    query: { created_since: since, sort: "created_at", limit },
    returns: Contacts,
  });
  return data;
};

/**
 * The contacts a poll at `position` hasn't passed on yet, and where it goes
 * on from after them. The vendor writes every time alike, so times
 * compare as text.
 */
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

/** A contact added to a customer, read through `customers.contacts.list`. */
export const added = event({
  description: "A contact is added to a customer",
  action: "customers.contacts.list",
  args: { customer: v.string().segment() },
  payload: v.object({ id: v.string(), name: v.string() }),
  poll: async ({ cursor, args }, api) => {
    if (cursor === null) {
      // From now: past the newest contact and every other of its time.
      const {
        data: [newest],
      } = await api.get("/customers/{customer}/contacts", {
        path: { customer: args.customer },
        query: { sort: "-created_at", limit: 1 },
        returns: Contacts,
      });
      const start = newest?.created_at ?? "1970-01-01T00:00:00Z";
      const items =
        newest === undefined
          ? []
          : await createdSince(api, args.customer, start);
      const { position } = await past({ since: start, seen: [] }, items);
      return { events: [], cursor: cursorOf(position), hasMore: false };
    }
    const from = positionOf(cursor);
    const items = await createdSince(api, args.customer, from.since);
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

It goes into the connector's `events` under its name, lowercase words such as `contact.added`: `events: { "contact.added": added }`.

## Syncs

A sync keeps the records of one kind in step with the vendor's, such as a customer's contacts or a CRM's deals, a page at a time from a checkpoint. A connector declares it with `sync`, in its `events` beside its events, and serves it as it serves them: `events/list` lists it, marked as a sync (`_meta["grasp-os/sync"]: true`), and `events/poll` reads one page of it. Connect reads a sync a page at a time, as it polls an event, and tells apart what changed by each record's hash: a record it read before, unchanged, isn't passed on again. A page's changed records and deleted IDs are passed on together, and its next page is read only once they were taken. A workflow's trigger can't start on a sync yet.

`sync` declares one sync:

- `description`: what it keeps, for whoever reads the connector's manifest, in at most 2000 characters.
- `action`: one of the connector's own read-only tools, which carries the sync, as an event's does: its permission is the sync's, a read sends that tool's requests, and the connection's credential goes where that tool's calls get it. A sync carried by a write, by a [paid tool](#paid-tools), or by a tool the connector doesn't have, isn't built.
- `routes`: reads of its own besides the tool's, such as a change feed the tool doesn't read, as `"GET /path"`: GETs and HEADs only, on the connector's hosts, never one that delivers to people. Where the tool has a `resource`, each names it as its only path parameter (`{customer}`), and connect's egress holds that parameter to the sync's place, as it holds the tool's own routes. Where the tool has routes and none of them names its resource in the path, because the vendor takes it elsewhere (Google Drive takes a shared drive in the query: `?driveId=...`), the egress can't hold the tool to it, and the tool's code does. The sync's routes then need not name it either, name no other path parameter, and a route that leaves it out stays on the hosts the tool's own routes are on. On such a route the egress ties nothing to the place or to the tool's paths: only the sync's code holds each request to its place, and the manifest, which lists the route, is what whoever reviews or approves the connector relies on. Where the tool has no `resource`, they name no parameter, and nothing ties them to what the tool reads: they are any reads on the connector's hosts, which its manifest shows whoever reviews or approves the connector, so declare only what the sync reads. The one exception reads under one of the tool's `GET` routes: its path is that route's, letter for letter, and then fixed segments alone, on the same host, such as `GET /files/{file}/permissions` under the tool's `GET /files/{file}`. The egress lets `{file}` through there as it does on the tool's route, so the sync reaches by it only fixed parts of what the tool reaches. A read sends the tool's routes and these, and nothing else. A route that writes, or that names another parameter than the place's (or, without a place, any parameter beyond such a route under the tool's), isn't built.
- `place`: which of the tool's resources it reads, such as a customer, as `v.string()`. Declared exactly when the tool has a `resource`, and never otherwise, so a permission held to one customer holds every page to it. A read gets it as `args.place`. A sync takes no other argument: it reads all of its place.
- `record`: what each record is, a strict object that spells out every field, with the vendor's own ID as its required string `id`. A record is at most 16 KiB of JSON, and its `id` at most 1,024 characters.
- `read`: one page, as `({ checkpoint, mode, args }, api)`. It answers `{ records, deleted, checkpoint, hasMore }`.

Whoever reads the sync chooses its `mode`; the connector never switches it. A `listing` reads every record there is: the first page from a `null` checkpoint (unlike an event, whose `null` cursor starts from now), each next one from the checkpoint the one before answered, while it answers `hasMore`. The checkpoint the listing's last page answers, without `hasMore`, is where its `changes` go on from: take it from when the listing began, before its first page, so that nothing changed while it went on is missed. `changes` reads what changed since a checkpoint: the records changed, and in `deleted` the IDs of those gone. A listing names nothing in `deleted`, as it says what there is, and changes never start from `null`: a sync starts with a listing. Reading a record again changes nothing, so a vendor that lists "since a time" and lists that very time again needs no memory of what it read at that time, and its checkpoint stays small.

A checkpoint is a string of at most 4 KiB that only the connector reads; name in it which mode it is of. A checkpoint the read can't go on from throws a `ToolError` with the code `restart`, and whoever reads the sync then starts a new listing from `null`: one the vendor can never read again, such as a change token it has expired, and one the read can't parse or doesn't recognise as one mode's whole checkpoint, such as one an older version of the sync wrote, or an empty or mixed one. A token the vendor expired and answers with a 410 fails the read's request as `gone`, which the read turns into `restart` itself, as the example below does: nothing else does, as a 410 may also say only that one item is gone. A whole checkpoint of the other mode is the caller's mistake, not a reason to start over: the read throws a plain error, failing the page. `restart` means something only where a listing can start over: thrown by the first page of a listing, read from `null`, by an event's poll or by a tool, it is passed on as an ordinary failure. Whoever reads the sync counts the restarts and backs off between them. A listing whose page leads back to a checkpoint it already reached fails the sync's source, as it would never end. So does a second `restart` before a page of changes was read since the first, as when the checkpoint a listing ends with expires before the changes are read from it; from then on the sync starts over only hourly until a page of changes is read. A page answers at most 100 records and 100 deleted IDs, and `hasMore` with a checkpoint other than the one it read from, as one that says more from where it already was could never get anywhere.

What a page answers is checked against what its sync declares by the connector's own server. A record that doesn't fit, such as one its `record` doesn't take or one over 16 KiB, is left out alone, as is a deleted ID that isn't one: the page's other records and its checkpoint are kept, so one record the connector can't pass on never stops the sync. The page counts every record it left out (`_meta["grasp-os/dropped"]`) and names those whose ID it could read (`_meta["grasp-os/dropped-ids"]`), as the record's own `id` reads it. Whoever reads the sync keeps each named record as it has it, and never deletes it, not even at the end of a listing that didn't list it. What else it does depends on the mode:

- In a listing, a page that left out more records than it names left out one nobody can tell, such as one without an `id`. The reader keeps "this listing left out a record it couldn't name" beside its checkpoint until the listing ends, and that end deletes nothing.
- In changes, any record left out, named or not, and any deleted entry that isn't an ID, may leave the reader's records stale past the new checkpoint, which never reads that change again. The reader applies the page and schedules a new listing.

Only the connector's own server checks each record against its `record`; connect checks a page's shape, IDs and sizes, and whoever keeps the records checks each against the sync's declared record again before the Brain keeps it.

A page says one thing of each record. Of two records with one ID, the last is the one it says. A record it both answers and names in `deleted` is left out of both, as which one is so can't be told, and named as left out, which in changes means a new listing. A vendor's feed that may name one item twice in a page, changed and then gone, is folded by ID first, its last entry winning, as `changed` below does. Anything else that isn't what the sync declares, such as a missing checkpoint or more than 100 records, fails the page, and the next read goes on from the same checkpoint. A vendor's rate limit, its refusal of the connection's access, and its being unavailable fail a page as they fail an event's poll.

```ts items-sync.ts
import { sync, ToolError, v } from "@grasp-os/sdk/connector";
import type { Api, Infer, SyncPage } from "@grasp-os/sdk/connector";

const Contact = v.object({ id: v.string(), name: v.string() });

/** A page of a customer's contacts, and the token of the next, if any. */
const Contacts = v.object({
  items: v.array(Contact),
  next: v.string().nullable(),
});

/**
 * A page of a customer's changes since a token: each contact changed, as it
 * is now, or null once it is gone; the token they go on from; and whether
 * more are waiting.
 */
const Changes = v.object({
  changes: v.array(v.object({ id: v.string(), contact: Contact.nullable() })),
  token: v.string(),
  more: v.boolean(),
});

/**
 * Where a read goes on from: a listing's next page and the change token
 * taken when it began, or the change token its changes go on from. Each
 * is one mode's whole checkpoint; an empty or mixed one is neither.
 */
const Position = v.union(
  v.object({ listing: v.object({ page: v.string(), token: v.string() }) }),
  v.object({ changes: v.string() })
);
type Position = Infer<typeof Position>;

/**
 * The position `checkpoint` names. One it can't read, or doesn't recognise
 * as one mode's whole checkpoint, starts over.
 */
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

/** A page of a customer's listing, from where `position` left off. */
const listed = async (
  api: Api,
  customer: string,
  position: Position | null
): Promise<SyncPage<typeof Contact>> => {
  // A checkpoint of changes, read as a listing's: the caller asked wrong.
  if (position !== null && !("listing" in position)) {
    throw new Error("Not a listing's checkpoint");
  }
  // Taken before the first page, so changes made while it goes on are read.
  const token =
    position?.listing.token ??
    (
      await api.get("/customers/{customer}/changes/latest", {
        path: { customer },
        returns: v.object({ token: v.string() }),
      })
    ).token;
  const { items, next } = await api.get("/customers/{customer}/contacts", {
    path: { customer },
    query: { page: position?.listing.page },
    returns: Contacts,
  });
  return {
    records: items,
    checkpoint: JSON.stringify(
      next === null ? { changes: token } : { listing: { page: next, token } }
    ),
    hasMore: next !== null,
  };
};

/** A page of a customer's changes since `token`. */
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
    // One contact per ID, as it last stood: changed and then gone is gone.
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
    // The vendor answers 410 for a token too old to read: `gone`.
    if (error instanceof ToolError && error.details?.code === "gone") {
      throw new ToolError("The customer's changes from there are gone", {
        code: "restart",
      });
    }
    throw error;
  }
};

/**
 * A customer's contacts, read through `customers.contacts.list`, held to
 * its `customer`, and through the customer's change feed, which
 * `customers.contacts.list` doesn't read.
 */
export const contacts = sync({
  description: "A customer's contacts",
  action: "customers.contacts.list",
  place: v.string().segment(),
  routes: [
    "GET /customers/{customer}/changes/latest",
    "GET /customers/{customer}/changes",
  ],
  record: Contact,
  read: async ({ checkpoint, mode, args }, api) => {
    const position = checkpoint === null ? null : positionOf(checkpoint);
    if (mode === "listing") {
      return await listed(api, args.place, position);
    }
    if (position === null || !("changes" in position)) {
      throw new Error("Not a checkpoint of changes");
    }
    return await changed(api, args.place, position.changes);
  },
});
```

It goes into the connector's `events` under its name, beside its events: `events: { "contact.added": added, contacts }`.

### A sync's places

A sync with a `place` may also say how its places are found. Connect lists them, offers them to pick and keeps an admin's picks. It doesn't read each place as a source of its own yet: that comes with the Brain's own sources. Until then a sync reads only the place a listener names.

- `places`: the places of the connection's own account that the sync lists itself, such as a mailbox's folders. Only a person's own connection has them.
- `choices`: the places of a shared connection that an admin picks from, such as shared drives or document libraries, each with its name (`title`) and the name of what it is in (`within`, such as a library's site, or `null`). An admin's picks are kept by the sync's name, and listed only while the sync still offers them: a picked place it no longer offers isn't listed.

A sync says one or the other, never both, and never without a `place`. Each has its `routes`, the only requests its listing sends, and `list`, one read as `({ cursor, deadline, requests }, api)`. A read has the room of one call to a connector, and a listing keeps to it: it starts no request after `deadline` (in ms since the epoch, 15 seconds after the read began) and sends at most `requests` (50). The deadline is advice, as nothing stops a request at it. The hard bounds are connect's: a request past the 50 fails, a read whose answer takes more than 30 seconds fails whole, and so does an answer larger than connect reads. A list that takes more than one read's room answers what it has and where it goes on from. A listing's routes are reads (`GET` and `HEAD`) on the connector's hosts, never one that delivers to people. A path parameter in one, such as `GET /v1/folders/{folder}` to read a folder's parent, takes any one segment, as nothing ties it to a place. So no route of a listing may match a request the tool's routes or the sync's own could, in any case of its letters, with a `HEAD` taken as a `GET` and a host template as any host it can be filled with: `GET /v1/folders/{folder}/messages` against a tool that reads it isn't built. Its `api` and connect's egress send those routes and nothing else, each parameter one segment. That keeps a listing off the requests the sync reads with, not off everything inside a place: a route such as `GET /v1/folders/{folder}/attachments`, or a query that expands what it answers, reaches what it reaches. Declare only the reads a listing needs; only connectors shipped with Grasp list places, and each is reviewed.

`list` answers `{ places, cursor }` or `{ choices, cursor }`. A list longer than one read answers where it goes on from in `cursor`, a position of at most 2,048 letters, digits and `_ . ~ = + ! * -`, never the cursor it was read from, as such a listing would never end; `null` once it is whole. Connect keeps no cursor but the one it sends, so a listing that comes back to an earlier one (A, then B, then A) isn't caught: make each cursor a step on. A cursor the vendor no longer knows throws a `ToolError` with code `restart`, and the listing starts again from `null`. Each place is one path segment of at most 256 characters, with none of `/ \ ? # % ; :` or a control character, not `.`, `..` or `own`, and one the sync's `place` takes exactly as it is. A read that names one place that isn't one is refused whole. A name is only ever shown, on one line, with control and format characters taken out. A sync with places is named in lowercase letters, digits and dashes, as an admin's picks are kept by that name.

```ts folders-sync.ts
import { sync, v } from "@grasp-os/sdk/connector";

const Message = v.object({ id: v.string(), subject: v.string() });

/** A page of the mailbox's folders, and the token of the next, if any. */
const Folders = v.object({
  folders: v.array(v.object({ id: v.string(), name: v.string() })),
  next: v.string().nullable(),
});

/**
 * Each of the mailbox's folders, read through `messages.list`, held to its
 * `folder`; the folders listed through the mailbox's list of them, which
 * reads no folder.
 */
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
  read: async ({ args }, api) => {
    const { messages: records } = await api.get(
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

A sync whose `record` is `brainItem` carries the Brain's items: mail, files and calendar events, each with who may read it. Only a connector shipped with Grasp may declare one. A connector made from a URL that declares one isn't taken, and connect reads a sync of Brain items only of the connectors in the release. Its sign-in must say how its own account appears among the readers (`ownReader`, see [A suite's sign-in](#a-suites-sign-in)).

A `brainItem` is a strict object:

- `id`: the vendor's stable ID of the item, at most 1,024 characters.
- `kind`: `"mail"`, `"file"` or `"event"`.
- `version`: the vendor's version of it, at most 1,024 characters. Each version is kept by it.
- `changedAt`: when it last changed, an RFC 3339 time with its offset.
- `title`: at most 1,024 characters. A longer one is cut, on a character's boundary.
- `readers`: who may open it, as the source lists it, or `null` when the list couldn't be read whole. Each is `{ kind: "account", id }` (by the address or the subject, as `ownReader` says for the connection's own account), `{ kind: "group", id }`, `{ kind: "tenant", id }` (everyone in an organisation or domain) or `{ kind: "link" }` (whoever has a link, which counts for nobody). An ID is at most 1,024 characters.
- `changedBy`: the account ID of who changed it last, or `null`.
- `partOf`: for an attachment, the ID of the item it belongs to, or `null`.

An item that is gone goes in the page's `deleted`. Its content isn't part of it: a record stays within 16 KiB, and the Brain asks for content by ID through the sync's `content`.

Who may read an item is the connector's word, so the connector's own server fits each item before it checks it, and a part that doesn't fit never adds a reader. A reader that isn't one of the four shapes, has a field more, or has an ID that is too long is dropped alone: the item keeps its other readers. A `readers` that isn't a list, or a list that would take the item past 16 KiB, becomes `null`. A `changedBy` or `partOf` that doesn't fit becomes `null`. An item whose `id`, `kind`, `version` or `changedAt` doesn't fit is left out, as any record that doesn't fit is.

`content` (only on a sync of Brain items) reads the content of items the sync listed. It is an object:

- `routes`: the requests it may send besides `read`'s, GETs and HEADs on the connector's hosts. A path names no parameter but `{item}`, the parts of an ID (`itemId`, below), its free parameter (`free`, below) and the place's parameter (the tool's `resource`), and on a sync with a place each names at least one of them. Connect's egress binds `{item}` and the parts to the IDs being read and the place's parameter to the sync's place. So every request a content read sends stays in the sync's place, and one on a content route that names `{item}` or a part reaches only the items being read. A content read can also send the tool's routes and the sync's own: where they name `{item}` or a part, connect's egress binds them to the IDs being read too, together as on a content route, and their other parameters take what the tool allows: a tool's `"GET /v1/messages/{message}"` reaches only the messages being read. So no content route may overlap one of those (a request both could match, a HEAD as a GET, a parameter as any segment): connect's egress would take theirs in its place, without the content route's redirects. On a sync without a place, a content route that names no parameter reaches its one path, with any query.
- `itemId`: the shapes the sync's item IDs come in, when an ID is made of parts a route names, such as an attachment's: `["{message}", "{message}/{attachment}"]`. Each shape is one `{name}` or more, joined by `/` or `:`, which no part holds, so an ID splits one way only; no two shapes may split the same ID, and no part is named `item` or as the place's parameter (the tool's `resource`). A sync declares at most 8 shapes, each at most 256 characters; leave `itemId` out where every ID is read whole. A content route may then name the parts too: `"GET /v1/messages/{message}/attachments/{attachment}"`. Connect's egress binds a request's `{item}` and parts together, to one ID being read: reading `m1/a1` and `m2/a2` together, a request for `m1`'s attachment `a2` is refused, though each part was asked for. An ID no shape splits is read by `{item}` alone: a route that names a part reads nothing for it.
- `free`: one more parameter a content route may name, which takes any value, for a child of an item whose ID the read looks up at the vendor rather than keeps in the item's ID. Gmail gives an attachment another ID on every read, so its item ID is the message's and the part's, `{message}/{part}`, and the read looks the attachment ID up through the message before it downloads it: `"GET /gmail/v1/users/me/messages/{message}/attachments/{attachment}"` with `free: "attachment"`. A route names it once, as its last segment, under `{item}` or parts of an ID alone, never under the place alone; connect's egress binds those to one ID being read, so it reaches the children of the items being read and nothing else. It is none of the parts, `item` or the place's parameter. It is only for a child whose content is read as part of its item, with the item's readers: never for a container, whose children are items of their own, nor for children whose readers differ from the item's, which the sync lists as items with their own IDs.
- `redirects`: for one of its GET routes, the hosts its answer may redirect to, as `*.<host>`, as a tool's [`redirects`](#tools) are: a download whose vendor answers with a link to its storage. Connect's egress follows one such redirect itself, without the token.
- `read({ ids, args, deadline }, api)`: answers a list of `{ id, content, about?, version?, moved? }`, where `content` is `{ type: "text", text }`, `{ type: "file", contentType, base64 }`, or `null` where none is readable, and `version` is the item's version the content was read at, as its record names versions: with `null` too, where the item is still there at another version. The Brain keeps content read at another version than the one its page named as none, and leaves what it holds of the item as it is: the page that names that version brings it with its readers. So give `version` wherever an item's readers can change between the page and the read. An item that changed while it was read answers `null` with `moved: true`, and `version` the one it changed to where you know it: never a plain `null`, which says none is readable at that version, so the Brain would take the item out. Its `api` is held to the tool's routes, the sync's own and `routes`. `deadline` (milliseconds since the epoch) is 15 seconds after the read began: stop taking more then, and leave the IDs not read yet out of the answer. Connect's own bound is its 30-second timeout on a call, past which the read fails whole.

With a message's or event's text, a personal sync may answer `about` from the same read. Leave it out on attachments, files, missing content and page records. It counts toward the same 8 MiB limit as the content. The Brain keeps it in the owner's sync group. A later read can update or clear it even when the text stays the same.

- Mail has `{ at, thread, sent, inInbox, category, to, automated, viaService?, title, from }`. Use the receipt time for `at` and an empty string for a missing conversation ID. Use lower-case addresses for `from` (or `null` if unknown) and `to` (To only, empty if more than 50). Use `true` or `false` for `sent` when the service says, otherwise `null`. Gmail supplies the SENT label. Outlook marks copies in Sent Items and leaves `sent` unknown elsewhere. Set `inInbox` from the provider's inbox label or folder, and `category` to `primary`, `promotions`, `updates`, `forums` or `social`. Use `null` for unknown values. The SDK's `mailAbout(message, headers)` takes the receipt time in milliseconds and the other fields except `automated` and `viaService`. It detects automated mail from list, precedence, auto-submission, bounce and campaign headers. It sets `viaService` for delivery services that can also carry personal replies.
- Events have `{ at, pending, title }`. Use the start time for `at`. Only a timed, single invitation awaiting the person's own answer can have `pending: true`.

In both shapes `at` is an ISO date and time with an offset, up to 64 characters. Titles, conversation IDs and individual addresses each take at most 1,024 characters. No other fields are accepted.

Only the Brain reads content, through its own source of the sync, while it still reads there: on a personal connection, the whole of it, for a sync that takes no place, and at a place an admin has picked on a shared connection for a sync of picked places. Connect reads only items that source has told the Brain of: those of pages the Brain acked, and those of the page it holds now, taken and not yet acked, so it reads a page's content before it acks it. An ID neither holds, because connect hasn't handed over its page yet or the item was deleted since, isn't read: connect answers it as not held, beside the content of the others. One read asks for at most 50 IDs, each once, and like any call of the connector it sends at most 50 requests: a read that sends more than one request per ID should count them and stop before it runs out. The server keeps only the IDs asked for, each once, and their content together within 8 MiB as JSON: the first alone past that is answered with `null`, and the rest past it are left out, for the Brain to ask for again.

```ts brain-items.ts
import { brainItem, sync, toBase64, v } from "@grasp-os/sdk/connector";
import type { Api, BrainContent } from "@grasp-os/sdk/connector";

/** Every request one call of the connector may send. */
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

/**
 * The content of the file `id`, its text or the file itself, and the
 * requests it took.
 */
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
  // The vendor answers with a redirect to its storage, which `redirects` allows.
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
  read: async ({ checkpoint }, api) => {
    const page = await api.get("/v1/files", {
      query: { page: checkpoint ?? undefined },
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
    // One file at a time, in order, while time and requests last: a file
    // takes up to two. The IDs left out are the Brain's to ask for again.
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

A connector's tools are used through a connection: someone connects an account at the vendor, and Apps, workflows and the chat's agent call the tools through it. An App or a workflow declares a binding for the tools it calls, which an admin grants. The chat's agent may call only the tools whose class is on for the person it acts for.

- **From an App.** The App declares a connector binding in `grasp.config.ts` with the contract and the actions it needs: `binding.connector("billing", { contract: "acme-billing.customers.contacts@1", actions: ["list"] })`. Its actions then call the tool as `await ctx.connections.billing.list({ ... })`. The contract is one the release's connectors serve. See [Server functions](/guides/server-functions).
- **From a workflow.** A `call` step names the connection's alias and the tool by its whole name, such as `"action": "customers.contacts.list"`, and the workflow's `connectors` binding lists it. Each run of a step goes out with the same `call.key`, so a tool that keeps the key, or finds its effect, changes something only once (see [Writes that can be recovered](#writes-that-can-be-recovered)). See [Workflows](/guides/workflows).
- **As a workflow's trigger.** A workflow's builder adds a connection's event in its Settings, under When it runs: a connection, then one of the events its connector declares. It starts nothing until an admin grants the trigger its start, and it hears nothing until one grants it the read of the event's tool on that connection (see [Events](#events)).
- **From a chat.** The chat's agent finds a connection's tools by searching them, and calls one by its connection and action. See [Server functions](/guides/server-functions).
