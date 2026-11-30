import type { ChatPlatform } from "@grasp-os/shared/chat";
import { connectErrors, wasTaken } from "@grasp-os/shared/connect";
import type {
  ConnectionPerson,
  ConnectResult,
  PendingAction,
  PendingActionsApi,
} from "@grasp-os/shared/connect";
import type { AttachmentBytes } from "@grasp-os/shared/connector-attachments";
import { isExpectedError } from "@grasp-os/shared/errors";
import { functionErrors } from "@grasp-os/shared/functions";
import { errorFields, log } from "@grasp-os/shared/log";
import { authoritySchema } from "@grasp-os/shared/permissions";
import type {
  Authority,
  CodeSubject,
  WorkContext,
} from "@grasp-os/shared/permissions";
import type { Identity } from "@grasp-os/shared/rpc";
import { workflowResourceErrors } from "@grasp-os/shared/workflow-resources";
import { runOfStepKey } from "@grasp-os/shared/workflows";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import type { HeldOutcome } from "./chat-held-calls.ts";
import { personOf } from "./connections.ts";
import { workflowResourceRuns } from "./db/core/schema.ts";
import { reauthorizedCapability, refusedForBinding } from "./decided-calls.ts";
import { callObject, workspace } from "./durable-objects.ts";
import { mustConfirmForOthers } from "./private-reads.ts";
import { isProviderUnreachable } from "./resource-adapter.ts";
import { CoreRpcTarget } from "./rpc-target.ts";
import { withPerson } from "./session-check.ts";
import type { SessionCheck } from "./session-check.ts";
import { requireWorkContext } from "./work-contexts.ts";
import { loadWorkflowBuild } from "./workflow-builds.ts";
import { runEngine } from "./workflows/engine.ts";
import {
  callingRunOf,
  requireCallAuthority,
} from "./workflows/resource-authority.ts";
import type { CallingRun } from "./workflows/resource-authority.ts";
import {
  callRunOf,
  callRunsEvidence,
  requireResourceRunEvidenceReadable,
} from "./workflows/resource-reads.ts";
import { attachedAgain } from "./workflows/run-files.ts";
import { sealedStepOf } from "./workflows/sealed-steps.ts";
import { wakingHeld } from "./workflows/wakes.ts";

// Side effects that connect holds for their person (threat model R7):
// from chat, from a person using an App, and from a turn nobody was there
// for; as core shows them to that person and lets them decide. Connect keeps
// the held actions; core names the person from their session, read
// fresh on every call, as it does for connecting accounts. Confirming is
// the one way a held action runs: core checks the App's or agent's
// permission and its context again, as for any call, and signs a
// capability that confirms exactly that action for that person. A held
// action of a chat that read what only its person may read runs on
// confirmation too; the list warns of it.
// Nothing an App or agent holds reaches this: it is only on `/rpc`, behind
// the person's session (CN8).

/** Runs that have ended: none of their steps runs again. */
const endedStatuses: ReadonlySet<string> = new Set([
  "completed",
  "failed",
  "cancelled",
]);

/**
 * Whether the workflow run a held action came from has ended (or isn't
 * the workflow's): its step's key names the run. A paused run hasn't: it
 * may be resumed.
 */
const runEnded = async (env: Env, held: PendingAction): Promise<boolean> => {
  const runId = runOfStepKey(held.idempotencyKey);
  if (runId === undefined || held.subject.type !== "workflow") {
    return true;
  }
  const run = await drizzle(env.DB)
    .select({
      workflowId: workflowResourceRuns.workflowResourceId,
      status: workflowResourceRuns.status,
    })
    .from(workflowResourceRuns)
    .where(eq(workflowResourceRuns.id, runId))
    .get();
  return (
    run === undefined ||
    run.workflowId !== held.subject.workflowId ||
    endedStatuses.has(run.status)
  );
};

/**
 * The alias of the binding task step `step` (a step's name, as the run
 * host names it: `<id>:task`, from its second run in a loop's items
 * `<id>:task@<n>`) of run
 * `run` calls, as its sealed build has it: only a connector call's.
 */
