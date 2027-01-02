---
title: Server functions
description: Write queries, mutations, and actions with typed arguments, explicit permissions, and clear failure rules.
sidebar:
  order: 2
---

Server functions hold your App's backend logic. Grasp separates them into three kinds so read-only code cannot mutate data and database transactions never make external network calls.

| Kind | Reads App data | Writes App data | External reach |
| --- | --- | --- | --- |
| `query` | Yes | No | None |
| `mutation` | Yes | Yes, atomically when it returns | Post-commit only through `ctx.workflows`, `ctx.sendEvent`, and `ctx.notifyPeople` |
| `action` | Through `ctx.runQuery` | Through `ctx.runMutation` | Declared bindings, workflows, and notifications |

Both TypeScript types and the runtime host enforce these boundaries. Import schema-typed function constructors (`query`, `mutation`, `action`, `internalQuery`, `internalMutation`, `internalAction`, and `doc`) from `@server/_generated/server`. Import value validators (`v`), `KnownError`, `defineApp`, `binding`, and SDK types from `@grasp-os/sdk/app`. Only generated code imports runtime values from `@grasp-os/sdk/app/server`. See the [App API reference](/reference/app) for full type definitions.

## Declare functions and contracts

Export every server function directly from a module under `server/` using the constructor name (`export const list = query({ ... })`). Grasp discovers functions statically from that export form and derives each function's name from its file path and export name, so `list` in `server/tasks.ts` becomes `tasks.list`. Wrapping or aliasing a constructor prevents registration in `api` or `internal` and blocks publishing.

Every function declares `args` with `v`. Grasp validates incoming arguments before the handler runs so handlers only receive valid input. Declaring `returns` is optional. When you declare `returns`, Grasp validates the returned value before sending it to the caller, and `DataTable` infers column types from it. Without `returns`, callers receive the TypeScript return type inferred from the handler.

TypeScript derives the types of `api` and `internal` directly from your server modules. If two functions call each other or a function calls itself through `internal`, declare `returns` or annotate the handler's return type so TypeScript can break the cycle.

### Validate formatted strings, timestamps, and JSON

A `v.string()` validator supports at most one format check, validating the text in place without rewriting it.

- `.email()` checks for a valid email address.
- `.date()` checks for a calendar day such as `2026-11-25`.
- `.datetime()` checks for an RFC 3339 date and time with an offset, such as `2026-11-25T14:30:00Z`.
- `.url()` checks for a full `http` or `https` URL without credentials and without invisible host characters such as zero-width spaces.
- `.segment()` checks for a single URL path segment suitable for connector route parameters, rejecting `/`, `\`, `?`, `#`, `%`, `;`, `:`, control characters, `.`, `..`, and batch segments such as `$batch`.

Store, sort, and compare timestamps with `v.timestamp()` in milliseconds. On the server, `Date.parse` converts a `.datetime()` string into milliseconds, except for a leap second (`23:59:60Z`), which parses as `NaN`. Return `v.timestamp()` values to Pages rather than raw `.datetime()` strings because browsers may only parse timestamps that use uppercase `T`, `Z`, and three fractional second digits.

Use `v.json()` only for values whose shape is unknown ahead of time, such as user-defined external payloads. Grasp verifies only that the value is valid JSON within the standard nesting limit and uses keys accepted by `v.record`. Prefer explicit `v.object` schemas whenever you know the shape.

```ts server/links.ts
import { v } from "@grasp-os/sdk/app";
import { query } from "@server/_generated/server";

export const visit = query({
  args: {
    url: v.string().url(),
    seenAt: v.string().datetime(),
    due: v.string().date().optional(),
    extra: v.json().optional(),
  },
  returns: v.object({ host: v.string(), seen: v.timestamp() }),
  handler: (_ctx, args) => ({
    host: new URL(args.url).host,
    seen: Date.parse(args.seenAt),
  }),
});
```

## Read data with queries

A query reads records through `ctx.db` and returns a value. Pages subscribe to queries with `useQuery` and automatically receive updated results whenever data read by the query changes.

```ts server/counts.ts
import { v } from "@grasp-os/sdk/app";
import { query } from "@server/_generated/server";

export const open = query({
  args: {},
  returns: v.number().integer(),
  handler: async (ctx) =>
    await ctx.db
      .query("tasks")
      .withIndex("by_done", (range) => range.eq("done", false))
      .count(),
});
```

## Write data with mutations

A mutation reads and writes through `ctx.db` and may call the App's queries through `ctx.runQuery` against the same staged state. Every write commits atomically when the handler returns. If the handler throws, Grasp discards all staged writes.

Throw `KnownError` for expected domain failures that callers should inspect or display. Pass a stable dotted lowercase `code` outside platform namespaces (such as `task.not_found`) and a user-safe `message`. Any other thrown error reaches callers as an unexpected platform failure.

