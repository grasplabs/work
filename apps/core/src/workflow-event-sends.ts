import { declaredWorkflows } from "@grasp-os/runtime/host";
import { delegateActorOf } from "@grasp-os/shared/audit";
import { isExpectedError, issuesOf } from "@grasp-os/shared/errors";
import { functionArgsMaxBytes } from "@grasp-os/shared/function-limits";
import { functionErrors } from "@grasp-os/shared/functions";
import { appIdSchema, workflowResourceIdSchema } from "@grasp-os/shared/ids";
import type { AppId } from "@grasp-os/shared/ids";
import type { Json } from "@grasp-os/shared/json";
import { errorFields, log } from "@grasp-os/shared/log";
import type { Authority } from "@grasp-os/shared/permissions";
import {
  workflowResourceErrors,
  workflowStartIntentSchema,
} from "@grasp-os/shared/workflow-resources";
import { sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { z } from "zod";

import type { Release } from "./app-releases.ts";
import { bindingNamesSql } from "./app-workflow-bindings.ts";
import { holds } from "./db/d1.ts";
import { readableSources } from "./history-access.ts";
import { attemptsExhausted, defaultMaxAttempts } from "./outbox-delivery.ts";
import type { OutboxEntry } from "./outbox-delivery.ts";
import {
  agentAllowedSql,
  audited,
  auditIntentOnce,
  intentAgentOf,
  requireLive,
  requireWorkflowIntentAccess,
} from "./workflow-start-intents.ts";
import type { CallingAgent } from "./workflow-start-intents.ts";
import { appSendHoldsSql, chatPinsOf } from "./workflow-starts.ts";
import { acceptedBy } from "./workflows/accepted-values.ts";
import {
  acceptedEvent,
  admitRunEvent,
  unlessAccepted,
} from "./workflows/run-events.ts";
import type {
  AdmittedEvent,
  RunEventDelivery,
} from "./workflows/run-events.ts";
import type { EventEvidence } from "./workflows/run-evidence.ts";

// The events a mutation sends workflow runs (spec 10.7.4): `ctx.sendEvent(event,
// { runId, data })`, staged as an intent of its commit in its store's
// outbox (function-host.ts) and delivered from there, after the commit, into
// the run's inbox (workflows/run-events.ts), the inbox a page's send
// reaches too (page-workflows.ts). Threat model, and how each is closed:
//
// - A sent event outliving a mutation that didn't commit: it is an
//   outbox entry written in its commit's transaction with its records and
//   receipt, or not at all (a rerun for stale reads stages its own from
//   nothing), so a mutation refused or rolled back sends nothing, nor
//   does an attempt that answers another attempt's commit (store-host.ts).
// - A sent event delivered twice, or lost: the outbox hands an entry
//   over until it is settled, under the same ID, which names the receipt,
//   the commit and the intent's place among its intents; that ID is the
//   event's delivery key, so a dispatch that died after the inbox took the
//   event, or two at once, deliver one event, its ID the same. One the run
//   took before it ended or before the grant went is delivered, not
//   refused (`unlessAccepted`). Once access is lost, record the refusal
//   under the lease before checking the inbox. A failed check or audit
//   can then be retried without sending, even if access returns.
// - An event the App doesn't send, or to a run that isn't one of the
//   App's. The App must declare the workflow in its sealed permissions,
//   and the event the function's generated reference names, by its alias,
//   among that workflow's declared events (`permission.not_allowed`
//   otherwise: an alias the release doesn't declare, another workflow's,
//   or a key every object inherits, which an own-key lookup never finds);
//   its data must be what that event's declared data takes
//   (`contract.invalid_args`), its type the declared one; the run
//   must be one the App started through its binding of the workflow, of
//   the version the binding names now, not yet ended. The App needs its
//   own `send` grant on the workflow, for the person the call acts for,
//   with their role in the App and the release not revoked
//   (`appSendHoldsSql`). Each is read as the sent event is staged
//   (anything that doesn't hold rejects `ctx.sendEvent` with
//   `permission.unavailable`, never saying which, which the mutation
//   handler may catch), and again as it is delivered, with
//   the run's own binding authority (`admitRunEvent`): a commit's success
//   is its local commit, never the run taking the event.
// - A staged event may quote a chat read whose audience has narrowed.
//   Check the same confirmed request and destination as a start. Its
//   evidence stays in D1 under the event ID. Only a wait taking that
//   event binds the run to those reads (host.ts).
// - A run of another person's. The App is the sender, for the person the
//   call acts for: a run it started for anyone through the binding is one
//   it may send events to, as its code decides (the App's own grant, which an admin
//   approved), as its mutations write records anyone in it reads. The
//   event names the person and the mutation in its source.
// - Forged provenance: App code names the event's reference, the run and
//   the data, nothing else. The host mints the envelope: its source from
//   the App, its release and the person (`sourceOf`), its ID from the run,
//   binding, source and delivery key, its time as the run accepts it.
// - One sender filling the run's inbox: the App and the person are one
//   sender, as their page's sends are (`senderOf`), held to that
//   sender's share of the inbox.
// - A sent event dropped unrecorded: one refused for good (the run
//   ended, the grant revoked, the run's inbox refusing it as invalid) is
//   settled undeliverable with its sanitized code, in the store's outbox,
//   and audited (`workflow.send_event.refused`), the mutation standing;
//   one refused for now (an inbox at its limit, a run the engine doesn't
//   know yet) is handed over again until its attempts run out, then never
//   sent again, only settled: audited as given up
//   (`workflow.send_event.abandoned`) once its run's inbox is known not to
//   have taken it, as sent otherwise; one unreadable is audited too.

/** A sent event as its commit stages it, and its dispatch reads it. */
const sendEventIntentSchema = z.strictObject({
  app: appIdSchema,
  appVersion: z.int().min(1),
  principal: z.string().min(1).max(256),
  /** The App's alias for the workflow. */
  workflow: z.string().min(1).max(64),
  workflowId: workflowResourceIdSchema,
  version: z.int().min(1),
  /** The event binding's alias in the workflow. */
  event: z.string().min(1).max(64),
  type: z.string().min(1).max(256),
  runId: z.string().min(1).max(128),
  data: z.json(),
  agent: workflowStartIntentSchema.shape.agent,
});
type SendEventIntent = z.infer<typeof sendEventIntentSchema>;

/** How core stages a mutation's sent events, for one invocation. */
export interface WorkflowEventSends {
  /**
   * The intent a commit stages to send an event to run `runId` of the workflow the
   * App binds under `workflow` with the event its release declares under
   * the alias `event` (as the function's reference names it) and `data`,
   * checked as the header says; refused otherwise.
   */
  readonly intent: (
    workflow: string,
    event: string,
    runId: unknown,
    data: unknown
  ) => Promise<Json>;
}

/** Who a sent event comes from, as its event's source. */
const sourceOf = (intent: SendEventIntent): string =>
  `urn:grasp:app:${intent.app}:version:${intent.appVersion}:person:${encodeURIComponent(intent.principal)}:mutation`;

/**
 * Who a sent event counts against in a run's inbox: the App and the
 * person, as their page's sends do.
 */
const senderOf = (intent: Pick<SendEventIntent, "app" | "principal">): string =>
  `app:${intent.app}:person:${intent.principal}`;

/**
 * That run `runId` is one App `app` started through its binding of
 * `alias`, of the workflow it binds now, and hasn't ended; and that
 * the App may send it events for `principal` now, as SQL.
 */
const maySendSql = (
  env: Pick<Env, "SIGN_IN">,
  app: AppId,
  appVersion: number,
  principal: string,
  alias: string,
  workflowId: string,
  runId: string
): SQL => {
  const workflow = workflowResourceIdSchema.safeParse(workflowId);
  if (!workflow.success) {
    return sql`0`;
  }
  // A paused run too: the event waits in its inbox for the resume.
  return sql`(EXISTS (SELECT 1 FROM workflow_resource_runs AS run
      JOIN workflow_start_receipts AS receipt ON receipt.id = run.id
      WHERE run.id = ${runId}
        AND run.workflow_resource_id = ${workflowId}
        AND run.status IN ('starting', 'running', 'paused')
        AND receipt.invoker_type = 'app' AND receipt.invoker_id = ${app})
    AND ${appSendHoldsSql(env, app, appVersion, principal, workflow.data)}
    AND ${bindingNamesSql(app, alias, workflowId)})`;
};

/** Run `runId`'s own version, if it exists. */
const runOf = async (
  env: Env,
  runId: string
): Promise<{ version: number } | null> =>
  await env.DB.prepare(
    "SELECT version FROM workflow_resource_runs WHERE id = ?"
  )
    .bind(runId)
    .first<{ version: number }>();

/** A sent event the App may not make now: never saying why. */
const unavailable = () => functionErrors.create("permission.unavailable");

/**
 * How core stages the sent events of an invocation acting as
 * `authority` (the App, its version, the person) under `release`, made by
 * `agent`'s call when an agent made it.
 */
export const appWorkflowEventSends = (
  env: Env,
  authority: Authority,
  release: Release,
  agent: CallingAgent | null
): WorkflowEventSends => ({
  intent: async (workflow, event, runId, data) => {
    const { subject, appVersion, onBehalfOf } = authority;
    if (subject.type !== "app" || appVersion === undefined) {
      throw new Error("Only an App's call stages a sent event.");
    }
    const declared = declaredWorkflows(release.app, release.workflows).find(
      (each) => each.alias === workflow
    );
    const resolved =
      declared !== undefined && Object.hasOwn(declared.events, event)
        ? declared.events[event]
        : undefined;
    if (declared === undefined || resolved === undefined) {
      throw functionErrors.create("permission.not_allowed");
    }
    const accepted = acceptedBy(JSON.stringify(resolved.data), data);
    if (!accepted.ok) {
      if ("refused" in accepted && accepted.refused === "too_large") {
        throw functionErrors.create("contract.input_too_large", {
          maxBytes: functionArgsMaxBytes,
        });
      }
      throw functionErrors.create(
        "contract.invalid_args",
        "issues" in accepted ? { issues: issuesOf(accepted) } : undefined
      );
    }
    const bound = declared.workflowId;
    if (
      typeof runId !== "string" ||
      runId.length === 0 ||
      runId.length > 128 ||
      bound === undefined
    ) {
      throw unavailable();
    }
    const app = subject.appId;
    const run = await runOf(env, runId);
    if (
      run === null ||
      !(await holds(
        env,
        maySendSql(env, app, appVersion, onBehalfOf, workflow, bound, runId)
      ))
    ) {
      throw unavailable();
    }
    const intent: SendEventIntent = {
      app,
      appVersion,
      principal: onBehalfOf,
      workflow,
      workflowId: workflowResourceIdSchema.parse(bound),
      // The run's own: a binding follows the live version, a run keeps its.
      version: run.version,
      event,
      type: resolved.type,
      runId,
      data: accepted.value,
      agent: intentAgentOf(agent),
    };
    return intent;
  },
});

/** Recheck the App, then the reads behind this specific request. */
const checkedEventPins = async (
  env: Env,
  authority: Authority,
  intent: SendEventIntent,
  delivery: RunEventDelivery
): Promise<EventEvidence | undefined> => {
  const { agent, app, appVersion, principal, workflow, workflowId, runId } =
    intent;
  await requireWorkflowIntentAccess(env, app, principal, agent);
  if (
    !(await holds(
      env,
      sql`(${appSendHoldsSql(env, app, appVersion, principal, workflowId)} AND ${bindingNamesSql(app, workflow, workflowId)})`
    ))
  ) {
    throw workflowResourceErrors.create("workflow.event_denied");
  }
  // An accepted event already has its evidence. Send the same envelope
  // again to repair an interrupted wake, even if later reads would fail.
  // A crash before acknowledging can leave the attempt count at zero.
  if (agent === null || (await acceptedEvent(env, delivery))) {
    return undefined;
  }
  const pins = await chatPinsOf(env, {
    type: "app",
    authority,
    agent,
  });
  if (pins !== undefined) {
    const { readable } = await readableSources(env, pins.scope, pins.sources);
    if (!pins.sources.every((source) => readable.has(source))) {
      throw workflowResourceErrors.create("workflow.event_denied");
    }
  }
  return {
    pins,
    allowed: sql`${maySendSql(env, app, appVersion, principal, workflow, workflowId, runId)}
      AND ${agentAllowedSql(app, principal, agent)}`,
  };
};

const eventRefusal = (error: unknown): unknown =>
  workflowResourceErrors.codeOf(error) === "workflow.start_denied" ||
  workflowResourceErrors.codeOf(error) === "brain.budget_exceeded"
    ? workflowResourceErrors.create("workflow.event_denied")
    : error;

/** Refusals no later attempt would turn into a delivery. */
const settledRefusal = z.enum([
  "workflow.run_ended",
  "workflow.run_unavailable",
  "workflow.event_denied",
  "workflow.event_invalid",
  "workflow.event_conflict",
]);

/**
 * Whether `attempts` failed hand-overs of `entry` are all it gets, while
 * nothing settled it yet (`pending`).
 */
const outOfAttempts = (
  entry: OutboxEntry,
  attempts: number,
  pending: string | undefined
): boolean =>
  pending === undefined &&
  attempts >= (entry.maxAttempts ?? defaultMaxAttempts);

/**
 * Delivers the sent event a committed mutation staged (see the header):
 * delivered once its run's inbox took the event, or had; settled
 * undeliverable, with the refusal's code and that refusal audited, for one
 * refused for good; handed over again later for anything else. Once its
 * last attempt fails it is sent no more, only settled, as delivered if its
 * run took it after all and as given up otherwise: a hand-over that can't
 * tell, or can't record it, leaves that to the next.
 */
export const dispatchSendEventIntent = async (
  env: Env,
  entry: OutboxEntry
): Promise<"delivered" | { undeliverable: string }> => {
  const read =
    entry.intent.kind === "workflow.send_event"
      ? sendEventIntentSchema.safeParse(entry.intent.data)
      : undefined;
  if (read?.success !== true) {
    log.error("workflow.send_event_unreadable", { entry: entry.id });
    await auditIntentOnce(env, entry, {
      actor: { type: "system" },
      action: "workflow.send_event.unreadable",
      target: { type: "outbox_entry", id: entry.id },
      detail: { entry: entry.id },
    });
    return { undeliverable: "outbox.unreadable" };
  }
  const intent = read.data;
  const authority: Authority = {
    subject: { type: "app", appId: intent.app },
    onBehalfOf: intent.principal,
    mode: "interactive",
    appVersion: intent.appVersion,
  };
  const actor = delegateActorOf(authority);
  const target = { type: "workflow_run", id: intent.runId };
  const detail = {
    entry: entry.id,
    app: intent.app,
    appVersion: intent.appVersion,
    principal: intent.principal,
    workflow: intent.workflowId,
    version: intent.version,
    binding: intent.event,
    type: intent.type,
    ...(intent.agent === null ? {} : { agent: intent.agent.agentId }),
  };
  const delivery: RunEventDelivery = {
    workflowId: intent.workflowId,
    runId: intent.runId,
    binding: intent.event,
    type: intent.type,
    data: intent.data,
    // The receipt, the commit and the intent's place among its intents.
    key: entry.id,
    source: sourceOf(intent),
    sender: senderOf(intent),
  };
  // One that ran out of time may have reached the inbox.
  entry.reconcileOnTimeout?.();
  let pending = entry.pendingRefusal;
  const remember = (code: string) => {
    requireLive(entry.signal);
    if (pending === undefined) {
      entry.rememberRefusal?.(code);
      pending = code;
    }
  };
  const sent = async (admitted: AdmittedEvent): Promise<"delivered"> => {
    await audited(env, actor, "workflow.event.sent", target, {
      ...detail,
      event: admitted.id,
      via: "mutation",
      redelivered: !admitted.accepted,
    });
    return "delivered";
  };
  /** Settles an event whose attempts ran out, without sending it. */
  const givenUp = async () => {
    const accepted = await acceptedEvent(env, delivery);
    requireLive(entry.signal);
    if (accepted !== undefined) {
      return await sent(accepted);
    }
    await auditIntentOnce(env, entry, {
      actor,
      action: "workflow.send_event.abandoned",
      target,
      detail,
    });
    return { undeliverable: attemptsExhausted };
  };
  try {
    requireLive(entry.signal);
    if (outOfAttempts(entry, entry.attempts, pending)) {
      // Its last attempt ran out of time.
      remember(attemptsExhausted);
    }
    if (pending === attemptsExhausted) {
      return await givenUp();
    }
    let admitted;
    let evidence;
    try {
      if (pending !== undefined) {
        throw workflowResourceErrors.create(settledRefusal.parse(pending));
      }
      evidence = await checkedEventPins(env, authority, intent, delivery);
    } catch (error) {
      // Losing the App, a source or the agent's permission refuses the event.
      const refusal = eventRefusal(error);
      if (workflowResourceErrors.codeOf(refusal) === "workflow.event_denied") {
        remember("workflow.event_denied");
      }
      admitted = await unlessAccepted(env, delivery, refusal);
    }
    requireLive(entry.signal);
    admitted ??= await admitRunEvent(env, delivery, intent.app, evidence);
    requireLive(entry.signal);
    return await sent(admitted);
  } catch (error) {
    const code = isExpectedError(error) ? error.code : undefined;
    if (code !== undefined && settledRefusal.safeParse(code).success) {
      remember(code);
      await auditIntentOnce(env, entry, {
        actor,
        action: "workflow.send_event.refused",
        target,
        detail: { ...detail, reason: code },
      });
      return { undeliverable: code };
    }
    const last = outOfAttempts(entry, entry.attempts + 1, pending);
    if (code === undefined || last) {
      log.error("workflow.send_event_failed", {
        entry: entry.id,
        ...errorFields(error),
      });
    }
    if (last) {
      remember(attemptsExhausted);
      return await givenUp();
    }
    throw error;
  }
};