const heldAliasOf = async (
  env: Env,
  run: CallingRun,
  step: string
): Promise<string | undefined> => {
  const pinned = await drizzle(env.DB)
    .select({ manifestHash: workflowResourceRuns.manifestHash })
    .from(workflowResourceRuns)
    .where(eq(workflowResourceRuns.id, run.runId))
    .get();
  if (pinned === undefined) {
    return undefined;
  }
  const build = await loadWorkflowBuild(
    env,
    run.workflowId,
    run.version,
    pinned.manifestHash
  );
  const placed = sealedStepOf(
    step,
    new Map(build.tasks.map((task) => [task.id, task]))
  );
  if (placed?.kind !== "task" || placed.part !== "") {
    return undefined;
  }
  const task = build.tasks.find(({ id }) => id === placed.task);
  return task?.kind === "call" && task.call.name === "grasp.connector"
    ? task.call.binding
    : undefined;
};

/**
 * Refuses (`workflow.call_denied`) the release of a held write that
 * attaches files (GRA-887) unless the files use they came from, as the
 * call recorded it (`filesFrom`), is one of the run's and allowed now, as
 * the call itself would need.
 */
const requireHeldFilesAllowed = async (
  env: Env,
  run: CallingRun,
  held: {
    readonly context: WorkContext;
    readonly attachments?: readonly unknown[] | undefined;
  }
): Promise<void> => {
  const { context } = held;
  const filesFrom =
    context.type === "workflowRun" ? context.filesFrom : undefined;
  if (filesFrom === undefined && (held.attachments?.length ?? 0) === 0) {
    return;
  }
  const files =
    filesFrom === undefined ? undefined : run.bindings.get(filesFrom);
  if (files?.kind !== "files") {
    throw workflowResourceErrors.create("workflow.call_denied");
  }
  await requireCallAuthority(env, run, files);
};

/**
 * Refuses (`workflow.call_denied`) a decision on a connector call a run
 * of an independent workflow held for its person (pending-actions.ts)
 * unless that run is still going, acts for `person`, its call's key names
 * it and the task that made it, and the binding that task's call goes
 * through, as the run's sealed build names it, is the call's permission's
 * and allowed now (`requireCallAuthority`): confirming sends the call, so
 * it is decided as the call itself would be, through its own alias only,
 * never another that shares the permission; a write that attaches
 * files, only while the files use they come from (`filesFrom`) is too;
 * and only while the run may still read what it read
 * (`requireResourceRunEvidenceReadable`, `brain.revoked`): connect sends
 * the input it holds, which can carry what the run read (GRA-1999).
 */
// RELEASE WINDOW (contract #2926: removes the run-held path, this check
// with it). Nothing may change it until then.
const requireHeldRunCallAllowed = async (
  env: Env,
  held: {
    readonly subject: CodeSubject;
    readonly context: WorkContext;
    readonly idempotencyKey: string;
    readonly permissionId: string | null;
    readonly attachments?: readonly unknown[] | undefined;
  },
  person: string
): Promise<void> => {
  const { subject, context, idempotencyKey } = held;
  const run =
    subject.type === "workflow" &&
    context.type === "workflowRun" &&
    context.workflowId === subject.workflowId &&
    runOfStepKey(idempotencyKey) === context.runId
      ? await callingRunOf(env, subject.workflowId, context.runId)
      : undefined;
  const alias =
    run?.principal === person
      ? await heldAliasOf(
          env,
          run,
          idempotencyKey.slice(idempotencyKey.indexOf(":") + 1)
        )
      : undefined;
  const binding = alias === undefined ? undefined : run?.bindings.get(alias);
  if (
    run === undefined ||
    binding?.kind !== "connector" ||
    !("permissionId" in binding.target) ||
    binding.target.permissionId !== held.permissionId
  ) {
    throw workflowResourceErrors.create("workflow.call_denied");
  }
  // Confirming sends the call now: not while its run is paused, as its
  // row says or, ahead of the row, as the engine does.
  const live =
    run.paused === true ? undefined : await runEngine(env).status(run.runId);
  if (
    run.paused === true ||
    live?.status === "paused" ||
    live?.status === "waitingForPause"
  ) {
    throw workflowResourceErrors.create("workflow.run_paused");
  }
  await requireCallAuthority(env, run, binding);
  await requireHeldFilesAllowed(env, run, held);
  await requireResourceRunEvidenceReadable(env, run);
};

/** Whether connect still holds the held action `id` for `person`. */
const stillHeld = async (
  env: Env,
  person: ConnectionPerson,
  id: string
): Promise<boolean> =>
  (await env.CONNECT.pendingAction({ person, id })) !== null;