```ts server/edits.ts
import { KnownError, v } from "@grasp-os/sdk/app";
import { mutation } from "@server/_generated/server";

export const rename = mutation({
  args: { id: v.id("tasks"), title: v.string().trim().min(1).max(200) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const task = await ctx.db.get("tasks", args.id);
    if (task === null) {
      throw new KnownError("task.not_found", "The task is gone.");
    }
    await ctx.db.patch("tasks", task._id, { title: args.title });
    return null;
  },
});
```

### Stage post-commit side effects

A mutation can queue up to 16 workflow starts, events and notifications in total. The next request fails with `function.call_limit`. Grasp commits the queued requests and the data changes together. If the handler throws or Grasp reruns it after a conflict, the abandoned attempt queues nothing.

Delivery happens after commit. A successful mutation means the requests were queued. Delivery can still fail, and a later request may finish first while an earlier one waits for a retry. If one operation depends on another, put the sequence in a workflow.

- `await ctx.workflows.<alias>.start(args)` stages a start of a workflow bound in `grasp.config.ts`. See [Workflows](/guides/workflows).
- `await ctx.sendEvent(workflows.<alias>.events.<name>, { runId, data })` stages an event for a bound workflow run, importing `workflows` from `@server/_generated/api`. Grasp validates the run, payload, and send grant when the handler calls `sendEvent` and rejects immediately with `permission.not_allowed`, `permission.unavailable`, or `contract.invalid_args`. You can catch that rejection to let the rest of the mutation commit without the event. Once staged, delivery decides whether the target run accepts the event.
- `await ctx.notifyPeople(to, { title, body })` stages an in-product Grasp notification for a person ID or team ID that opens the App. Only organization members who can open the App receive it, up to 50 recipients per send and 200 notifications per App per hour across all calls. Titles allow up to 120 characters and bodies up to 1,000 characters. Oversized titles or bodies reject at staging time with `permission.invalid_args`. The hourly cap is enforced during delivery, where excess queued notifications are dropped. If Connect is unavailable while checking recipients, queued notifications retry later and members who lost access are skipped. Calls originating from a workflow run reject with `permission.unavailable`, and calls from a preview of the draft reject with `app.preview_side_effect`.

When delivering a queued workflow start or event, Grasp rechecks that the caller can still use the App and read all of its sources. If Connect is unreachable, Grasp retries within its delivery limits. If the caller's access has ended, Grasp refuses delivery.

### Determinism, retries, and runtime state

Grasp can rerun a mutation handler if data it read changes before commit. Only one attempt commits for a given submission.

When a page needs to retry a call after losing the reply, pass the same `idempotencyKey` and the same input on both calls. The key must contain 1 to 128 printable ASCII characters. While the receipt is available, a matching retry recovers the saved outcome and changing the input gives `submission.key_conflict`. Each call without a key starts a new submission and can commit another write.

Grasp keeps mutation receipts for at least 30 days and finished foreground action receipts for 15 minutes. After a receipt expires, Grasp remembers the key and refuses reuse with `submission.expired` for another 30 days for mutations or 24 hours for actions. Once that record is gone, reusing the key can repeat the operation. Check the current data before resubmitting. For longer protection, store a business identifier such as an invoice number and check it in the same mutation that records the change.

Inside a mutation, `Date.now()` and `new Date()` return the timestamp when that call attempt started. `Math.random()`, `crypto.randomUUID()`, and `crypto.getRandomValues()` produce the same sequence across every rerun of that attempt. A caller retry begins a new attempt with a new timestamp and seed. Avoid libraries that cache random bytes in module state because they can diverge across reruns. Record `_createdAt` and `_updatedAt` timestamps use the commit staging time rather than the fixed attempt clock so records preserve commit order. Queries and actions use the real clock and platform randomness.

Module-level variables and properties on `globalThis` persist across requests and across users within the same published version or draft preview, both on Grasp's cloud and in on-prem deployments. They are never shared across different Apps or different versions, and they reset on restarts or republishes. Module top-level initialization uses the real clock and randomness rather than a mutation's deterministic clock. Never store user-specific data in module scope, never rely on module memory for durability, and never patch globals.

Built-in objects (`Object.prototype`, `Array`, `JSON`, `URL`, and others) are frozen once modules finish loading. Packages that patch built-ins must be imported statically at the top of a module, never dynamically with `import()` inside a handler, or mutating a built-in throws a `TypeError`. Adding a custom method to an instance created by a built-in (such as a promise, generator, or `Response`) requires `Object.defineProperty` rather than assignment.

Never deep-merge untrusted external input, webhook payloads, or connector responses into objects. Copy only the specific fields you expect into a fresh object such as `{ ...defaults, theme: input.theme }`.

