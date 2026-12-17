---
title: Workflows
description: Work that runs on its own, for minutes or for weeks, which an App starts and follows.
sidebar:
  order: 5
---

Anything that runs on its own is a workflow: steps that call models and connected apps, wait for an hour or for someone's decision, and pick up where they left off after any failure. A workflow is built in Grasp, by asking for it in a chat or on its canvas, and runs in Grasp's workflow engine; an admin decides which models and connections it may use.

Each published workflow version needs its own approval for each connector binding. While those approvals are pending, new starts are refused and schedules skip occurrences before approval. A run can use only an approval for its own version. Publishing a new version leaves matching approvals for older runs in place. Under **What it may use**, an admin can revoke each version's approval separately. Runs using that approval will fail when they next call the connector.

When upgrading to version-specific approvals, check the version listed for each connector. If a workflow previously reused an older version's approval, approve the published version before starting it again. Existing runs that relied on another version's approval fail at the next connector call. Approving the current version lets new runs start.

An App doesn't contain workflows. It starts them, and follows their runs. This guide shows how.

## Who can read a workflow's data

Grasp checks the sources a workflow may have read, including through its triggers, other workflows and answers from App functions. A grant still counts after revocation because earlier runs and saved state can retain that data. A personal connection belongs to its owner. A shared connection needs a current audience and an active connection.

Sharing checks each recipient, including every current member of a team. Starting a run checks the person it runs for. Grasp checks the viewer again before showing results, error details, saved state, files, traces or decision prompts. This includes builders and admins. Someone who loses access can still see the status of runs their role allows. An App hides waits, history and pending decisions from anyone who no longer has access to the sources. Completed and failed runs stay in the list with `canWatch` set to `false`. A reviewer can decline a withheld decision but cannot approve it.

Grasp checks the runner's source access again when resuming work, including before calls to Apps, connectors and models. For workflows that can read a connection or a team's Brain data, the Brain records only how the run ended. This keeps results and error details out of personal memory if access changes later.

If a source is unavailable, check your team membership and the connection's audience. Reconnect a shared account that needs a new sign-in. If the original source is permanently gone, create a new workflow without the old data. Clearing state alone cannot remove restrictions on past runs.

## Declaring the workflows an App starts

An App declares each workflow it starts as a binding in its definition, with `addBinding`: an alias, the `args` a run starts with and what it `returns`, in `v`'s words, as a function declares them. Like every binding, it grants nothing yet. The App's builders bind the alias to a workflow, and an admin grants the App permission to start it. Until both, every start fails. A start always runs the workflow's live version, the one its builders last published, and a run keeps the version it started on. To go back to an earlier version, restore it from the workflow's History as its draft and publish it again: it goes live as a new version.

Grasp generates the binding into `grasp.config.ts`, which exports it as `bindings.<alias>`:

```ts grasp.config.ts
import { binding, defineApp, v } from "@grasp-os/sdk";

export const bindings = {
  review: binding.workflow("review", {
    args: v.object({ task: v.id("tasks") }),
    returns: v.object({ approved: v.boolean() }),
    events: {
      edited: {
        type: "tasks.task.edited",
        data: v.object({ task: v.id("tasks") }),
      },
    },
    listens: { "do/1/awaitEdit": ["edited"] },
    decisions: {
      approve: {
        value: v.object({ comment: v.string() }),
        context: v.object({ title: v.string() }),
      },
    },
  }),
};

export default defineApp({
  bindings: { workflows: [bindings.review] },
});
```

A workflow that waits for events from the App, or asks people to decide, declares them too: the `events` its Pages and mutations send (each event's `type` and `data`), the `listens` tasks waiting on them, and the `decisions` people answer (each one's `value` and the `context` they review). They are the contract the App relies on, and what `workflows.<alias>` in `@server/_generated/api` names and types. Binding the workflow in the draft writes them in from its live version, with the `bindWorkflow` definition tool, as `review` above declares them.

An App binds a workflow only through its draft: the workflow is bound as the App version you publish becomes current, and an older App version's workflows are bound again if you restore it from History and publish it. Publishing checks that the workflow's live version still has everything the App declares, with the same shapes; what else it has is no concern of the App's.

So a workflow and the Apps bound to it change without downtime:

- **Adding** an event, decision or listen task: publish the workflow; the Apps bound to it keep working. Then bind the workflow again in an App's draft, which declares the addition, and publish the App to use it.
- **Removing** one: first bind the workflow again in each App's draft, leaving it out (`bindWorkflow` takes the `events`, `listens` and `decisions` to declare by name), and publish those Apps. Then publish the workflow without it. Until then, publishing the workflow is refused, naming each App and what it still uses.

Then any of the App's actions and mutations can start it:

```ts server/reviews.ts
import { v } from "@grasp-os/sdk";
import { action, mutation } from "@server/_generated/server";

export const finish = mutation({
  args: { id: v.id("tasks") },
  returns: v.null(),
  handler: async (ctx, args) => {
    await ctx.db.patch("tasks", args.id, { done: true });
    await ctx.workflows.review.start({ task: args.id });
    return null;
  },
});

export const reviewNow = action({
  args: { id: v.id("tasks") },
  returns: v.string(),
  handler: async (ctx, args) => {
    const run = await ctx.workflows.review.start({ task: args.id });
    return run.runId;
  },
});
```

## Starting a run

A function starts one of the App's workflows by its alias:

A mutation and an action both start it with `ctx.workflows.<alias>.start(args)`:

- In a mutation, the start happens only once the mutation's writes commit. If the mutation fails, nothing starts. `finish` above saves the task and starts its review as one change.
- In an action, the start happens right away. It resolves once Grasp has accepted the start, durably: with its `startId`, the workflow `version` it started and the `runId` of its run. The run goes on after the action returns; a Page follows it by that ID.

Grasp checks every start's args against the workflow's, so a start the workflow can't take fails at once.

## Following a run from a Page

`useWorkflow` starts and follows a run from a Page. It shows the run of its latest start, or the run you give it by ID, and updates as the run goes on:

```tsx src/routes/index.tsx
import { Button } from "@grasp-os/app-kit/components/button";
import { Spinner } from "@grasp-os/app-kit/components/spinner";
import { useQuery, useWorkflow } from "@grasp-os/sdk/react";
import { api, workflows } from "@server/_generated/api";
import { createFileRoute } from "@tanstack/react-router";

const Tasks = () => {
  const tasks = useQuery(api.tasks.list, { done: true });
  const review = useWorkflow(workflows.review);
  if (tasks === undefined) {
    return <Spinner className="m-6" />;
  }
  return (
    <main className="flex flex-col gap-3 p-6">
      {tasks.map((task) => (
        <Button
          key={task._id}
          disabled={!review.canStart}
          onClick={async () => await review.start({ task: task._id })}
        >
          Review {task.title}
        </Button>
      ))}
      {review.status === "completed" && (
        <p>{review.result.approved ? "Approved" : "Not approved"}</p>
      )}
      {review.status === "failed" && <p>{review.error.message}</p>}
    </main>
  );
};

export const Route = createFileRoute("/")({ component: Tasks });
```

Before its first start, `useWorkflow` is `idle`, and `loading` while the run you gave it by ID loads. A run is `queued`, `running`, `waiting` (for time, an event or a decision) or `paused`, and it ends `completed` with its `result`, `failed` with its error, or `cancelled`. A run the person may no longer see, such as one whose decision someone else answered, is `unavailable`.

`pause`, `resume` and `cancel` control the run, for whoever may. `send` sends it an event its workflow declares, typed by that event: `review.send(workflows.review.events.<name>, data)`. A mutation sends one the same way, with `await ctx.sendEvent(workflows.review.events.<name>, { runId, data })`: it's sent once the mutation commits, and a refusal can be caught like a start's. To answer a decision the run waits for, make its form with `useForm(workflows.review.decisions.<name>, { defaultValues: { approved: false, value }, onSubmit })` and pass what it submits to `review.respond(wait, answer)`.

`useWorkflow` is built on the workflow reference's own queries and mutations, which a Page can also use directly: `useQuery(workflows.review.queries.run, { runId })` follows one run (`null` for a run the person may not see), `useQuery(workflows.review.queries.canStart)` says whether they may start one, and `useMutation(workflows.review.mutations.start)` starts one with `{ args }`. `mutations.pause`, `.resume` and `.cancel` take `{ runId }`, and `mutations.send` takes `{ runId, event, data }`, the event by its name. `queries.runs` lists the person's runs, and `queries.history` one run's history.

## Events from outside