/**
 * What a held action's run waits on it by (`wakingHeld`): a workflow
 * run's, of an App or of an independent workflow. An App's call made
 * while an independent run's step called its export owes no wake: that
 * step is tried once and failed as held, and confirming such a call is
 * refused as its run's end (`runEnded`), so nothing waits on it.
 */
const heldWaitOf = (held: PendingAction) => ({
  subject: held.mode === "workflow" ? held.subject : undefined,
  idempotencyKey: held.idempotencyKey,
});

/**
 * Tells the chat a held action came from that connect decided it
 * (`Workspace.heldDecided`), so the step that waits on it reads how it
 * ended and goes on (held-steps.ts): only that chat's own person's
 * decision. Right after the decision, which connect keeps: the two can't
 * be one write. A failure is logged, and the decision stands. Only for a
 * decision made outside the chat: a Teams card, the Inbox, or a page of
 * the release before, which confirms through `pendingActions.confirm`.
 */
const tellChat = async (
  env: Env,
  held: PendingAction,
  userId: string,
  outcome: HeldOutcome
): Promise<void> => {
  if (held.context.type !== "chat") {
    return;
  }
  const { workspaceId, chatId } = held.context;
  try {
    // Again should the object reset under the call (`callObject`): told
    // twice, the step reads the same decision once (`Workspace.heldDecided`).
    await callObject(async () => {
      // As the release before told it, whose Workspace may take it for 15
      // minutes after a deploy: the outcome only it reads.
      await workspace(env, workspaceId).heldDecided(
        chatId,
        userId,
        { id: held.id, action: held.action },
        outcome
      );
    });
  } catch (error) {
    log.warn("chat.held_outcome_failed", {
      workspaceId,
      chatId,
      ...errorFields(error),
    });
  }
};

/**
 * Runs the held action connect found (`held`) for `identity`, its person,
 * with the input they were shown (`request.inputHash`): refused like any
 * call once the App's or agent's permission is gone, its context is
 * gone, or the person has left, and the action keeps waiting
 * (unless its binding is stale). What `confirmPendingAction` and a step
 * whose held calls its person decided in the chat (held-steps.ts) run.
 */
export const confirmHeld = async (
  env: Env,
  identity: Identity,
  held: PendingAction,
  request: {
    person: ConnectionPerson;
    id: unknown;
    inputHash: unknown;
    via?: ChatPlatform;
  }
): Promise<ConnectResult> => {
  const { person } = request;
  let capability: string;
  // The bytes of the files a held write attaches (GRA-887): connect keeps
  // only their digests, so they are read again from the run, each by the
  // name, type, size and digest the person was shown.
  let attachments: AttachmentBytes | undefined;
  try {
    // A binding connect can no longer read is refused, never skipped.
    if (held.binding === "unreadable") {
      throw functionErrors.create("permission.unavailable");
    }
    // A run of an independent workflow's call: only while the run's own
    // authority for it holds, as its next call would need.
    if (held.subject.type === "workflow") {
      await requireHeldRunCallAllowed(env, held, identity.userId);
    }
    capability = await reauthorizedCapability(
      env,
      identity,
      {
        ...held,
        binding: held.binding ?? undefined,
      },
      { kind: "confirm", pendingActionId: held.id }
    );
    if (held.attachments !== undefined) {
      attachments =
        held.context.type === "workflowRun"
          ? await attachedAgain(env, held.context.runId, held.attachments)
          : undefined;
    }
  } catch (error) {
    // Refused here (the permission is gone, the person has left, the
    // context is invalid): recorded as connect records its own refusals,
    // and the action keeps waiting, unless its binding is stale (below).
    await env.CONNECT.refuseConfirmation({
      person,
      id: held.id,
      reason: isExpectedError(error) ? error.code : "internal.unexpected",
    }).catch((auditError: unknown) => {
      log.error("audit.record_failed", errorFields(auditError));
    });
    // Its binding no longer serves it (revoked, replaced, drifted, a
    // version that changed the declaration): dropped, recorded, its key
    // left free, so the same call made again is decided afresh. One whose
    // provider couldn't be reached to say isn't known to be stale: it
    // keeps waiting, for the person to confirm once it can be checked.
    const staleBinding =
      held.binding === "unreadable" || refusedForBinding(error);
    if (staleBinding && !isProviderUnreachable(error)) {
      await env.CONNECT.dropStaleBinding({ person, id: held.id }).catch(
        (dropError: unknown) => {
          log.error("pending.stale_drop_failed", errorFields(dropError));
        }
      );
    }
    throw error;
  }
  return await env.CONNECT.confirmAction({
    ...request,
    capability,
    ...(attachments === undefined ? {} : { attachments }),
  });
};