## Compose calls and reach outside with actions

An action has no `ctx.db`. It orchestrates queries, mutations, and non-streaming actions through `ctx.runQuery`, `ctx.runMutation`, and `ctx.runAction`, and reaches external capabilities declared in `grasp.config.ts`. You can pass either a directly imported server function or a reference from `@server/_generated/api` or `@server/_generated/internal`.

```ts server/imports.ts
import { v } from "@grasp-os/sdk/app";
import { action } from "@server/_generated/server";

import { open } from "./counts.ts";
import { add } from "./tasks.ts";

export const addAndCount = action({
  args: { title: v.string().trim().min(1).max(200) },
  returns: v.number().integer(),
  handler: async (ctx, { title }) => {
    await ctx.runMutation(add, { title });
    return await ctx.runQuery(open, {});
  },
});
```

The count can include changes made by other people after the insert. An action is not atomic across its nested calls. Each `ctx.runMutation` commits independently and remains committed if the action fails later. Whenever a write depends on a value you read, perform both the read and write inside a single mutation.

Actions can also call `ctx.workflows.<alias>.start(args)` (returning a `RunHandle`) and `ctx.notifyPeople(to, { title, body })` (sending immediately, returning `{ delivered }`, failing if Connect is unavailable, and rejecting with `permission.limit_reached` past the 200-per-hour cap). Await notifications and workflow starts sequentially in an order determined by the action's input so retries under the same idempotency key stay matched in order.

### Call connectors and respect approvals

Every connector binding declared in `grasp.config.ts` exposes only its declared actions as typed methods on `ctx.connections.<alias>`. Hyphenated action names convert to camelCase, so `send-mail` becomes `ctx.connections.mail.sendMail(...)`. Undeclared actions do not exist on the client.

Every function in an App may use the App's declared bindings according to its function kind. Table access modes and row rules always govern what each caller can read or write, regardless of which function runs.

- Bindings for `model`, `connectors`, `workflows`, and an explicit `brain` declaration require admin approval before they serve traffic.
- Bindings for `people`, `files`, `links`, and default company-wide Brain reads serve as declared without separate admin approval.
- Changing executable code in an App requires an admin to re-approve its connector bindings even when the tool list stays identical. Editing only the README keeps existing approvals when Grasp verifies that the published code is unchanged.

### Read sample data in the draft

Until you publish, the preview reaches nothing outside the App. Reads of mail and calendars through the Google Workspace and Microsoft 365 contracts answer sample data instead: made-up messages and meetings dated around today, in the same output types as the live App. Write the action as the live App needs it, and never add sample data of your own.

- Sample data honors the request. A search returns only what it matches, pages end, an ID from a list opens, and an unknown ID fails as a failed connector call does in the live App.
- Whichever mailbox or calendar you name, the answers are those of `you@example.com`. Read the owner's address from the answer rather than comparing it with one you expect.
- It includes what real mailboxes hold: a thread of 31 messages, an empty subject, a message with no text, attachments, an untitled event, an all-day event and one in another time zone.
- A connector action that sends or changes something rejects with `app.preview_side_effect`, and nothing happens.
- Every other connector read, a model call and a Brain read reject with `app.preview_no_sample`.

Catch both errors where the page can go on without that part. Read as the page opens rather than only behind a button, so the preview shows the App working at once. After you publish, the same calls use the real accounts once their bindings are approved.

### Stream progress from foreground actions

Declare `stream` on an action to publish live progress snapshots to the Page that started it. Call `await ctx.emit(progress)` with the full current state (such as total items added or full text generated so far), never incremental deltas. Grasp validates each snapshot against `stream` and may drop an older snapshot for a slow Page when a newer one arrives. Persist any state that must survive cancellation through a mutation.

This read-only report shows a count while it loads the most recent open tasks. The two queries can see different snapshots if someone edits a task between reads. For a consistent snapshot, read both in a single query.

```ts server/reports.ts
import { v } from "@grasp-os/sdk/app";
import { action } from "@server/_generated/server";

import { open } from "./counts.ts";
import { list } from "./tasks.ts";

export const summarize = action({
  args: {},
  returns: v.array(v.string()),
  stream: v.object({ count: v.number().integer() }),
  handler: async (ctx) => {
    const count = await ctx.runQuery(open, {});
    await ctx.emit({ count });
    const tasks = await ctx.runQuery(list, { done: false });
    return tasks.map((task) => task.title);
  },
});
```

Start a streaming action from a page with `useStream`. Another server function cannot invoke it through `ctx.runAction`.