An outside system, such as a payment provider or a shop, sends events into Grasp through a webhook source. An admin creates one per sender in Workflows › Webhooks, and gives the sender its URL and secret. The sender POSTs each event as JSON, with its type and its data, signed with the secret as [Standard Webhooks](https://www.standardwebhooks.com) describes:

```json
{ "type": "payment.paid", "data": { "invoice": "INV-42", "amount": 120 } }
```

Grasp checks the signature, refuses a delivery more than five minutes old or larger than 64 KiB, and takes a retry with the same `webhook-id` as the same event. A provider that signs its webhooks its own way comes in through its connector instead.

Workflows › Webhooks shows an admin what each source received: when its last event came, how many it accepted and refused in the last 24 hours, and its recent events with their type and how many workflows each started. Grasp keeps an accepted event's data for 24 hours, where an admin can open it (each opening is recorded in the audit trail), and its time and type for seven days; a source lists its newest 1,000. A sender's retry of an event already listed (the same `webhook-id`) isn't listed again; if it started a workflow whose trigger was added since, the event's count rises. A retry that arrives after its event left the list (past seven days, or past the newest 1,000) is listed again. A `webhook-id` reused for a different event (another type, or other data) is refused, and starts no workflow, while Grasp keeps the first event for workflows that wait on the source: for 24 hours from when it came, if an approved `events` permission named the source then and both events' data hold a value to match on. Otherwise the reused ID is accepted as a new event of its type and starts that type's workflows, and the list keeps showing the first event, with the most workflows any one delivery of it started. A delivery Grasp doesn't accept is only counted, by the reason, and nothing of it is kept: its secret was revoked or changed as it arrived, its signing headers were missing or more than five minutes old, its signature was wrong, it was larger than 64 KiB, it was signed but its body wasn't an event, its `webhook-id` came before with another event that Grasp still keeps for waiting workflows, or it was told to try again later. A request to a URL that is no source's is counted nowhere. An admin can also send a source a test event, with a type and data: it shows which triggers start on that type, and starts no workflow.

A workflow starts on a source's events from its Settings, under When it runs: a webhook trigger names the source and the event type, and each such event's `data` is the run's `args`, checked against the workflow's. It starts nothing until an admin allows it. App code never handles the request itself: a workflow started this way calls the App's mutations through its permission.

### Waiting for a webhook event

A workflow can also wait for an event about its own run, such as the payment for the invoice it just sent. Its `events` binding's contract takes the event's type from a webhook source (`ingress: "webhook"`), and an admin names the source as they approve the binding. The wait says which event is the run's own with `match`: a field of the event's data, as a JSON Pointer, and the value it must have.

```json
{
  "id": "paid",
  "type": "waitForEvent",
  "events": "payments",
  "eventType": "payment.paid",
  "match": {
    "field": "/invoice",
    "equals": { "$expr": "send.invoice" }
  },
  "timeout": "5 days"
}
```

Grasp works the value out as the wait is reached, and hands the run only the event whose data has it. A source's events are kept for a day, so a run that starts waiting after its event came still gets it; each run whose wait matches an event gets it once. A wait on a source's type always names its `match`, so no run takes another's event. Approving the permission lets the workflow receive any event the source sends of the types its contract takes.

### Waiting for a connection's event

A run can wait the same way for an event a connection reports, such as the reply to the mail it sent. Its `events` binding's contract takes the connection's own event type, as the connection names it (`m365.mail.received`), from a connection (`ingress: "connector"`), and the event's data is the event's payload. The workflow needs its own permission to read the connection, on the part of it whose events it waits for (a mailbox, or the whole account), allowing the read the event comes from; an admin names that permission as they approve the `events` binding. The wait names its `match` as for a webhook event:

```json
{
  "id": "reply",
  "type": "waitForEvent",
  "events": "mail",
  "eventType": "m365.mail.received",
  "match": {
    "field": "/conversationId",
    "equals": { "$expr": "send.conversationId" }
  },
  "timeout": "5 days"
}
```

A connection's events are kept for a day too, and each run whose wait matches one gets it once, while the workflow's permission to read the connection holds: once it is revoked, no run takes the connection's events, kept ones included. A personal connection's events reach only the runs of its owner, and wake a wait only where its owner approved the binding themself. From that approval on, Grasp reads the connection every minute, whether or not a run is going, and keeps its events for a day in the owner's own store, so a reply that comes between a run's send and its wait still reaches it. A run's event is part of the run: the workflow's builders and admins, who see its runs, see the fields of the owner's mail that a run received. The owner's approval covers the version of the workflow they reviewed, and no later one: a later version may do something else with the mail. Once a later version is published, its runs can't wait for the connection's events: a run that reaches such a wait fails, and its run page says "This run can't wait for events of a personal connection until its owner approves this workflow's use of it. Ask the connection's owner to approve it." The owner approves again, reviewing the version that is live, and its runs wait from then on. Runs of the version they reviewed that are still going keep getting their events until the owner approves a later version: that approval replaces the earlier one, so those runs get no more events, and a run still waiting waits until its timeout. The owner alone starts this, by approving; it ends when the approval is revoked or replaced, when a later version is published and no run of the reviewed version is still going, when the workflow's permission to read the connection is revoked, when the connection is disconnected, or when the owner's data is erased, and what was kept goes at that moment, or, when much was kept, the rest within a quarter of an hour, with no run taking it meanwhile. An approval by another admin reads nothing of a person's connection and keeps nothing: a run that reaches a wait through it fails, and its run page says "This run can't wait for events of a personal connection until its owner approves this workflow's use of it. Ask the connection's owner to approve it." Grasp listens at a limited number of places at once: a run that reaches a wait Grasp can't listen for fails, and its run page says "This run can't wait for that event: Grasp already listens for as many events as it can. Ask an admin to remove triggers or approvals nobody uses, then run it again." A run that was already waiting when its listening was cut waits until its wait's timeout. A run never gets the mail it sent itself as the event it waits for. Grasp starts the triggers of a connection's events within the minute it reads them; when many events have waiting runs at once, handing them to those runs can take some minutes longer, the oldest of each connection first. An event many runs wait for reaches a few of them each minute, as Grasp delivers it again. Grasp stops delivering an event a day after it read it, or after its delivery failed 48 times: a run that was waiting for it and hasn't got it by then never gets it and waits until its timeout, and the activity log records the event as dropped. A contract takes outside events from a webhook source or from a connection, not both.

## What a workflow is made of

A workflow is saved as JSON in the `workflow/1` format, which the canvas draws and the chat edits. It uses the same words as an App: the run's `args` and what it `returns` (with its `result`), its `params`, and the `bindings` it needs, by kind (`model`, `apps`, `connectors`, `decisions`, `events`, `files`, `brain`), each of which an admin approves. Its `$schema` is `https://joingrasp.app/schemas/workflow.v1.json`, the JSON Schema an editor checks its shape with; Grasp's own check stays the authority. Its steps are `call` (a connection's action, an App's function, the run's own files, or the Brain's recall, skills and entities), `generate` (an answer from the workflow's model), `decide` (a person's decision), `waitForEvent`, `wait`, `forEach`, `if`, `try` and `raise`.

Grasp checks a literal `result` against `returns` before publication. When any part of the result is an expression, Grasp checks the computed value when the run finishes. No field in a workflow definition may be named `__proto__`.

Each `forEach` list can hold up to 1,000 items. A run can visit up to 10,000 items across all loops, including nested loops. Testing an item's `while` condition counts as a visit, even if the loop stops there. Skipping every step in the body also counts. A retry of a step adds no visit, and replay counts the same visits once. Going over the limit stops the run with `workflow.loop_limit`, even inside a `try`. Split larger workloads across runs. The separate limit of 1,000 steps still applies.

A value a step passes may be an expression in JavaScript, `{ "$expr": "invoice.total > params.limit" }`. It reads the run's `args`, `params`, `state` and `run` (`run.id`, and `run.startedAt`, when the run started in milliseconds since the epoch, so a scheduled run finds its week without a clock), and each earlier step's result by the step's ID. Expressions only read: they can't reach an object's prototype (`constructor`, `prototype`, `__proto__`), use a computed name such as `lines[index]`, or call anything but the methods of strings, numbers and lists, and `JSON.stringify(value)` and `JSON.parse(text)` to write and read JSON text, such as an HTTP request's body.

From the JSON, Grasp generates the TypeScript that runs, which reads like an App's code:

```text
export default defineWorkflow({
  args: v.object({ mailbox: v.string(), email: v.string(), total: v.number() }),
  returns: v.object({ sent: v.boolean() }),
  bindings: { connectors: { mail: { sendMail: "users.sendMail" } } },
  handler: async (ctx, args) => {
    if (args.total > 1000) {
      throw new AppError("billing.too_large", "The invoice is over the limit.");
    }
    await ctx.connections.mail.sendMail(
      {
        mailbox: args.mailbox,
        message: {
          subject: "Your invoice",
          body: { content: "Your invoice is attached." },
          toRecipients: [{ emailAddress: { address: args.email } }],
        },
      },
      { step: "send" }
    );
    return { sent: true };
  },
});
```

For a company-wide Brain search, use the default `brain` alias. The request and result match an [App action](/guides/server-functions). A workflow also records the step ID so that it can resume. Recall and entity lookups exclude files synced from selected places on shared connections. Workflows cannot use the App-only `remember` and `forget` operations.

```json
{
  "id": "policy",
  "type": "call",
  "brain": "brain",
  "action": "recall",
  "args": {
    "question": "When can a customer return an order?",
    "budget": { "tokens": 1200 }
  }
}
```

A `call` step reaches the run's own files through a `files` binding: `read` (a text, CSV, Markdown or JSON file of up to 512 KB, whole), `write` (a text file, from its name, type and text), `list` and `delete`, as `ctx.files.<alias>.read(…)`. A run's files are its own: a file is named by its ID, and that ID finds nothing in any other run. A `call` step recalls from the Brain with no binding declared, by the Brain's own alias (`"brain": "brain"`, as `ctx.brain.brain.recall(…)`), or through a `brain` binding the workflow declares under another alias, which an admin approves; a binding declared under `brain` itself is the one used. Either way: `recall`, with a `question`, a `budget` of `tokens` and, to read the past, `asOf`, as `ctx.brain.<alias>.recall(…)`. A workflow that reads the Brain closes every App it reaches to guests, as an App that reads it does. It takes the same request and answers the same pack as an App's `ctx.brain.recall` (see [Server functions](/guides/server-functions)), with only what everyone in the company may read, whoever the run acts for (who started it, or whoever created the trigger or schedule that started it): never what only some teams may read, so what a run passes on, to an App, a decision or its result, holds nothing a member of the company couldn't read where it comes from. A run's recall finds what everyone in the company may read: uploads shared with everyone, the company's vision once Grasp's first conversation with the company is in, and its teams once the admin confirmed them. A company new to Grasp may have none of that yet, so a run's recall can return an empty pack (no `items`): a workflow must handle one. What a run recalled is checked again before anything leaves it and before its result is shown: once a source it recalled is erased or no longer readable by the whole company, or the run's grant to read the Brain is revoked (a read by the Brain's own alias has none to revoke), or the person it ran for has left, its result is withheld from everyone, admins included, as `brain.revoked`, while its status and times stay. A run that recalled is never copied into its person's Brain beyond how it ended. Nor is a run that took in anything from outside the company: any call through a connection, an event (unless an App that holds nothing from outside sent it), a start by a trigger other than a schedule, or an answer or start from an App that may hold data from outside the company, such as one an email address's trigger feeds or one ever shared with a guest. A run that starts from what such a run kept in the workflow's `state` counts too, and so does every later run that starts from what it kept in turn, until the workflow's builders or an admin reset its state. The same alias, declared or the Brain's own, selects and reads the Brain's skills: `skills.select` (with a `task`) and `skills.read` (with a `skill` at the version a selection gave), as `ctx.brain.<alias>.skills.select(…)` and `.read(…)`, the same skills and answers as an App's `ctx.brain.skills`. A run keeps a record of every skill it was shown by `select` and read by `read`: once one of them is erased, or the run's grant to read the Brain is revoked, its result is withheld as `brain.revoked`, the same as for what it recalled. The same alias reads entities: `entities.find` and `entities.get`, as `ctx.brain.<alias>.entities.find(…)` and `.entities.get(…)`, with the same requests and answers as an App's (see [Server functions](/guides/server-functions)), as everyone in the company may read them. Everything either hands a run is kept with the run like what it recalled, by every source version it rests on. For a card that is its memories, what makes its entity there at all, its name and each related entity's, what makes a memory contested or a confirmation count, and the memory past the page that `next` says follows. For a page of entities it is each one's name, what makes it there, what made it match the name or identifier asked, and the entity past the page. So the run's result is withheld as `brain.revoked` once any of them is erased or no longer readable by the whole company. A connection's action that answers a file, such as an email's attachment, can keep it in the run's files with `into`, and one that sends files can attach the run's files with `from`, each naming a files binding:

```json
{
  "id": "invoice",
  "type": "call",
  "connection": "mail",
  "action": "users.messages.attachments.get",
  "args": {
    "mailbox": { "$expr": "args.mailbox" },
    "message": { "$expr": "args.message" },
    "attachment": { "$expr": "args.attachment" }
  },
  "into": "runFiles"
}
```

Its result names the kept file (`invoice.file`) in place of its content, which a later step reads (`{ "files": "runFiles", "action": "read", "args": { "file": { "$expr": "invoice.file.file" } } }`) or attaches.

In a draft test run, give each files action its own answer under `fixtures[alias].result`. For example, `{ "runFiles": { "result": { "list": [], "delete": null } } }` answers both actions on `runFiles`. Grasp checks all supplied file answers before starting, once for the whole test when testing recent items. Calling an action without an answer fails the run. Use `"write": null` and `"delete": null` to allow those actions in the test.

A file reference contains `file` (a UUID), `name`, `type` (the media type), `size` in bytes and `sha256` (64 lowercase hexadecimal digits). Word files need a `.docx` extension and Excel files need `.xlsx`. Text files need no particular extension.

Use well-formed UTF-8 text for read answers and writes. Grasp rejects text that contains a NUL character or starts with a binary file signature such as `%PDF-`.

- For `read`, supply `{ file, text }` with a reference whose size and SHA-256 match the UTF-8 bytes of the text. A leading byte order mark counts toward the size and hash and is removed from the returned text. You can omit the UUID from a read reference. If you include one, Grasp validates it. The result always uses the requested ID.
- For `write`, Grasp generates a file reference with a distinct test UUID for each call, stable across retries. The result takes the name and type from the call and computes the size and SHA-256 from the written text.
- For `list`, supply an array of full references, including their UUIDs. Test calls store no files, so writes and deletes leave the list and read answers unchanged.

Each `ctx` call is a durable step: its result is recorded, and a run that picks up again after a failure gets it back rather than calling again. Until its result is recorded, a step may run more than once: Grasp tries it again after a failure that trying again may fix (a timeout, a busy service), and when Grasp itself restarted while it ran, which counts as no failure (a step restarted 10 times fails). For [SDK connectors](/guides/connectors), Grasp passes the same key on every attempt. The connector handler reads it from its own `ctx.call.key`. A connector can use that key to deduplicate a write or find its previous result. Other servers receive no key, so Grasp never retries a write with an unknown outcome. `{ step: "send" }` names the canvas step it belongs to. A step fails with an error that has a `code`, such as `connect.rate_limited`, a `message` and sometimes `details`; a `try` step's `catch` takes errors by `code`, and a `raise` step fails the run with an error of the workflow's own, in its own namespace (`billing.too_large`), never the platform's.

### Calling an App's functions

A workflow can call an App's queries and mutations, never its actions. Its `apps` binding names the App by its ID, and each function by the ID the App's definition gives it, with the function's path as a readable hint:

```json
{
  "bindings": {
    "apps": {
      "notes": {
        "app": "<App ID>",
        "functions": { "<function ID>": "notes.create" }
      }
    }
  },
  "steps": [
    {
      "id": "made",
      "type": "call",
      "app": "notes",
      "function": "<function ID>",
      "args": { "title": { "$expr": "args.title" } }
    }
  ]
}
```

The generated code calls it as `ctx.apps.notes.notes.create({ title: args.title }, { step: "made" })`, named by the path in its `functions` hint, which Grasp updates to the function's current path each time the draft is saved. The call itself goes by the function's ID, so renaming the function in the App never breaks the workflow, and a run already under way keeps calling the same function. A run calls a function only once an admin has granted the workflow `call` on exactly that function, and it acts as the run's person, within the App's roles and row rules. Publishing refuses a function the App no longer offers, and a run calling one that was removed since, or whose grant was revoked, fails that step (`workflow.app_function_unavailable`, `workflow.call_denied`). An App whose permission to read the Brain names teams answers no workflow: the grant to call it is refused, and so is a call (`permission.team_brain_workflow`). A test run answers an App call from its fixtures, under `<alias>/<function ID>`, and never reaches the App.