/** `confirmHeld`, its chat told how it ended (`tellChat`). */
const confirmTelling = async (
  env: Env,
  identity: Identity,
  held: PendingAction,
  request: Parameters<typeof confirmHeld>[3]
): Promise<ConnectResult> => {
  let result: ConnectResult;
  try {
    result = await confirmHeld(env, identity, held, request);
  } catch (error) {
    // Only when this confirmation took it (`markTaken`): a refused one
    // tells nothing, whatever another decision did meanwhile.
    // Its day ended (a chat platform's): connect declined it as expired.
    if (connectErrors.codeOf(error) === "connect.pending_expired") {
      await tellChat(env, held, identity.userId, "expired");
    }
    if (wasTaken(error)) {
      // Sent, with no answer: it may have been carried out, which a
      // failure would deny.
      await tellChat(
        env,
        held,
        identity.userId,
        connectErrors.codeOf(error) === "connect.outcome_unknown"
          ? "unknown"
          : "failed"
      );
    }
    throw error;
  }
  await tellChat(env, held, identity.userId, "confirmed");
  return result;
};

/**
 * Runs the held action `id` for the signed-in person it waits for, with
 * the input they were shown (`inputHash`): its answer, as the call would
 * have had it. Refused like any call once the App's or agent's permission
 * is gone, its context is gone, or the person has left; and by
 * connect for anyone the action doesn't wait for, Grasp staff included,
 * which it records. The chat's step that waits on it is told (`tellChat`).
 */
export const confirmPendingAction = async (
  env: Env,
  identity: Identity,
  id: unknown,
  inputHash: unknown,
  via?: ChatPlatform
): Promise<ConnectResult> => {
  const person = await personOf(env, identity);
  const request = {
    person,
    id,
    inputHash,
    ...(via === undefined ? {} : { via }),
  };
  // Connect finds none for staff, and only the person's own.
  const parsedId = z.uuid().safeParse(id);
  const held = parsedId.success
    ? await env.CONNECT.pendingAction({ person, id: parsedId.data })
    : null;
  if (held === null) {
    // Connect refuses it, and records who tried: nothing confirms it,
    // whatever connect answers.
    await env.CONNECT.confirmAction({ ...request, capability: null });
    throw connectErrors.create("connect.pending_not_found");
  }
  // A run that has ended can't take the answer: its held action goes.
  // Accepted: a run cancelled between this check and connect taking the
  // action still gets it run, as the person confirmed exactly that action,
  // and the window is one request long.
  if (held.mode === "workflow" && (await runEnded(env, held))) {
    await env.CONNECT.dropForEndedRun({ person, id: held.id });
    throw connectErrors.create("connect.run_ended");
  }
  // Its run's step waits on it: woken once it no longer waits, whatever
  // happened (workflows/wakes.ts).
  return await wakingHeld(
    env,
    heldWaitOf(held),
    async () => await confirmTelling(env, identity, held, request),
    async () => await stillHeld(env, person, held.id)
  );
};

/**
 * Drops the held action `id` for the signed-in person it waits for: it
 * never runs. Connect refuses anyone the action doesn't wait for, and
 * records it, on the chat platform the person declined on (`via`) if any.
 * The chat's step that waits on it is told (`tellChat`).
 */
export const declinePendingAction = async (
  env: Env,
  identity: Identity,
  id: string,
  via?: ChatPlatform
): Promise<void> => {
  const person = await personOf(env, identity);
  const request = { person, id, ...(via === undefined ? {} : { via }) };
  // Read before it goes, to know which chat to tell: only the person's own.
  const held = z.uuid().safeParse(id).success
    ? await env.CONNECT.pendingAction({ person, id })
    : null;
  await (held === null
    ? env.CONNECT.declineAction(request)
    : wakingHeld(
        env,
        heldWaitOf(held),
        async () => {
          await env.CONNECT.declineAction(request);
        },
        async () => await stillHeld(env, person, held.id)
      ));
  if (held !== null) {
    await tellChat(env, held, identity.userId, "declined");
  }
};