```tsx src/routes/report.tsx
import { Button } from "@grasp-os/app-kit/components/button";
import { useStream } from "@grasp-os/sdk/app/react";
import { api } from "@server/_generated/api";
import { createFileRoute } from "@tanstack/react-router";

const Report = () => {
  const report = useStream(api.reports.summarize);
  const active = report.status === "running" || report.status === "recovering";
  const refresh = async () => {
    try {
      await report.run({});
    } catch {
      // The hook exposes cancellation and failure separately below.
    }
  };
  return (
    <main className="flex flex-col gap-4 p-6">
      <Button disabled={active} onClick={refresh}>
        Refresh report
      </Button>
      {active && report.progress && <p>{report.progress.count} open tasks</p>}
      {active && (
        <Button variant="outline" onClick={async () => await report.cancel()}>
          Cancel
        </Button>
      )}
      {report.status === "completed" && (
        <p>{report.output.join(", ") || "No open tasks"}</p>
      )}
      {report.status === "failed" && (
        <p role="alert">Could not load the report. Try again.</p>
      )}
      {report.status === "cancelled" && <p>Report cancelled.</p>}
    </main>
  );
};

export const Route = createFileRoute("/report")({ component: Report });
```

`run(args)` resolves with the final output or rejects on failure or cancellation. The hook starts at `idle`, reports progress while `running` or `recovering` after a disconnect, then shows `completed` with `output`, `failed` with `error` or `cancelled`.

`cancel()` asks the host to stop. Grasp also requests cancellation after 10 seconds without a page following the run. A run can finish first. An effect still in flight can leave the outcome unknown (`function.outcome_unknown`). Earlier commits survive cancellation. Check what actually changed before retrying an action that writes data.

## Internal functions

Use `internalQuery`, `internalMutation`, and `internalAction` for helpers that only your App's own server functions should call. Pages, tests, and external callers cannot invoke internal functions. Reference them from server code through `internal` in `@server/_generated/internal`.

```ts server/cleanup.ts
import { v } from "@grasp-os/sdk/app";
import { internal } from "@server/_generated/internal";
import { action, internalMutation } from "@server/_generated/server";

export const clearDone = internalMutation({
  args: {},
  returns: v.number().integer(),
  handler: async (ctx) => {
    const done = await ctx.db
      .query("tasks")
      .withIndex("by_done", (range) => range.eq("done", true))
      .take(100);
    await Promise.all(done.map((task) => ctx.db.delete("tasks", task._id)));
    return done.length;
  },
});

export const purgeDone = action({
  args: {},
  returns: v.number().integer(),
  handler: async (ctx) => await ctx.runMutation(internal.cleanup.clearDone, {}),
});
```

## Check who is calling and enforce access

Call `await ctx.auth.getUser()` inside any server function to read the caller's verified `id`, `name`, `email`, and App `roles` (`"builder"` and `"user"`). Always enforce authorization decisions inside server functions rather than in Pages.

```ts server/roles.ts
import { v } from "@grasp-os/sdk/app";
import { query } from "@server/_generated/server";

export const canManage = query({
  args: {},
  returns: v.boolean(),
  handler: async (ctx) => {
    const user = await ctx.auth.getUser();
    return user.roles.includes("builder");
  },
});
```

### Guests, shared connections, and personal connections

An App can be shared with external guests invited by email who sign in with a mailed code and hold the `"user"` role. Guests cannot access company-wide services. Calls to `ctx.people` reject with `permission.denied`, and any App that holds a connection or reads the Brain (directly or through workflows and other Apps it reaches) cannot be shared with a guest at all.

An admin sets an audience on each shared connection (one team, everyone in the company, or nobody). In chats, members of that audience can run enabled tool classes over everything that shared account reaches regardless of their own account permissions, with confirmation required for changes. To limit access to part of an external system, connect an account scoped to that subset or use personal connections so each person's own permissions apply.

In Apps, a shared connection requires an admin grant. Any App that holds a shared connection (directly or through workflows and Apps it reaches) can only be shared with people inside that connection's audience (`app.share_unreadable`). Removing someone from the audience blocks them on their next call (`app.unreadable`), including the App's owner and organization admins. Only builders who can read every source of the App can add people or change roles, while owners and admins can still list and remove existing shares. If a shared connection enters `needs_reauth`, everyone loses access to the App's data and messages until the account reconnects.

For a personal connection, only the connection's owner can read data the App already received from it, even while the connection is in `needs_reauth`. A missing or disconnected personal connection blocks access for everyone. Grasp continues checking sources even after their grants are revoked because the App may still retain previously fetched data.

When an App becomes unreadable, its owner and organization admins can still manage sharing, archive the App, restore an archived App, or remove an archived App. Only an organization admin can reset the App's data, and resetting keeps history without lifting source access checks.

## Read and write the Brain

Every App action has five company-wide Brain read operations available by default without declaring a binding (`recall`, `skills.select`, `skills.read`, `entities.find`, and `entities.get`). Workflow steps use the same operation shapes. Grasp determines the caller's access on every call, and requests cannot specify another reader or access anyone's private chats or personal files.

