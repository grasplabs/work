import { createAuditEvent, delegateActorOf } from "@grasp-os/shared/audit";
import type { AuditActor, AuditEntry } from "@grasp-os/shared/audit";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { isExpectedError } from "@grasp-os/shared/errors";
import { appIdSchema } from "@grasp-os/shared/ids";
import type { AppId } from "@grasp-os/shared/ids";
import type { Json } from "@grasp-os/shared/json";
import { errorFields, log } from "@grasp-os/shared/log";
import type { Authority } from "@grasp-os/shared/permissions";
import {
  workflowResourceErrors,
  workflowStartIntentSchema,
} from "@grasp-os/shared/workflow-resources";
import type {
  WorkflowStart,
  WorkflowStartIntent,
} from "@grasp-os/shared/workflow-resources";
import { and, not, notExists, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { mayDispatchForMember } from "../apps/access.ts";
import type { WorkflowStarts } from "../apps/functions/invocation.ts";
import { appStartFiles } from "../apps/functions/start-files.ts";
import { loadRelease } from "../apps/versions/releases.ts";
import { startAppBinding } from "../apps/workflow-bindings.ts";
import {
  auditedBatch,
  outboxed,
  outboxedEventWhere,
  storedEvent,
  uuidFromHash,
} from "../audit/outbox.ts";
import { chatAuthority, chatContext } from "../chat/assistant/scope.ts";
import { permissions } from "../db/core/schema.ts";
import {
  allowingPermissionSql,
  grantedPermissions,
} from "../permissions/permissions.ts";
import {
  attemptsExhausted,
  defaultMaxAttempts,
  UnconfirmedDeliveryError,
} from "../platform/outbox-delivery.ts";
import type { OutboxEntry } from "../platform/outbox-delivery.ts";
import {
  coreStartKey,
  decidedAgain,
  isStaleRefusal,
  receiptQuery,
  refusedForNow,
} from "./starts.ts";
import type { StartingAgent } from "./starts.ts";

// Starting workflows from an App's server functions (spec 7.4, 9.5): an
// action's `ctx.workflows.<alias>.start`, made as it runs, and a
// mutation's, the same call, staged in its store's outbox with its commit
// and made from there by this dispatch. Both are App starts of the
// workflow the App binds under an alias (apps/workflow-bindings.ts), at
// its version live as each is admitted, decided and admitted as every
// start is (starts.ts). Threat
// model, and how each is closed:
//
// - An implicit App-owner or admin start: the run acts for the person the
//   function's call acted for, the invocation's principal, and the App is
//   only the invoker. Nothing here names the App's owner, the workflow's,
//   or anyone else; the intent carries the principal core resolved as the
//   mutation ran, and App code can't set it.
// - A start on authority that changed: the App's own `start` grant, from
//   the App version whose code made or staged the start, that version's
//   release not revoked, the person's role in the App, the binding, and
//   everything the workflow's version needs are all read again as each
//   start is admitted, by the one admitting statement. A start an agent's
//   call staged needs the agent's permission on the App again too, in its
//   chat, read by that same statement (`agentAllowedSql`). A
//   mutation's start, dispatched later, is decided then: authority lost
//   since the commit starts nothing, and the refusal is audited.
//   Recheck access to the App's sources even for starts without files.
//   If Connect cannot answer, leave the intent queued for another try.
// - What the agent's chat read carried into a run: the start reads the
//   agent's chat too (starts.ts, `chatPinsOf`).
// - A benign change racing a dispatch (a parameter edit, a member added):
//   the admitting statement refuses a start whose decision went stale as
//   `workflow.start_denied`, so the dispatch decides again before it
//   takes that for an answer; only a refusal a fresh decision makes
//   settles the entry. Decisions that all went stale answer nothing: the
//   entry is handed over again later (`isStaleRefusal`).
// - An undeclared workflow: the function host starts only an alias the
//   App declares (apps/functions/host.ts); an alias the App
//   doesn't bind is `workflow.app_binding_unavailable`.
// - A rolled-back or failed mutation, or a second attempt of one, that
//   still starts: its starts are outbox entries written in its commit's
//   transaction, so a commit the store refuses (a deadline, a revision
//   guard, stale reads) writes none, nor does an attempt whose commit
//   finds another attempt's outcome and answers it (data-stores/host.ts).
// - A dispatch that dies after the start, before its entry is settled:
//   the entry is handed over again, under the same ID, and its start's key
//   is that ID (which names the commit, so a mutation key the store lets
//   commit again long after never meets an earlier start): the same start
//   again, which answers the receipt already admitted and the run under
//   it, sending that run to the engine if it never got there. Two
//   dispatches at once land one receipt (the receipts' key is unique). A
//   dispatch refused after an earlier one admitted the start (a grant
//   revoked in between) finds the receipt and settles as delivered.
// - A hand-over that timed out: the dispatch stops at its signal before it
//   starts or audits anything else. D1 checks the same deadline when
//   inserting the receipt, so a delayed batch cannot admit a start after
//   a later hand-over gives up. Record refusal or exhaustion under
//   the lease before its audit. A retry only checks for a receipt and
//   finishes the same audit, even if access has since returned.
// - A start dropped unrecorded: an intent that doesn't read as one, a
//   refused one, and one whose last attempt failed are each audited.

/**
 * The agent whose call of the App a start comes from (chat/assistant/apps.ts).
 */
export type CallingAgent = StartingAgent;

/** The chat and confirmed request behind a committed start or event. */
export const intentAgentOf = (
  agent: CallingAgent | null
): WorkflowStartIntent["agent"] =>
  agent === null
    ? null
    : {
        agentId: agent.agentId,
        workspaceId: agent.workspaceId,
        chatId: agent.chatId,
        ...(agent.heldAppCallId === undefined
          ? {}
          : { heldAppCallId: agent.heldAppCallId }),
      };

/** The handle of an App start, as App code gets it. */
const handleOf = (start: WorkflowStart) => ({
  startId: start.id,
  runId: start.runId,
  version: start.version,
});

/** What a start's audit events say of the agent behind it, if any. */
const notedOf = (agent: CallingAgent | null): Record<string, string> =>
  agent === null ? {} : { agent: agent.agentId };

/**
 * That `agent` still holds `write` on App `app` for `principal`, in its
 * chat, as SQL the admitting statement reads (`requireAgentAllowed`'s
 * rule): an agent's permission revoked after that check, before the
 * receipt is written, admits nothing.
 */
export const agentAllowedSql = (
  app: AppId,
  principal: string,
  agent: CallingAgent
): SQL => {
  const { subject } = chatAuthority({
    agentId: agent.agentId,
    personId: principal,
  });
  if (subject.type !== "agent") {
    return sql`0`;
  }
  const allowing = allowingPermissionSql(
    subject,
    { type: "app", appId: app },
    "write",
    { context: chatContext(agent), onBehalfOf: principal }
  );
  return sql`EXISTS (SELECT 1 FROM ${permissions} WHERE ${allowing})`;
};

/** Throws once the hand-over's time is up: another has it now. */
export const requireLive = (signal: AbortSignal): void => {
  if (signal.aborted) {
    throw new Error("The hand-over's time ran out");
  }
};

/**
 * Starts the workflow App `authority` binds under `alias`, audited
 * naming `agent`. Stops,
 * starting nothing, once `requireGoing` (a call's cancel or deadline, a
 * dispatch's hand-over) throws, asked again just before it is admitted.
 * The binding is read again on each call: a caller deciding a stale
 * refusal again (`decidedAgain`) wraps the whole of it, telling it
 * whether it is the `lastDecision`.
 */
const startAsApp = async (
  env: Env,
  authority: Authority,
  alias: string,
  request: { args: Json; key: string } & (
    | { kind: "commit"; endsAt: number }
    | { kind: "action" }
  ),
  agent: CallingAgent | null,
  requireGoing?: () => void,
  lastDecision = true
): Promise<WorkflowStart> => {
  if (authority.subject.type !== "app") {
    throw workflowResourceErrors.create("workflow.start_denied");
  }
  requireGoing?.();
  const { appId } = authority.subject;
  const { appVersion } = authority;
  return await startAppBinding(
    env,
    authority,
    alias,
    { args: request.args, key: request.key },
    {
      agent,
      noted: notedOf(agent),
      requires: and(
        agent === null
          ? undefined
          : agentAllowedSql(appId, authority.onBehalfOf, agent),
        request.kind === "commit"
          ? sql`CAST(unixepoch('subsec') * 1000 AS INTEGER) < ${request.endsAt}`
          : undefined
      ),
      beforeAdmit: requireGoing,
      // The App's files the person may read as the start is decided: for a
      // commit's start, at its dispatch, never as it committed (GRA-976).
      files:
        appVersion === undefined
          ? undefined
          : appStartFiles(
              env,
              authority.onBehalfOf,
              appId,
              async () => await loadRelease(env, appId, appVersion),
              {
                kind: request.kind,
                agent: agent?.agentId ?? null,
              }
            ),
      lastDecision,
      refusalAudit: request.kind === "commit" ? "intent" : "start",
    }
  );
};

/**
 * How core starts the workflows App code binds, for an invocation acting
 * as `authority` (the App, its version, the person), made by `agent`'s
 * call when an agent made it: each through the App's binding of the
 * alias, with the key the function host derived.
 */
export const appWorkflowStarts = (
  env: Env,
  authority: Authority,
  agent: CallingAgent | null = null
): WorkflowStarts => ({
  start: async (alias, input, key, requireGoing) =>
    handleOf(
      await decidedAgain(
        async (lastDecision) =>
          await startAsApp(
            env,
            authority,
            alias,
            { kind: "action", args: input, key: coreStartKey("action", key) },
            agent,
            requireGoing,
            lastDecision
          )
      )
    ),
  intent: (alias, input): Json => {
    if (
      authority.subject.type !== "app" ||
      authority.appVersion === undefined
    ) {
      throw new Error("Only an App's call stages a workflow's start.");
    }
    const intent: Json = {
      app: authority.subject.appId,
      appVersion: authority.appVersion,
      principal: authority.onBehalfOf,
      alias,
      input,
      agent: intentAgentOf(agent),
    };
    // As its dispatch will read it, or not staged at all.
    workflowStartIntentSchema.parse(intent);
    return intent;
  },
});

/** Settled as never deliverable, for `code`. */
const undeliverable = (code: string) => ({ undeliverable: code });

/**
 * Refuses (`workflow.start_denied`) a start an agent's call staged, once
 * the agent no longer holds `write` on App `app` for the person, as it
 * needed to make the call: and an event sent to a run, likewise
 * (event-sends.ts).
 */
export const requireAgentAllowed = async (
  env: Env,
  app: AppId,
  principal: string,
  agent: WorkflowStartIntent["agent"]
): Promise<void> => {
  if (agent === null) {
    return;
  }
  const granted = await grantedPermissions(
    env,
    chatAuthority({ agentId: agent.agentId, personId: principal }),
    chatContext(agent)
  );
  const allowed = granted.some(
    ({ object, actions }) =>
      object.type === "app" && object.appId === app && actions.includes("write")
  );
  if (!allowed) {
    throw workflowResourceErrors.create("workflow.start_denied");
  }
};

/** Recheck the person and any agent before delivering a queued start or event. */
export const requireWorkflowIntentAccess = async (
  env: Env,
  app: AppId,
  principal: string,
  agent: WorkflowStartIntent["agent"]
): Promise<void> => {
  if (!(await mayDispatchForMember(env, principal, app))) {
    throw workflowResourceErrors.create("workflow.start_denied");
  }
  await requireAgentAllowed(env, app, principal, agent);
};

/**
 * Records what became of an intent a commit staged (a start, a sent
 * event, event-sends.ts), in the audit log.
 */
export const audited = async (
  env: Env,
  actor: AuditActor,
  action: string,
  target: { type: string; id: string },
  detail: Record<string, string | number | boolean | null>
): Promise<void> => {
  const db = drizzle(env.DB);
  await auditedBatch(env, db, [
    outboxed(db, { actor, action, target, detail }),
  ]);
};

/** The reason a start was refused for good, if any. */
const permanentRefusal = (error: unknown): string | undefined => {
  if (
    !isExpectedError(error) ||
    workflowResourceErrors.codeOf(error) === "workflow.run_limit" ||
    refusedForNow(error) ||
    isStaleRefusal(error)
  ) {
    return undefined;
  }
  return error.code;
};

// A timed-out write may land and drain just before the retry inserts.
// The log accepts the same ID again only with identical content. Use
// the intent's commit time, even if its final outcome was decided later.
const intentEvent = (
  entry: OutboxEntry,
  id: string,
  disposition: AuditEntry
) => ({
  ...createAuditEvent(disposition, "core"),
  id,
  at: new Date(entry.createdAt).toISOString(),
});

/** One stable audit event across retries of the same intent and outcome. */
export const auditIntentOnce = async (
  env: Env,
  entry: OutboxEntry,
  disposition: AuditEntry
): Promise<void> => {
  const id = uuidFromHash(
    await sha256Hex(JSON.stringify([disposition.action, entry.id]))
  );
  const db = drizzle(env.DB);
  const event = intentEvent(entry, id, disposition);
  requireLive(entry.signal);
  await auditedBatch(env, db, [
    outboxedEventWhere(db, event, not(storedEvent(id))),
  ]);
};

/** Whether the start committed. Only a confirmed absence can be abandoned. */
const reconcileStart = async (
  env: Env,
  app: AppId,
  principal: string,
  key: string,
  entry: OutboxEntry,
  disposition: AuditEntry,
  pendingRefusal: string
): Promise<boolean> => {
  try {
    requireLive(entry.signal);
    if (entry.pendingRefusal === undefined) {
      entry.rememberRefusal?.(pendingRefusal);
    }
    const receipt = receiptQuery(env, { type: "app", id: app }, principal, key);
    const db = drizzle(env.DB);
    if (await receipt.get()) {
      return true;
    }
    // Refusal and abandonment share one terminal event for this intent.
    const id = uuidFromHash(
      await sha256Hex(
        JSON.stringify(["workflow.start_intent", app, principal, key])
      )
    );
    const event = intentEvent(entry, id, disposition);
    requireLive(entry.signal);
    // A concurrent hand-over may have committed since the first read.
    const [admitted] = await auditedBatch(env, db, [
      receipt,
      outboxedEventWhere(
        db,
        event,
        sql`${not(storedEvent(id))} AND ${notExists(receipt)}`
      ),
    ]);
    return admitted.length > 0;
  } catch (error) {
    throw new UnconfirmedDeliveryError("Cannot confirm workflow start", {
      cause: error,
      pendingRefusal,
    });
  }
};

/**
 * Makes the start a committed mutation staged (see the header): delivered
 * once its start is admitted, or was already; settled undeliverable for a
 * start refused now, with its code, and that refusal audited; handed over
 * again later for anything else, the person's live runs at their limit
 * included, audited once its last attempt fails.
 */
export const dispatchStartIntent = async (
  env: Env,
  entry: OutboxEntry
): Promise<"delivered" | { undeliverable: string }> => {
  const read =
    entry.intent.kind === "workflow.start"
      ? workflowStartIntentSchema.safeParse(entry.intent.data)
      : undefined;
  const app = appIdSchema.safeParse(read?.data?.app);
  if (read?.success !== true || !app.success) {
    log.error("workflow.start_intent_unreadable", { entry: entry.id });
    await auditIntentOnce(env, entry, {
      actor: { type: "system" },
      action: "workflow.start_intent.unreadable",
      target: { type: "outbox_entry", id: entry.id },
      detail: { entry: entry.id },
    });
    return undeliverable("outbox.unreadable");
  }
  entry.reconcileOnTimeout?.();
  const { appVersion, principal, alias, input, agent } = read.data;
  const authority: Authority = {
    subject: { type: "app", appId: app.data },
    onBehalfOf: principal,
    mode: "interactive",
    appVersion,
  };
  const key = coreStartKey("after-commit", entry.id);
  const detail = {
    entry: entry.id,
    appVersion,
    principal,
    alias,
    ...notedOf(agent),
  };
  const target = { type: "app", id: app.data };
  const limit = entry.maxAttempts ?? defaultMaxAttempts;
  // A permanent refusal ends admission even before the retry budget
  // runs out. In either case only the receipt and audit need repair.
  const repair = entry.pendingRefusal !== undefined || entry.attempts >= limit;
  let refusal: unknown;
  if (!repair) {
    try {
      // Only a refusal of a decision gone stale is decided again; one a
      // fresh decision made is the answer.
      await decidedAgain(async (lastDecision) => {
        requireLive(entry.signal);
        await requireWorkflowIntentAccess(env, app.data, principal, agent);
        // Its hand-over may have run out as that was read.
        requireLive(entry.signal);
        await startAsApp(
          env,
          authority,
          alias,
          { kind: "commit", args: input, key, endsAt: entry.endsAt },
          agent,
          () => {
            requireLive(entry.signal);
          },
          lastDecision
        );
      });
      return "delivered";
    } catch (error) {
      requireLive(entry.signal);
      refusal = error;
    }
  }
  const final = entry.attempts + 1 >= limit;
  const reason = repair ? entry.pendingRefusal : permanentRefusal(refusal);
  if (reason !== undefined || final) {
    const code = reason ?? attemptsExhausted;
    const disposition = {
      actor: delegateActorOf(authority),
      target,
      ...(code === attemptsExhausted
        ? { action: "workflow.start_intent.abandoned", detail }
        : {
            action: "workflow.start_intent.refused",
            detail: { ...detail, reason: code },
          }),
    };
    const delivered = await reconcileStart(
      env,
      app.data,
      principal,
      key,
      entry,
      disposition,
      code
    );
    return delivered ? "delivered" : undeliverable(code);
  }
  if (!isExpectedError(refusal)) {
    log.error("workflow.start_intent_failed", {
      entry: entry.id,
      ...errorFields(refusal),
    });
  }
  throw refusal;
};