/**
 * What to warn of a held action from `context` (`PendingAction.warning`):
 * `privateRead` for a chat that read what only its person may read
 * (private-reads.ts `mustConfirmForOthers`), `unknown` for a context that
 * couldn't be checked (work-contexts.ts), nothing otherwise.
 */
const warningFor = async (
  env: Env,
  authority: Authority,
  context: WorkContext
): Promise<PendingAction["warning"]> => {
  try {
    await requireWorkContext(env, authority, context);
    return context.type === "chat" && (await mustConfirmForOthers(env, context))
      ? "privateRead"
      : undefined;
  } catch {
    return "unknown";
  }
};

/**
 * `waiting`, each with the warning its context calls for (`warningFor`),
 * so the person is warned before confirming what would now go out from
 * there. Each context (and the App or agent in it) is looked up once,
 * however many actions it holds.
 */
const withWarnings = async (
  env: Env,
  userId: string,
  waiting: PendingAction[]
): Promise<PendingAction[]> => {
  const lookups = new Map<string, Promise<PendingAction["warning"]>>();
  const warningNow = async (
    held: PendingAction
  ): Promise<PendingAction["warning"]> => {
    const key = JSON.stringify([held.subject, held.context, held.appVersion]);
    let lookup = lookups.get(key);
    if (lookup === undefined) {
      // An App's action names the version whose code asked for it; one
      // that doesn't can't be confirmed, nor checked.
      lookup =
        held.subject.type === "app" && held.appVersion === null
          ? Promise.resolve("unknown" as const)
          : warningFor(
              env,
              authoritySchema.parse({
                subject: held.subject,
                onBehalfOf: userId,
                mode: held.mode,
                ...(held.appVersion === null
                  ? {}
                  : { appVersion: held.appVersion }),
              }),
              held.context
            );
      lookups.set(key, lookup);
    }
    return await lookup;
  };
  return await Promise.all(
    waiting.map(async (held) => {
      const warning = await warningNow(held);
      return warning === undefined ? held : { ...held, warning };
    })
  );
};

/**
 * `waiting`, each a run made shown only while its run may still read what
 * it read (`callRunsEvidence`, checked together): otherwise `withheld`,
 * with nothing of its input (its description, input, hash, files or the
 * web addresses it would visit), as
 * a decision's ask is withheld (GRA-1999). Its confirmation is refused
 * then too (`requireHeldRunCallAllowed`); declining sends nothing.
 */
const withInputsChecked = async (
  env: Env,
  waiting: PendingAction[]
): Promise<PendingAction[]> => {
  const states = await callRunsEvidence(
    env,
    waiting.flatMap((held) => callRunOf(held) ?? [])
  );
  return waiting.map((held) => {
    const run = callRunOf(held);
    const state =
      run === undefined ? "holds" : (states.get(run.runId) ?? "refused");
    if (state === "holds") {
      return held;
    }
    const {
      description: _description,
      attachments: _attachments,
      visits: _visits,
      ...shown
    } = held;
    return {
      ...shown,
      input: "",
      inputHash: "",
      withheld: state === "refused" ? "revoked" : state,
    };
  });
};

/** A signed-in person's held actions, over `/rpc`. */
export class PendingActionsRpc
  extends CoreRpcTarget
  implements PendingActionsApi
{
  readonly #env: Env;
  readonly #check: SessionCheck;

  constructor(env: Env, check: SessionCheck) {
    super();
    this.#env = env;
    this.#check = check;
  }

  async list(): Promise<PendingAction[]> {
    return await withPerson(this.#check, async (person) => {
      if (person.staff) {
        return [];
      }
      // Only what was held in Grasp: a chat app's conversation is no chat
      // here, and its writes are decided on their card there (GRA-1919).
      const waiting = await this.#env.CONNECT.listPendingActions(
        await personOf(this.#env, person),
        "grasp"
      );
      return await withInputsChecked(
        this.#env,
        await withWarnings(this.#env, person.userId, waiting)
      );
    });
  }

  async confirm(id: string, inputHash: string): Promise<ConnectResult> {
    return await withPerson(
      this.#check,
      async (person) =>
        await confirmPendingAction(this.#env, person, id, inputHash)
    );
  }

  async decline(id: string): Promise<void> {
    await withPerson(this.#check, async (person) => {
      await declinePendingAction(this.#env, person, id);
    });
  }
}