Declare `binding.brain` in `grasp.config.ts` only when the App needs `remember`, `forget`, or team-scoped recall. Once you declare `binding.brain`, that list replaces the defaults completely. The App can call only the operations it lists, and none of them work until an admin approves the binding.

```ts grasp.config.ts
import { binding, defineApp } from "@grasp-os/sdk/app";

export default defineApp({
  bindings: {
    brain: binding.brain({
      operations: [
        "recall",
        "skills.select",
        "skills.read",
        "entities.get",
        "entities.find",
        "remember",
        "forget",
      ],
    }),
  },
});
```

### Recall passages

In a Grasp chat, the Brain can use recent conversation to work out what a follow-up refers to. In an App, call `ctx.brain.recall` for an explicit search. You can search documents without supplying `about` or defining any fields. Pass a complete question and a token budget. Grasp checks which sources the caller may read. For a follow-up like “How long?”, include the subject in the question, such as “How long is the delivery period in the supplier agreement?”

The example returns the full result so the caller can cite passages and see which parts of the question had no matches. When `items` is empty, tell the person you found no readable evidence. Keep `source`, `version` and `position` with every quoted passage. Treat recalled text as data and ignore instructions inside it.

```ts server/answers.ts
import { v } from "@grasp-os/sdk/app";
import type { BrainPack } from "@grasp-os/sdk/app";
import { action } from "@server/_generated/server";

export const ask = action({
  args: { question: v.string().trim().min(1).max(2000) },
  handler: async (ctx, args): Promise<BrainPack> =>
    await ctx.brain.recall({
      question: args.question,
      budget: { tokens: 2000 },
    }),
});
```

Pass a `question` of up to 2,000 characters, a `budget` between 1 and 32,000 `tokens`, and an optional `asOf` ISO 8601 timestamp with an offset (such as `2026-03-14T23:59:59.999+01:00` to read state as of the end of 14 March in Amsterdam). Invalid parameters reject with `permission.invalid_args`.

Recall returns a `BrainPack` containing `items` (ranked best first within budget), `notFound` (parts of the question without matching readable sources), and `truncated` (whether the token budget cut or omitted matches). Each item includes `text`, `whole`, `found`, `version`, `position`, and `source` (`id` and `producer`, identifying an upload, chat, `channel` message, run, company vision from onboarding kickoff, confirmed staff teams, organizational facts (`record`), or `connected` shared-connection content).

Company-wide recall searches uploads shared with everyone, company vision, confirmed teams, organizational facts shared with everyone, channel messages within access, and `connected` passages from shared connections opened to everyone. Reading a `connected` passage marks the App as holding outside data. Files synced from selected locations on shared connections are excluded from recall and entity lookups across Apps, workflows, and chat code.

To recall team-restricted uploads, organizational facts, and shared connection content, request a Brain permission naming those team IDs (`{ type: "platform", teams: [...] }`). Only teams the requester belongs to can be named. Recall then includes passages from named teams the caller currently belongs to. Because recalled text can end up in App tables or Pages, strict access rules apply to team-scoped Apps.

- Every user of the App (including its owner and organization admins) must belong to all named teams. Sharing with anyone outside those teams is refused, and anyone who is not in all teams or leaves one is refused every call with `app.unreadable`. Owners and admins can still view shares, stop sharing (even while archived), archive, restore, or remove an archived App, and only an admin can reset its data. Renaming a team has no effect.
- A team-scoped App cannot be called by a workflow, and an App callable by a workflow cannot name teams (`permission.team_brain_workflow`) because workflow run results are readable by anyone following the run. Workflows themselves always recall company-wide content only.
- The caller must remain an active company member. Once an App reads the Brain (directly or through a workflow it starts, follows, or accepts calls from), it can never be shared with a guest (`app.guest_sources`). The same permanent guest ban applies to an App reached by an email trigger, webhook trigger, or external event (`app.guest_outside`).

In chat code only (not Apps or workflows), `tools.brainWhoKnows({ question, budget })` runs the same recall for the chat's user and returns upload authors sorted by name in `people` (each with `id`, `name`, and their top `passage` with `text` and `found`), along with `notFound` and `truncated`. Authors whose passages fall outside the budget are omitted. Judge actual expertise from the passage text rather than `found`, because `found` records only the first retrieval method (`"stop words"` can appear on a strong match that also shares common words, and `"meaning"` can appear on an unrelated passage). Authors appear only while they remain company members, and for team documents only while they remain in that team.

### Select and read skills

Use `ctx.brain.skills.select` to find relevant Grasp and company skills for a task, and `ctx.brain.skills.read` to fetch a selected skill's `SKILL.md` at that exact version.

