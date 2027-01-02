---
title: Workflows
description: Build durable workflows from JSON definitions, start and follow runs from Apps, and handle events, files, Brain reads, Souls and failures.
sidebar:
  order: 5
---

Anything that runs on its own is a workflow. Steps call models, connected apps, App functions, run files and the Brain, ask a Soul for a draft, wait for time, events or human decisions, and resume where they left off after a failure.

Builders and agents author workflows as `workflow/1` JSON definitions in chat or on the canvas. Grasp validates the definition, generates TypeScript against `@grasp-os/sdk/workflow` and seals the run plan for the workflow engine. An App never contains workflows. It declares bindings to workflows, starts runs and follows them. See the [Workflow API reference](/reference/workflow), [App API reference](/reference/app) and [React API reference](/reference/react) for full type definitions.

## Connector approvals per version

Each published workflow version requires its own admin approval for every connector binding. While approvals are pending, new starts are refused and scheduled triggers skip occurrences before approval.

A run uses only an approval granted for its own version. Publishing a new version keeps matching approvals for older active runs in place. Under **What it may use**, an admin can revoke each version's approval separately, and runs using that approval fail at their next connector call.

## Set up and change triggers

Builders can add triggers before a workflow is first published, and admins can approve them. Until then nothing starts: mail to an email trigger's address bounces, connected apps are not listened to, and a schedule's first run is the first one due after publishing.

- **Changing a trigger.** Only its owner can change it, while they still build the workflow. The address, approvals and on or off state stay the same. A trigger keeps its connection and event, or its webhook source and event type. For another one, add a new trigger, which needs its own approval.
- **Inputs.** A published workflow's new triggers, and changes to them, are checked against the live version, never the draft. Publishing a version that needs a new input stops triggers that do not fill it until their owner changes them.
- **Recent emails.** People who build the workflow can see what became of an email trigger's latest 10 messages from the last seven days: started a run, waiting (at the hourly limit, or because the workflow can't start a run now), dropped after waiting a day, or refused and why. The list never shows the sender or content. Bounced mail is not recorded.

## Who can read a workflow's data

Grasp tracks every source a workflow may have read, including triggers, other workflows and answers from App functions. A grant still counts after revocation because earlier runs and saved state can retain that data. A personal connection belongs to its owner, and a shared connection requires both a current audience and an active connection.

- **Sharing and starting.** Sharing checks each recipient, including every current member of a team. Starting a run checks the person the run acts for.
- **Viewing run details.** Grasp re-checks the viewer before showing results, error details, saved state, files, traces or decision prompts, including for builders and admins. Anyone who loses access can still see run status if their role allows it.
- **Behavior inside Apps.** An App hides waits, history and pending decisions from anyone who lost source access. Completed and failed runs stay in the list with `canWatch` set to `false`. A reviewer can decline a withheld decision, never approve it.
- **Resuming runs.** Grasp re-checks the runner's source access whenever a run resumes, including before calls to Apps, connectors and models.
- **Brain memory boundary.** For workflows that can read a connection or a team's Brain data, the Brain records only how the run ended so results and error details stay out of personal memory if access changes later.

If a source becomes unavailable, check team membership and the connection's audience, and reconnect a shared account that needs a new sign-in. If the original source is permanently gone, create a new workflow without the old data. Clearing state alone cannot remove restrictions carried from past runs.

## Declaring the workflows an App starts

Declare each workflow an App starts as a binding in the App's definition with `addBinding`. Specify an alias plus the `args` and `returns` shapes using `v`. Like every binding, declaring it grants nothing by itself. The App's builders bind the alias to a workflow, and an admin grants the App permission to start it. Until both are in place, every start fails.

Every start runs the workflow's live (most recently published) version, and each run stays on the version it started with. To revert to an earlier version, restore it from the workflow's History into the draft and publish it again so it goes live as a new version.

Grasp generates the binding into `grasp.config.ts` and exports it under `bindings.<alias>`.

```ts grasp.config.ts
import { binding, defineApp, v } from "@grasp-os/sdk/app";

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

When a workflow waits for events from the App or asks people for decisions, the binding also declares `events` (each event's `type` and `data`), `listens` (the tasks waiting on those events) and `decisions` (each decision's `value` and review `context`). These form the contract that types `workflows.<alias>` in `@server/_generated/api`. Binding the workflow in the App draft with `bindWorkflow` populates them from the workflow's live version.

An App binds workflows only through its draft. Publishing binds the workflow as the new App version goes live, and restoring an older App version from History and republishing binds that version's workflows again. Publishing verifies that the workflow's live version still exposes every declared event, listen task and decision with matching shapes. Extra items on the workflow do not affect the App.

Follow this order to evolve a workflow and its bound Apps without downtime.

- **Adding an event, decision or listen task.** Publish the workflow first so bound Apps keep running. Then run `bindWorkflow` in each App draft to pick up the addition, and publish the App to use it.
- **Removing an event, decision or listen task.** First run `bindWorkflow` in every bound App draft with the removed item omitted (`bindWorkflow` accepts the `events`, `listens` and `decisions` names to keep) and publish those Apps. Then publish the workflow without it. Publishing the workflow earlier is refused and names each App and item still in use.

## Starting a run

App mutations and actions start a bound workflow by its alias with `ctx.workflows.<alias>.start(args)`. Grasp validates `args` against the workflow's schema immediately and rejects invalid arguments before starting a run.

```ts server/reviews.ts
import { v } from "@grasp-os/sdk/app";
import { workflows } from "@server/_generated/api";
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