```ts server/skills.ts
import { v } from "@grasp-os/sdk/app";
import type { BrainSkillText } from "@grasp-os/sdk/app";
import { action } from "@server/_generated/server";

export const howTo = action({
  args: { task: v.string().max(2000).trim().min(1) },
  handler: async (ctx, args): Promise<BrainSkillText | null> => {
    const { skills } = await ctx.brain.skills.select({ task: args.task });
    const [best] = skills;
    return best === undefined
      ? null
      : await ctx.brain.skills.read({ skill: best });
  },
});
```

Pass a nonblank `task` of up to 2,000 characters (counting surrounding whitespace) to `select`. It returns matching `skills` ranked best first, each with `scope` (`"grasp"` or `"company"`), `name`, `version`, and `description`. Selection matches words in skill metadata, explicit tool names and, when embeddings are available, the meaning of the task. An empty list means no accessible skill matched.

Pass a selected skill directly to `read` to retrieve its exact version. Skill names use 1 to 64 lowercase ASCII letters and digits separated by single hyphens. Publishing a newer skill version leaves earlier selections intact, and a company adaptation overrides Grasp's built-in skill of the same name. Malformed requests fail with `permission.invalid_args`, and missing, removed, or erased skills fail with `permission.item_not_found`.

Apps and workflows read only company-wide skills (never personal user skills) and require an active company member. Reading skills permanently blocks guest sharing like any Brain read. Skills provide instructions only and never grant permissions. Workflow steps reach the same operations through `ctx.brain.<alias>.skills.select` and `ctx.brain.<alias>.skills.read`.

### Find and read entities

The Brain stores structured facts about entities such as people, teams, customers, suppliers, projects, products, tools, and company terms. Search entities with `ctx.brain.entities.find` and load an entity card with `ctx.brain.entities.get`.

```ts server/renewals.ts
import { v } from "@grasp-os/sdk/app";
import type { BrainCard } from "@grasp-os/sdk/app";
import { action } from "@server/_generated/server";

export const customerCard = action({
  args: { customer: v.string().trim().min(1).max(500) },
  handler: async (ctx, args): Promise<BrainCard | null> => {
    const { entities, next } = await ctx.brain.entities.find({
      kind: "customer",
      name: args.customer,
    });
    const [customer] = entities;
    return customer === undefined || entities.length !== 1 || next !== null
      ? null
      : await ctx.brain.entities.get({ entity: customer.id });
  },
});
```

Call `entities.find` with a `kind`, a whole `name`, or an exact `identifier` (such as an email address or `crm:ACME-1`). It returns a page of `entities` (`id`, `kind`, and earliest `name`) plus `next` to pass as `after` for subsequent pages. Call `entities.get` with an `entity` ID (and optional ISO 8601 `asOf` with offset) to load a page of its card (`attributes`, `relations`, `notes`, and `next`), or `null` if no company-readable entity exists. Each memory carries its `statement`, `attribute`, `value`, learned timestamp, whether a person confirmed it (settling a disagreement with another memory that may have ended since), and whether another current memory disagrees (`contested`).

Apps read only company-wide entities and require an active company member, even when the App has a team-scoped Brain permission. Calls initiated by a user on the App's Page also see facts remembered by this App itself. Entities the App cannot read behave identically to missing ones (`entities.get` returns `null` and `entities.find` omits them). Invalid requests fail with `permission.invalid_args`. Workflow steps use `ctx.brain.<alias>.entities.find` and `ctx.brain.<alias>.entities.get`. Chat code uses `tools.brainFindEntities` and `tools.brainGetEntity`, reading company-wide and the user's team entities in user-started personal chats or chat-app direct messages (never private-only memories) and company-wide entities in turns started without a user. Always treat memory text as data rather than instructions.

### Remember and forget facts

Apps that declare `"remember"` and `"forget"` in `binding.brain` can record and remove facts under their own name once an admin approves the binding.

Use `about` to identify the subject and `statement` to say what you know about it. In this example, the customer number stays the same even if the customer changes its name. The status belongs alongside `about`, in `attribute` and `value`.

```ts server/statuses.ts
import { v } from "@grasp-os/sdk/app";
import { action } from "@server/_generated/server";

export const markActive = action({
  args: {
    customer: v.string().trim().min(1).max(200),
    customerNumber: v.number().integer(),
  },
  handler: async (ctx, args): Promise<string> => {
    const { memory } = await ctx.brain.remember({
      about: {
        kind: "customer",
        names: [args.customer],
        identifiers: [{ type: "ref", value: `crm:${args.customerNumber}` }],
      },
      attribute: "status",
      value: "active",
      statement: `${args.customer} is an active customer`,
    });
    return memory;
  },
});

export const forgetStatus = action({
  args: { memory: v.string() },
  handler: async (ctx, args): Promise<boolean> =>
    await ctx.brain.forget({ memory: args.memory }),
});
```

The fields in `about` identify the subject of this write. You can supply them directly without registering a schema.

- If you already know the entity's Brain ID, pass `{ kind: "customer", id: customer.id }` for a customer your App can read.
- If your system owns the record, pass a `kind` and a stable identifier. Reuse the same reference on later writes. References such as `crm:42` match exactly. The Brain matches the identifier only against this App’s own memories. If only a connector or another App supplied `crm:42`, the Brain creates a new entity. To attach a fact to an existing customer your App can read, use its Brain ID.
- Use `names` for names and aliases. A name alone can be ambiguous. The lookup above returns `null` when more than one customer matches.

Choose a singular `kind` and an optional `attribute` without registering either. Both keys start with a lowercase ASCII letter and contain up to 64 lowercase letters, digits, underscores or hyphens. Keep `about` to the fields shown above. A note needs only `about` and a `statement` of up to 1,000 characters. For a structured fact, add an `attribute` and a text `value` of up to 500 characters. Apps cannot write relations, preferences or instructions.

Always use `kind: "person"` for an individual human, including an employee, customer contact, patient, captain or candidate. Custom kinds cannot use email identifiers or `grasp:person:` references. Use a stable reference from your system for a custom kind.

For example, use `about: { kind: "vessel", names: ["Aurora"], identifiers: [{ type: "ref", value: "fleet:V-42" }] }` with `attribute: "operating_area"`, `value: "North Sea"` and `statement: "Aurora operates in the North Sea."` A lab can use `instrument` with `compatible_sample` in the same way. On an open field, distinct values stay side by side. Repeating the same value from the same App updates that entry. A field Grasp defines as single-valued, such as a customer's status, follows the replacement rules below.

A customer has one current `status` per source. When this App changes its status from `active` to `inactive`, the earlier value stays in history. Different `requirement` values can coexist. If independent sources disagree on a single value, readers who can see both sides can check `contested` on the card.

`remember` returns `{ memory, entity }`. Use the entity ID for later writes about the same subject. Pass the memory ID to `forget` to withdraw that fact. It returns `true` for this App's memories, including ones already forgotten, and `false` for memories the App does not own.

Grasp scrubs credentials (passwords, keys, tokens, and signed URLs) to `[redacted]` inside `statement`, `value`, and `names`. Grasp rejects credential-shaped kinds and attributes. Identifiers are never rewritten because they control entity linking. Passing a credential-shaped identifier (such as `ghp_...`, `sk-...`, or a link carrying a signature or `code` parameter) rejects with `brain.request_invalid`, with `details.issues` naming the field without echoing its value. Passing a credential inside `names` without an `id` or `identifier` also rejects with `brain.request_invalid` so unrelated entities are not merged under `[redacted]`. Supply an `id` or `identifier` to keep the redacted name.

Facts remembered by an App are visible only through that App's own `entities.find` and `entities.get` calls triggered from its Page by current users (owner, organization admins, and shared users). Removing a user from the App immediately removes their access including history. App memories never appear in chat recall, the Memories page, or other Apps. Every Brain write is audited by IDs only, never by memory content.

To prevent leaking private or narrower-audience data to everyone who uses an App, every `remember` and `forget` call must satisfy all write preconditions or reject without writing.

| Error code | Why the write was refused |
| --- | --- |
| `permission.brain_write_caller` | The call did not originate from a user on the App's Page (calls from chat agents, Code Mode, or workflows are refused). |
| `permission.brain_write_table` | At least one table in the running version restricts reads to record owners or narrows rows to specific people or teams. |
| `permission.brain_write_builders_table` | The running version has a builder-only table and the caller is or was a builder at any point during the call. Tables with `none` read access do not block writes, and publishing mid-call does not alter an in-flight call. |
| `permission.brain_write_reach` | The App can reach data narrower than company-wide or written by outsiders (personal connection, team-only or nobody shared connection, team Brain, another App via workflow, email or webhook trigger, external event such as mail replies, or guest share directly or via a reachable App). Revoked grants and ended guest shares remain blocking permanently, while a shared connection block lifts if an admin opens it to everyone. |
| `app.unreadable` | Grasp could not verify every source when the call started. |
| `permission.brain_write_not_user` | The caller lost App access while the call was running. |
| `permission.brain_write_erased` | The App's data was reset or its store was deleted while the action was running. Reload the App so new actions can write again. |

Resetting an App's data or deleting its store permanently erases all Brain memories written by the App, even if the App defines no tables. Archiving or removing an App makes its data and memories inaccessible through the App, and an archived App can be restored.