export const notifyEdited = mutation({
  args: { id: v.id("tasks"), runId: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    await ctx.sendEvent(workflows.review.events.edited, {
      runId: args.runId,
      data: { task: args.id },
    });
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

Starts behave differently in mutations and actions.

- **In a mutation.** `ctx.workflows.<alias>.start(args)` stages the start with the mutation's writes and executes it only after the transaction commits. If the mutation throws, nothing starts. In `finish` above, marking the task done and starting its review happen together.
- **In an action.** `ctx.workflows.<alias>.start(args)` starts immediately and resolves once Grasp has durably accepted the start, returning `{ startId, runId, version }`. The run continues after the action returns, and a Page can follow it with `runId`.

Mutations also send events to an active run with `await ctx.sendEvent(workflows.<alias>.events.<name>, { runId, data })`. Like starts, events are staged until commit and refusals can be caught inside the handler. See [Server functions](/guides/server-functions) for staging limits and delivery checks.

## Following a run from a Page

Use `useWorkflow` from `@grasp-os/sdk/app/react` to start a run from a Page or track an existing run by ID. Without `{ runId }`, the hook follows the latest run started through that hook instance. With `{ runId }`, it follows that specific run and updates live.

```tsx src/routes/index.tsx
import { Button } from "@grasp-os/app-kit/components/button";
import { Spinner } from "@grasp-os/app-kit/components/spinner";
import { useQuery, useWorkflow } from "@grasp-os/sdk/app/react";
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

The `status` field narrows the run state on the object returned by `useWorkflow`.

| Status | Meaning |
| --- | --- |
| `idle` | No run has been started yet and no `runId` was passed |
| `loading` | Fetching the run passed via `{ runId }` |
| `queued`, `running`, `waiting`, `paused` | Run is active or waiting on time, an event or a decision |
| `completed` | Run finished with typed `result` |
| `failed` | Run failed with sanitized `error` |
| `cancelled` | Run was cancelled |
| `unavailable` | Run is no longer visible to this person (for example, someone else answered its decision) |

Use the commands returned by `useWorkflow` to control and interact with the selected run.

- `pause()`, `resume()` and `cancel()` control the run when `canPause`, `canResume` or `canCancel` is `true`.
- `send(workflows.review.events.<name>, data)` sends a declared event to the run, typed by that event's schema.
- `respond(wait, answer)` submits a decision response for a wait in `review.waits`. Build the decision form with `useForm(workflows.review.decisions.<name>, { defaultValues: { approved: false, value }, onSubmit })` and pass the submitted answer to `respond`.

`useWorkflow` is built on ordinary queries and mutations exposed on `workflows.<alias>`, which Pages can also call directly with `useQuery`, `usePaginatedQuery` and `useMutation`.

- `workflows.<alias>.queries.run` takes `{ runId }` and returns the run snapshot or `null` if the person may not see it.
- `workflows.<alias>.queries.canStart` returns whether the person can start a run.
- `workflows.<alias>.queries.runs` lists the person's runs, and `queries.history` lists one run's history.
- `workflows.<alias>.queries.decisions` and `queries.decision` are generated when the binding declares decisions.
- `workflows.<alias>.mutations.start` takes `{ args }`. `mutations.pause`, `mutations.resume` and `mutations.cancel` take `{ runId }`. `mutations.send` (generated when the binding declares events) takes `{ runId, event, data }`, naming the event by its alias.

See [Testing](/guides/testing) and the [Testing API reference](/reference/testing) for testing Apps that start and follow workflows.

## Events from outside

External systems such as payment providers or stores send events into Grasp through a webhook source. An admin creates one source per sender under **Workflows › Webhooks** and configures the sender with the source's URL and secret. The sender POSTs each event as JSON signed according to [Standard Webhooks](https://www.standardwebhooks.com).

```json
{ "type": "payment.paid", "data": { "invoice": "INV-42", "amount": 120 } }
```

Grasp verifies the signature, rejects deliveries older than five minutes or larger than 64 KiB, and deduplicates retries carrying the same `webhook-id`. Providers that sign webhooks with a custom scheme integrate through a connector instead.

Under **Workflows › Webhooks**, admins inspect when each source last received an event, 24-hour accepted and refused counts, and recent deliveries with event type and started workflow counts.

- **Retention.** Accepted event payloads are kept for 24 hours (opening a payload is written to the audit log). Event timestamps and types are kept for seven days, and each source lists its newest 1,000 deliveries.
- **Retries.** Resending a `webhook-id` already in the list does not add a duplicate row. If a new trigger was added since the first delivery and starts on the retry, the listed count increases. Retries arriving after seven days or after leaving the newest 1,000 are listed again.
- **Reused `webhook-id` with a different event.** If the first event is still kept for waiting workflows (within 24 hours, an approved `events` permission named the source when it arrived, and both payloads contain matchable values), Grasp refuses the conflicting delivery and starts no workflow. Otherwise Grasp accepts it as a new event, starts triggers for its type and keeps the first row showing the highest started count from any delivery of that ID.
- **Refused deliveries.** Unaccepted deliveries are only counted by reason with nothing stored. Reasons cover revoked or rotating secrets, missing or stale signing headers (over five minutes old), bad signatures, bodies over 64 KiB, signed bodies that are not valid events, conflicting reused `webhook-id` values, and temporary backpressure asking the sender to retry later. Requests to unknown URLs are never counted.
- **Test events.** Admins can send a test event with a type and data to preview matching triggers without starting any workflow. Triggers of a workflow that was never published do not match.

To start a workflow from a webhook, add a webhook trigger under the workflow's **Settings › When it runs**, naming the source and event type. Each event's `data` becomes the run's `args` (validated against the workflow schema), and nothing starts until an admin approves the trigger. App code never handles raw webhook requests directly. Instead, a triggered workflow calls App mutations through an approved App binding.

### Waiting for a webhook event

A running workflow can wait for an event correlated to its own run, such as payment for an invoice it sent. Its `events` binding contract takes the event type from a webhook source (`ingress: "webhook"`), and an admin picks the source when approving the binding. The `waitForEvent` step defines `match` with a JSON Pointer `field` into the event's `data` and the `equals` value it must match.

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

Grasp evaluates `equals` when the step is reached and delivers only events matching that value. Webhook events are retained for 24 hours, so a run that starts waiting shortly after an event arrived still receives it. Each run whose wait matches an event gets it once. Every webhook wait requires `match` so runs cannot intercept each other's events. Approving the binding lets the workflow receive any event of the contract's types from that source.

### Waiting for a connection's event

A run can also wait for an event reported by a connection, such as a reply to an email it sent. The `events` binding contract takes the connection's event type (for example `m365.mail.received`) with `ingress: "connector"`, and the event payload becomes the event's `data`. The workflow needs its own read permission on the target scope of the connection (such as a mailbox or the full account), and an admin names that permission when approving the `events` binding.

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

A contract accepts external events from either a webhook source or a connection, never both. Connection events follow these retention, ownership and delivery rules.

- **Retention and revocation.** Connection events are kept for one day, and each matching wait receives an event once while the workflow's connection read permission remains active. Once that permission is revoked, no run receives events from the connection, including already-stored ones.
- **Personal connections.** Only the owner's runs can receive events from a personal connection. The owner must be an admin and approve the `events` binding themselves. Another admin cannot consent for them. Once the owner approves, Grasp polls every minute whether or not a run is active, storing events for one day in the owner's own store so replies arriving between a send and a wait are not missed. Any event delivered to a run becomes part of that run, so workflow builders and admins who can view the run see the fields delivered to it.
- **Unchanged event binding.** If the new version keeps the same event binding, an existing approval can still satisfy the start check. The owner's consent covers only the version they reviewed. A run of the new version that reaches the wait without that consent fails with `workflow.event_unconsented`. Approving the same binding for the new version replaces the earlier approval, so outstanding waits under the old approval can time out.
- **Changed event binding.** Changing the alias or contract requires a separate approval. Without a matching approval the run cannot start (`workflow.binding_unapproved`). Approving the changed binding leaves the earlier declaration's approval intact.
- **Events kept across versions.** Replacing an approval can leave polling active. If the owner approves a new version for the same connection, resource, read action and event type, its runs can receive matching, unexpired events kept before the new approval. When an approval ends, Grasp stops delivery under that approval immediately. Cleanup removes stored personal events that no longer have an authorized use, in batches if needed.
- **Listener capacity and delivery.** Grasp listens at a bounded number of sources at once. A run reaching a wait beyond capacity fails with `"This run can't wait for that event: Grasp already listens for as many events as it can. Ask an admin to remove triggers or approvals nobody uses, then run it again."` A run already waiting whose listener is removed waits until timeout. A run never receives mail it sent itself as a matching event. Triggers start within the minute an event is read, while high wait backlogs deliver oldest-first per connection across subsequent minutes. Delivery stops after one day or 48 failed attempts, recording the event as dropped in the activity log and leaving remaining waits to time out.

## What a workflow is made of

Workflows are definition-driven. You author and edit a workflow as a `workflow/1` JSON document, and Grasp compiles it into sealed TypeScript that runs on `@grasp-os/sdk/workflow`.

### Definition format vs generated SDK code

A `workflow/1` document declares `$schema` as `https://joingrasp.app/schemas/workflow.v1.json` so editors validate its shape, while Grasp's own validator stays the authority. No field anywhere in a workflow definition may be named `__proto__`.

- **Inputs and outputs.** Use [compact JSON value descriptors](/guides/project#the-definition) for `args`, `returns`, each parameter's `type` in `params` and each key in `state`. Parameters hold tunable values. State persists across runs.
- **Bindings.** Declare resources by kind under `bindings` (`model`, `apps`, `teammates`, `connectors`, `decisions`, `events`, `files`, `brain`). Approval depends on the resource. An admin grants `call` for each App function. For [personal connection events](#waiting-for-a-connections-event), the owner must be an admin and approve the binding themselves. The default `brain` alias needs no binding or approval. A `teammates` binding needs no approval either.
- **Steps.** Supported step types are `call` (connection action, App function, run file operation, Brain read or a Soul's draft), `generate` (model call), `decide` (human decision), `waitForEvent`, `wait`, `forEach`, `repeat`, `if`, `try`, `raise`, `end` and `value`.
- **Finishing early.** An `end` step completes the run where it stands, inside any branch, loop, `try` or `catch`, and no later step runs. Use it for an expected outcome such as a declined or duplicate request, and `raise` for an error. Give it a `result` of the shape `returns` declares, for example `{ "id": "declined", "type": "end", "result": { "status": "declined" } }`, or leave `result` out when the workflow declares no `returns`. The run's trace shows which `end` it reached.
- **Choosing a path.** An `if` step with a `case` names the path its `then` takes. To choose between more than two paths, put one `if` with its own `case` alone in the `else`, without an `if` field: the builder shows them as one choice, with a named path for each `case` and the last `else` as "Otherwise". The first condition that holds decides. Give the first step a `title` that names the choice. A `case` is a label and doesn't change the run.
- **Preparing a value.** A `value` step works out a value that later steps read by its ID, such as a total, joined text or a fallback. `{ "id": "total", "type": "value", "value": { "$expr": "args.net + args.tax" } }` is read as `total`. It calls nothing, doesn't count toward the step limit and never appears in a run's trace. A `value` skipped by its `if` is `null`.
- **Result validation.** Set `result` to a JSON value matching `returns`. Any part can be an expression such as `{ "$expr": "invoice.id" }`. Grasp checks a literal result before publication. When any part of `result` uses an expression, Grasp checks the computed value when the run finishes, and one that doesn't match `returns` fails the run with `workflow.output_invalid`, which no `try` catches. The same checks apply to the `result` of an `end` step.
- **Workflow state.** Only `call` and `generate` steps write `state`, using `output` for the step's result. Expressions read `state.<key>` from the snapshot taken at run start, returning `undefined` for unwritten keys or keys whose stored value no longer matches the current schema. Exceeding 64 KB fails the step with `workflow.state_too_large` and ends the run with `workflow.failed_after_effect`.

From the validated JSON document, Grasp generates two outputs at build time. One is a sealed execution table that the host enforces on every step, and the other is readable TypeScript targeting `@grasp-os/sdk/workflow` (what runs and what exports produce). You inspect the generated TypeScript rather than editing it by hand.

```ts invoice-workflow.ts
import { KnownError, defineWorkflow, v } from "@grasp-os/sdk/workflow";

export default defineWorkflow({
  args: v.object({ mailbox: v.string(), email: v.string(), total: v.number() }),
  returns: v.object({ sent: v.boolean() }),
  bindings: { connectors: { mail: { sendMail: "users.sendMail" } } },
  handler: async (ctx, args) => {
    if (args.total > 1000) {
      throw new KnownError(
        "billing.too_large",
        "The invoice is over the limit."
      );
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

### A whole definition

This workflow reads a list of messages, has the model pick out what each asks for, asks a person about large amounts and mails the answer, trying again when the mail service is busy. Every deployment has the contracts `grasp/model-step` and `grasp/approval`. The mail contract stands in for one of your own catalog: a connector action's contract has a key that changes with its content.

```json
{
  "$schema": "https://joingrasp.app/schemas/workflow.v1.json",
  "args": {
    "kind": "object",
    "fields": {
      "messages": {
        "kind": "array",
        "item": {
          "kind": "object",
          "fields": {
            "from": { "kind": "string", "email": true },
            "text": { "kind": "string" }
          }
        }
      }
    }
  },
  "params": {
    "limit": {
      "label": "Ask a person above",
      "type": { "kind": "number", "default": 500 },
      "sensitive": false
    }
  },
  "bindings": {
    "model": { "contract": "grasp/model-step" },
    "connectors": {
      "mail": { "contract": "connector/mail/mail.send.0123456789abcdef" }
    },
    "decisions": { "review": { "contract": "grasp/approval" } }
  },
  "steps": [
    {
      "id": "requests",
      "type": "forEach",
      "items": { "$expr": "args.messages" },
      "do": [
        {
          "id": "request",
          "type": "generate",
          "instructions": "Read the refund this message asks for.",
          "input": { "text": { "$expr": "item.text" } },
          "returns": {
            "kind": "object",
            "fields": {
              "reason": { "kind": "string" },
              "amount": { "kind": "number" }
            }
          }
        },
        {
          "id": "approval",
          "type": "decide",
          "if": { "$expr": "request.amount > params.limit" },
          "decision": "review",
          "recipients": ["role:admin"],
          "prompt": "Approve this refund?",
          "input": {
            "reason": { "$expr": "request.reason" },
            "amount": { "$expr": "request.amount" }
          },
          "timeout": "3 days"
        },
        {
          "id": "answer",
          "type": "try",
          "try": [
            {
              "id": "send",
              "type": "call",
              "connection": "mail",
              "action": "mail.send",
              "args": {
                "to": { "$expr": "item.from" },
                "subject": "Your refund",
                "text": {
                  "$expr": "approval === null || (!approval.timedOut && approval.approved) ? 'It is on its way.' : 'We will come back to you.'"
                }
              }
            }
          ],
          "catch": {
            "code": "connect.rate_limited",
            "retry": {
              "attempts": 3,
              "delay": "1 minute",
              "backoff": "exponential"
            },
            "do": [
              {
                "id": "unsent",
                "type": "raise",
                "error": {
                  "code": "refund.unsent",
                  "message": "The mail service stayed busy."
                }
              }
            ]
          }
        }
      ]
    }
  ]
}
```

- **`generate`** asks the workflow's model for a value of the shape `returns`. It needs `bindings.model`.
- **`decide`** asks 1 to 16 `recipients`, each `person:<user ID>`, `team:<team ID>` or `role:admin`, `role:builder` or `role:user`, and the first answer decides. Its result is `{ timedOut: false, approved, by, payload }`, or `{ timedOut: true }` once `timeout` passes, which is never an approval. The person a run acts for can't answer its decision.
- **`forEach`** runs `do` for each item in order, with `item` in scope. An optional `while` checks each item before its steps run and stops at the first false result. Use `collect` to keep one value per completed item.
- **`try`** runs its steps, and `catch` takes a failure with the error code `code`, or any failure if it names none, while its `when` holds. `retry` makes the call that failed again, up to `attempts` times in all (1 to 5), with a `constant`, `linear` or `exponential` backoff. `do` lists the steps to run once the attempts are over, with `error` in scope. Without it the run goes on past the failure. At most one `try` with a `retry` can stand around a step.
- **`wait`** takes `for`, such as `"3 days"`, or `until`, an expression in epoch milliseconds.
- **`if`** takes `condition`, `then` and an optional `else`.
- **`raise`** takes `error`, with a `code` in a namespace of the workflow's own, such as `invoice.rejected`, a `message` and optional `details`.

### Collect results from a loop

After each `do`, `collect` can read `item`, earlier results outside the loop and the results of top-level steps in `do`. Give it a single value such as `{ "$expr": "extract" }` or build an object. Later steps read the ordered list by the loop's ID. The steps inside stay local to that item.

For example, with a model binding and a list of invoices in `args.invoices`, these steps extract the total from each invoice and add the totals together.

```json
[
  {
    "id": "invoices",
    "type": "forEach",
    "items": { "$expr": "args.invoices" },
    "do": [
      {
        "id": "extract",
        "type": "generate",
        "instructions": "Read the invoice total in cents.",
        "input": { "$expr": "item.text" },
        "returns": {
          "kind": "object",
          "fields": { "total": { "kind": "number" } }
        }
      }
    ],
    "collect": {
      "id": { "$expr": "item.id" },
      "total": { "$expr": "extract.total" }
    }
  },
  {
    "id": "summary",
    "type": "value",
    "value": {
      "$expr": "invoices.reduce((sum, invoice) => sum + invoice.total, 0)"
    }
  }
]
```

An empty list or a `while` that stops immediately gives `[]`. If the loop's `if` skips it, its result is `null`. Without `collect`, the loop has no result.

### Paginate or poll with repeat

Use `forEach` when you already have a list. Use `repeat` when the next page or the decision to continue depends on the last response. Each turn runs `do`, saves `collect` if present, then checks `until`. A truthy result ends the loop, including that last turn in the collection. Otherwise `next` becomes `current` for the next turn. Without `next`, the value stays the same.

For example, suppose your `shop` connection accepts a null cursor for the first page and returns `items` and `nextCursor`. The starting value `initial` defaults to `null`. Use the action and cursor fields your connector declares.

```json
{
  "id": "pages",
  "type": "repeat",
  "initial": null,
  "do": [
    {
      "id": "page",
      "type": "call",
      "connection": "shop",
      "action": "orders.list",
      "args": { "cursor": { "$expr": "current" } }
    }
  ],
  "collect": { "$expr": "page.items" },
  "until": { "$expr": "!page.nextCursor" },
  "next": { "$expr": "page.nextCursor" }
}
```

A later step can read `pages.flat()` for all orders. To process each page as it arrives, put a `forEach` over `page.items` inside `do`. Its `item` and the page's `current` are both available. A nested `repeat` can read the outer `current` in `initial`, then has its own.

For polling, wait between checks. This example checks an export once a minute until it succeeds or fails.

```json
{
  "id": "poll",
  "type": "repeat",
  "do": [
    { "id": "pause", "type": "wait", "for": "1 minute" },
    {
      "id": "job",
      "type": "call",
      "connection": "shop",
      "action": "exports.get",
      "args": { "id": { "$expr": "args.exportId" } }
    }
  ],
  "until": { "$expr": "job.status === 'done' || job.status === 'failed'" }
}
```

Only `collect`, `until` and `next` can read the completed turn's top-level step results. As with `forEach`, the loop gives a result only with `collect`. If its `if` skips it, the result is `null` and no turn runs.

### Expressions and execution limits

Any value passed by a step can be a JavaScript expression wrapped as `{ "$expr": "invoice.total > params.limit" }`.

- **Readable roots.** Expressions read `args`, `params`, `state`, `run` (`run.id` and `run.startedAt` in epoch milliseconds so scheduled runs compute dates deterministically without a clock), `inbox.<events>` (reply-to address for an inbound email event binding), earlier step results by step ID, `item` inside `forEach`, `current` inside `repeat`, `error` inside `catch`, and `output` inside a step's `state` write.
- **Allowed operations.** Expressions are read-only. They cannot access prototypes (`constructor`, `prototype`, `__proto__`), use computed bracket keys like `lines[index]`, or keep a function as a value. Call built-ins directly by name. You cannot spread arguments into a call.
- **Lists.** Use `map`, `filter`, `some`, `every`, `find`, `findIndex` or `flatMap` with an expression like `(line, index) => line.total`. The callback receives the item, its index and the whole list. Omit any trailing parameters you don’t need. `flat()` removes one level of nesting and `flatMap` flattens the mapped results by one level. `toSorted()` sorts a copy as text. For numbers use `toSorted((a, b) => a - b)`. `toReversed()` reverses a copy. Use `reduce` with an initial value, as in `args.lines.reduce((sum, line) => sum + line.amount, 0)`. An empty list gives the initial value. After the accumulator and item, the callback can also take the index and the whole list.
- **Text.** Use `replace` for the first match and `replaceAll` for every match, with a search string and replacement text. Use `String(args.invoiceNumber).padStart(6, "0")` for leading zeros or `padEnd` for trailing padding. Both text and lists support `slice`, `indexOf` and `lastIndexOf`.
- **Numbers.** Use `Math.round`, `Math.floor`, `Math.ceil`, `Math.abs` and `Math.trunc` on one number, or `Math.min` and `Math.max` on one or more numbers. For example, `Math.round(args.subtotalCents * 0.21)` gives tax in whole cents.
- **Values.** `Number(value)`, `String(value)` and `Boolean(value)` convert a value. Workflow data objects have no prototype, so `String(obj)`, `Number(obj)` and sorting objects as text with `toSorted()` can throw. Use `JSON.stringify(obj)` for text or supply a comparator such as `toSorted((a, b) => a.amount - b.amount)`. `JSON.stringify(value)` and `JSON.parse(text)` each take one argument. `Array.isArray(value)` tests for a list. `Object.keys`, `Object.values` and `Object.entries` list an object's own enumerable names, values or name-value pairs. Passing `null` or `undefined` to these three calls fails the expression.
- **Dates.** For `wait.until`, use epoch milliseconds. Use `run.startedAt` instead of `Date.now()` so replay gives the same answer. `Date.UTC(year, month, day?, hour?, minute?, second?, ms?)` uses zero-based months. `Date.parse(text)` accepts ISO 8601 dates such as `2026-01-02` at UTC midnight, or times with an explicit zone such as `2026-01-02T14:30Z` or `2026-01-02T14:30:00.123+01:00`. Fractional seconds take one to nine digits, truncated to milliseconds. Invalid dates and times without a zone give `NaN`. For example, `Date.parse(args.dueDate) - 86_400_000` schedules a reminder one day before the due date.
- **Loop and step limits.** Visits count across all loops, nested ones included (see [Limits](#limits)). Checking a `while` condition counts as a visit even if the loop stops there, and skipping every step in the body also counts. Step retries add no visits, and replay counts each visit once. Exceeding the loop budget stops the run with `workflow.loop_limit` even inside a `try`. Past the step limit it stops with `workflow.too_many_steps`. Split larger workloads across multiple runs.

### Reading the Brain from a workflow

A `call` step reads the Brain using the default `brain` alias (`"brain": "brain"`, compiled to `ctx.brain.brain.<action>`) without declaring a binding, or through an explicit admin-approved `brain` binding under another alias. If a binding is declared under the name `brain`, that declared binding takes precedence.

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

Workflows support `recall` (with `question`, `budget.tokens` and optional `asOf`), `skills.select` (with `task`), `skills.read` (with `skill` at the selected version), `entities.find` and `entities.get`. Request and response shapes match an App action's `ctx.brain` calls (see [Server functions](/guides/server-functions)), with the step ID recorded for replay. Workflows cannot call the App-only `remember` or `forget` operations.

Brain reads in workflows enforce strict visibility and provenance rules.

- **Company-wide data only.** Regardless of who started the run or created its trigger or schedule, workflow Brain reads return only what everyone in the company may read (company-wide uploads, company vision after onboarding, confirmed teams). Never team-only memories, and never files synced from selected places on shared connections. New deployments may return an empty pack with no `items`, so workflows must handle empty results.
- **Guest restriction.** A workflow that reads the Brain closes every App it reaches to guests, matching the restriction on Apps that read the Brain directly.
- **Evidence pinning and `brain.revoked`.** Grasp pins every source version and memory a run receives across `recall`, `skills.select`, `skills.read`, `entities.get` and `entities.find`. For an entity card, pinning covers its memories, entity existence, entity and related names, contestation and confirmation counts, and the lookahead memory behind `next`. For an entity page, it covers each entity's name, existence, match evidence and lookahead entity. Grasp re-checks pinned evidence before data leaves the run and before showing results. If any pinned source is erased or stops being company-readable, if the Brain grant is revoked (the default `brain` alias has no grant to revoke), or if the runner leaves the company, results are withheld from everyone including admins as `brain.revoked` while run status and timestamps stay visible.
- **Personal Brain exclusion.** Runs that read the Brain or take in outside data record only how the run ended in the runner's personal Brain. Outside data includes any connection call, non-schedule triggers, external events (unless sent by an App holding no outside data), calls or starts from Apps that may hold outside data (such as Apps fed by an email trigger or ever shared with a guest), and any run reading workflow `state` written by such a run (transitively across later runs until builders or an admin reset the workflow's state).

### Asking a Soul for a draft

A `call` step can ask a Soul to write an email in its own way. Bind the Soul by its ID, which stays the same when it is renamed.

```json
{
  "bindings": {
    "teammates": {
      "ada": { "teammate": "tm_00000000-0000-4000-8000-000000000000" }
    }
  }
}
```

The step takes the action `draft`.

```json
{
  "id": "reply",
  "type": "call",
  "teammate": "ada",
  "action": "draft",
  "args": {
    "to": { "$expr": "args.from" },
    "subject": "Your order",
    "task": { "$expr": "'Answer this mail: ' + args.text" }
  }
}
```

`to` is one email address, `subject` one line of up to 255 characters and `task` what to write or answer, up to 16,000 characters. A longer value fails the step. The step answers `{ id, url }`, the draft's ID and the address of its page.

- **Nothing is sent.** The run goes on as soon as the Soul has the work, before the draft is written. The draft waits on the Soul's desk until its owner or their backup approves it. The run never reads its text.
- **The run's person asks.** The Soul gets the work from the person the run acts for, and the draft says that a workflow asked on their behalf. It is under the rule for giving it work on its page. Any colleague may, so there is nothing to grant. A run for someone who isn't a colleague fails with `workflow.teammate_no_person`.
- **Who checks it must be allowed to read it.** The Soul's owner and their backup read what the step hands over. Each must be able to read the workflow's sources, such as a personal mailbox that starts it, or the step fails with `workflow.teammate_may_not_read`. Whoever takes the Soul over later sees the draft only if they can read them too. What someone types to start the workflow goes to the desk as it is.
- **The Soul must be at work.** A workflow that names a paused or deleted Soul can't be tested or published. If the Soul is paused later the step fails with `teammate.paused`, and if it is deleted with `workflow.teammate_unavailable`. An address outside the company needs a Soul whose owner lets it write outside.
- **One draft per step.** A retry, a resume or a replay answers the draft made the first time. Each draft counts as one of the run's AI requests. In a loop, each iteration gets its own.
- **Test runs ask nobody.** They answer the step with your sample and leave the desk alone.

A workflow that answers incoming mail asks for a draft for every mail that starts it. Each trigger starts at most 60 runs an hour, and the Soul's owner can pause it at any time.

### Looking something up for a Soul's reply

A Soul can answer "Where is my order?" with what your app says at that moment. The company's skill for such a request names a workflow in its frontmatter, by its ID and version.

```text
name: order-status
description: How we answer where an order is.
lookup:
  workflow: 13b89293-8d68-4d35-9b0a-20f9877264f3
  version: 3
```

When a request fits the skill, the workflow runs once as the Soul writes, with `{ "address": "…" }`, the address the reply goes to. Nothing of the customer's mail reaches it. It returns `{ "records": [{ "address": "…", … }] }`, each record with the address it belongs to. The Soul gets only the records of the address the reply goes to.

- **Only reading.** Its steps may only call actions that read, and may not wait (nor retry in a `catch`), read or keep state, keep files, or ask a model, the Brain, an App, a Soul or a person. Grasp checks this when the skill is shared.
- **Exactly that address.** Take each record's `address` from the record itself. Many apps repeat your question in their answer: that is not the record's address, and Grasp can't tell the two apart. What starts the workflow (`args`) may stand only in what it asks an app, not in its result or a condition: written on whatever an app found, it would put one customer's records in another's reply. When the skill is shared, Grasp also runs the workflow for two addresses nobody has, one of them at your own domain. It has to answer with no records, so compare the whole address and never search for what looks like it.
- **By the app's own ID.** When one step finds the customer and the next finds their orders, pass on the ID the app gave that customer. Never search by what a customer can set there, such as a name, a phone number or a reference: whoever takes another customer's name would be told of that customer's orders. Grasp can't check this, so whoever approves the skill has to look at it.
- **What a customer may hear.** The Soul may tell the customer every other field of a record. Leave out margins, internal notes and what a customer typed, such as an order note, and a field that differs each time you ask, such as when it was read. Give amounts and days as a person would write them: `189.50`, not `18950` cents.
- **Who runs it.** It runs for the Soul's owner, who needs a role in the workflow. The Soul's owner and their backup both have to be allowed to read the workflow's data.
- **Without an answer.** After ten seconds, or when it can't run, the reply is written without it and says so to whoever checks it. A newer version of the workflow isn't used until the skill names it and is approved again.
- **Before it leaves.** When the reply is copied or approved to send, Grasp looks again, and once more as an approved reply goes out. It holds back a reply whose records changed since, so it can be redrafted.

### Run files and draft test fixtures

A `call` step accesses a run's isolated files through a `files` binding (`ctx.files.<alias>.<action>`).

- `read` reads a text, CSV, Markdown or JSON file of up to 512 KB whole, or the text of a PDF of up to 10 MB.
- `write` creates a text file from `name`, `type` and `text`.
- `list` returns the run's finished file references, oldest first.
- `delete` removes a finished file.

Files belong strictly to the run that created them. A file ID finds nothing in any other run. Connection actions that return a file (such as an email attachment) save directly into a `files` binding with `into`, and actions that send files attach run files with `from`.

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

When `into` is set, the step returns a file reference (`invoice.file`) instead of raw content. Later steps pass `{ "$expr": "invoice.file.file" }` to a `files` `read` step or attach it via `from`.

Reading a PDF returns its text as Markdown, with a `## Page 1` heading for each page. Grasp extracts it inside your deployment, without a model. Tables arrive as lines of text, so use a `generate` step to pick out fields such as an invoice's total.

These reads fail the step, and a `try` step can catch them by code.

- `upload.no_text`: the PDF has no text, as a scan without text recognition (OCR) has none. Grasp never returns an empty read for it. In a PDF that mixes both, a scanned page has only its heading.
- `upload.unreadable` or `upload.too_complex`: the PDF is damaged, protected with a password or too complex to read.
- `file.not_readable`: the file is another type (such as an image, Word or Excel file), is too large, or holds more text than a step's 1 MB result.
- `file.read_busy`: too many PDFs are being read at once. Grasp retries this automatically.

When running a draft test, supply answers for every file action under `fixtures[alias].result` (for example `{ "runFiles": { "result": { "list": [], "delete": null } } }`). Grasp validates all file fixtures before starting, once for the whole run when testing recent items. Calling an unfixtured action fails the test run. Pass `"write": null` or `"delete": null` to allow those actions.

Steps that share a binding share its answer. To answer one step differently, add its ID to the key: `ai/classify` answers the `generate` step `classify`, and `runFiles/invoice` the files step `invoice`. A step's own answer is used before the shared one, for every loop item and every retry of that step. Grasp refuses to start a test whose key names a step the draft doesn't have.

A `decide` step's answer is `{ "answered": true, "approved": true, "by": "reviewer", "value": null }`, with `approved` false for a decline. To test nobody answering in time, give `{ "answered": false }`: the step's result is `{ timedOut: true }` at once, without waiting for its timeout.

A draft test waits for real, and fails at a wait of over 15 minutes. Start it with `simulateWaits: true` to pass every `wait`, event wait and retry delay at once instead. The run's own clock moves on by each, so later deadlines still come in order, while the times its trace shows stay real. An event wait then needs an answer under its `events` alias, or under `<alias>/<step ID>` for one step:

- **An event arrives.** Give `{ "timedOut": false, "event": { "type": "m365.mail.received", "data": { … } } }`. The step must wait for that `type`, and the binding's contract must accept `data`. Leave out the field `match` names and Grasp fills in the value the run waits for. A different value fails the test, as a real run wouldn't take that event.
- **Nothing arrives.** Give `{ "timedOut": true }`.

A test that reaches an event wait without an answer fails. Grasp refuses to start a test that answers an event wait without `simulateWaits: true`.

- **File reference shape.** Every file reference has `file` (UUID), `name`, `type` (media type), `size` in bytes and `sha256` (64 lowercase hex digits). Word files require `.docx` and Excel files require `.xlsx`, while text files need no specific extension.
- **Text validation.** Read fixtures of text files, and writes, must be valid UTF-8 with no NUL character and no binary signature such as `%PDF-`.
- **Per-action fixture rules.** For `read`, supply `{ file, text }`. For a PDF, `text` is the extracted text and must not be empty, and `size` and `sha256` describe the PDF, so Grasp doesn't compare them with `text`. For any other type, `size` and `sha256` match the UTF-8 bytes of `text` (a leading BOM counts toward size and hash and is stripped from returned text, and omitting `file`'s UUID is allowed because the result always uses the requested ID, though an included UUID is validated). For `write`, Grasp generates a deterministic test UUID per call (stable across retries) using the call's name and type and computing `size` and `sha256` from the written text. For `list`, provide full references including UUIDs. Test runs persist no files, so `write` and `delete` do not alter `list` or `read` fixtures.

### Durability, retries and errors

Every `ctx` call is a durable step identified by `{ step: "<id>" }`. Once a step's result is recorded, replays return the stored value instead of calling again.

Until a result is recorded, a step can execute more than once. Grasp retries automatically after transient failures (such as timeouts or busy services) and after platform restarts while the step was running. Restarts do not count against failure attempts, though a step restarted 10 times fails.

For [SDK connectors](/guides/connectors), Grasp passes the same idempotency key on every attempt, which the connector handler reads from `ctx.call.key` to deduplicate writes or look up prior effects with `find`. Other servers receive no key, so Grasp never retries a write whose outcome is unknown.

Step failures carry a `code` (such as `connect.rate_limited`), a `message` and optional `details`. A `try` step's `catch` branches on `code` for recoverable failures. A failed `waitForEvent` (for example, after permission is revoked or the runner becomes inactive), `workflow.loop_limit` and `workflow.failed_after_effect` end the run even inside a `try`. An event timeout returns `{ timedOut: true }`. A `raise` step fails the run with a workflow-owned `KnownError` code in the workflow's own namespace (such as `billing.too_large`), never a platform namespace.

### Calling an App's functions

A workflow can call an App's queries and mutations, never its actions. Declare the App by its ID under `bindings.apps`, mapping each function's stable definition ID to its current path hint.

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

Grasp generates `ctx.apps.notes.notes.create({ title: args.title }, { step: "made" })` from the path hint and refreshes the hint whenever the draft is saved. At runtime, calls resolve by the function's stable ID, so renaming the function in the App never breaks the workflow or its active runs.

- **Permissions and runtime behavior.** An admin must grant the workflow `call` on the exact function. The call executes as the run's person under the App's roles and row rules.
- **Missing or denied functions.** Publishing refuses any function the App no longer offers. If a function is removed or its grant is revoked while runs exist, calling it fails that step with `workflow.app_function_unavailable` or `workflow.call_denied`.
- **Team-scoped Brain restriction.** An App whose Brain read permission names specific teams cannot answer workflows. Both granting the workflow permission and calling the App fail with `permission.team_brain_workflow`.
- **Draft test fixtures.** Test runs answer App calls from fixtures keyed by `<alias>/<function ID>` (or `<alias>/<function ID>/<step ID>` for one step) and never reach the live App.

## Limits

| Limit                                                | Maximum    |
| ---------------------------------------------------- | ---------- |
| Input or result of one step, as JSON                 | 1 MiB      |
| Time for one attempt at a step                       | 60 seconds |
| CPU time of one attempt                              | 30 seconds |
| Failed attempts at one step                          | 5          |
| Steps in one run                                     | 1,000      |
| Items in one `forEach` list or turns in one `repeat` | 1,000      |
| Iterations across all loops                          | 10,000     |
| Model calls in one run                               | 100        |
| Runs below the first run, at any depth               | 100        |
| Levels of runs below each other, the first included  | 8          |
| Working time of one run                              | 30 minutes |
| Age of the first run and all runs below it           | 365 days   |

When a run sends an email through a Microsoft 365 or Google connection and that email triggers another run, the new run counts as below it if Grasp can match the email to the run that sent it. Any other triggered run starts with limits of its own, such as one started by a new file, by mail from a connector made from a URL, or by an email Grasp can't match. Don't rely on these limits to stop a loop. The first run and all runs below it share the limits on runs, levels and age, and age counts from the first run's start. Runs of one workflow triggered below the same first run also share one allowance of working time and one of model calls. Sleeps, event waits and decisions count toward age, not working time. A step that calls an App's function is also held to [that function's limits](/guides/server-functions#limits). Keep large content in run files and pass their references between steps.