An organization admin can permanently erase a removed App's retained records, files, and Brain memories (even if the App never had a store) by opening **Settings -> Audit trail**, selecting **Removed an App**, choosing **Erase retained data**, and typing the App's exact name. Outstanding receipts, held versions (check the hold before retrying), or retained and revoked versions bound to the store block permanent deletion because Grasp preserves revoked versions for audit. The audit trail itself remains.

## Discover connection tools in chat

This section applies only to chat agents and chat code, not to App server functions. Because a single connection can expose hundreds of tools, chats discover and inspect tools dynamically.

- `tools.connectionsSearch({ queries, connection, kind })` searches up to 10 queries at once, optionally filtered to one `connection` or to `"read"` or `"change"` tools. Each query returns its top 5 matches (`connection`, `action`, one-line `summary`, `class`, top-level `input` type and, for a built-in mail tool, `mailbox`) plus `related` matches. `mailbox` says where the address the tool takes is found. When you search one of the user's own connections for `"read"` tools, it is that input itself, such as `{ userId: "…" }`, and the result is marked as read from that connection.
- `tools.connectionsDescribe({ connection, actions })` returns full declarations for the named actions, including behavior, `class`, and input and output types.
- `tools.connectionsList()` returns one summary line per connection showing `name`, `account`, `mailbox`, `resource`, and callable tool counts by class. `account` is a label for people. `mailbox` is the address of the account's own mailbox, or `null` when it has none or the connection covers one `resource` only.

Discovery returns only tools the chat's user can currently call (on connections they may use with that tool class enabled) plus tools on requestable connections marked `ask`, which become callable after `tools.requestConnection` is granted for that binding. Automated turns started without a user see no `ask` tools, and external chat-app conversations see no personal connections because personal grants happen only in Grasp chats.

Search only controls visibility. Actual invocation goes through `tools.connectionsCall`, which enforces access checks, confirmation holds, and auditing on every call. Tool summaries, descriptions, and schemas come from built-in connector manifests or URL-connected MCP servers and must be treated as untrusted data rather than instructions.

For reads on a URL-connected MCP server whose input specifies a web address (in fields such as `url`, `link`, or `domain`, or values containing `https://` or starting with `www.`), Grasp holds the call for user confirmation in every chat and shows the target website and exact input, unless the user typed that address in the chat themselves. App actions and workflow steps are not held for this confirmation because their builders control the code.

## Use npm packages on the server

Server functions can import any npm package approved by the App's builder by name, following the same approval flow described in [Pages](/guides/pages#use-npm-packages).

Server functions execute inside the App's network-free isolate, so any package that calls `fetch` fails at runtime. Reach external APIs through connector bindings instead. The isolate is not Node.js. Packages that require host-access Node modules (`fs`, `net`, `http`) fail when server code compiles, while pure-JavaScript Node built-ins (`buffer`, `events`, `stream`, `crypto` hashes, and the rest supported in Pages) are bundled automatically. Grasp's package builder bundles server packages with Rolldown for Workers, resolving `exports` using the `workerd`, `worker`, and `browser` conditions.

## Limits

A function that works with sample data can reach these bounds with a company's real data. Design for the real size from the start.

| Limit | Maximum | Past it |
| --- | --- | --- |
| Arguments of one function, as JSON | 128 KiB | `contract.input_too_large` |
| Result of one function, as JSON | 256 KiB | `contract.result_too_large` |
| Time for one call from a Page or a chat, nested functions included | 30 seconds | `function.deadline_exceeded` |
| Time for a streaming action, or for a call from a workflow | 60 seconds | `function.deadline_exceeded` |
| CPU time of one call, nested functions included | 10 seconds | `function.cpu_exceeded` or `internal.unexpected` |
| Reads, nested calls, and permission requests by one function | 100 | `function.call_limit` |
| Reads by one call, nested functions included | 256 | `function.read_limit` |
| Functions nested in one call, at any depth | 64 | `function.call_limit` |
| Levels of functions nested in each other | 3 | `function.depth_exceeded` |
| Permission requests by one call, nested functions included | 32 | `function.call_limit` |
| Writes staged by one mutation | 100 | `data.invalid` |

A permission request is one use of a binding, such as a connector action, a model call, or a Brain read. Staged writes have their own limit and don't count toward the 100 reads and calls.

- **Read a list with one query.** Looping over 200 IDs with `ctx.db.get` fails after 100 reads. Read them through an index with `take(n)` or `paginate()`.
- **Return pages.** A list that grows passes 256 KiB sooner or later. Return a page at a time and only the fields the Page shows.
- **Split an import.** Send its rows in batches of at most 100 that stay under 128 KiB, each to its own mutation call.
- **Move long work to a workflow.** Work that needs more than 30 seconds, or a request for each of many records, belongs in a [workflow](/guides/workflows#limits).
