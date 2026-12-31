import {
  capabilityErrors,
  verifyCapability,
} from "@grasp-os/shared/capability";
import type { CapabilityClaims } from "@grasp-os/shared/capability";
import {
  connectCallSchema,
  connectErrors,
  markTaken,
} from "@grasp-os/shared/connect";
import type { ConnectCall, ConnectResult } from "@grasp-os/shared/connect";
import { clientConnectorIdSchema } from "@grasp-os/shared/connectors";
import { isExpectedError } from "@grasp-os/shared/errors";
import type { ErrorPayload } from "@grasp-os/shared/errors";
import {
  confirmActionSchema,
  heldOutcomeRequestSchema,
} from "@grasp-os/shared/held-actions";
import type { HeldOutcome } from "@grasp-os/shared/held-actions";
import { errorFields, log, withoutQueryValues } from "@grasp-os/shared/log";

import { auditCall } from "../audit.ts";
import type { CallOutcome, CallRecord } from "../audit.ts";
import { manifestsFor } from "../connectors/connector-lookup.ts";
import { signingKeys } from "../credentials/signing-keys.ts";
import { requireUnpaused } from "../credentials/tokens.ts";
import {
  carryOut,
  connectionFor,
  endTakenUnknown,
  heldOutcome,
  requireHeldFiles,
} from "./call.ts";
import type { CallDone, CallProgress } from "./call.ts";
import { requireDecision } from "./decisions.ts";
import { keptOf } from "./idempotency.ts";
import {
  auditRefusedDecision,
  callOf,
  decidedCallOf,
  editedBy,
  heldFor,
  refuseEnded,
  takeToSend,
} from "./pending.ts";
import type { HeldAction } from "./pending.ts";
import { keptChange } from "./recorded-changes.ts";

// Tool calls and their audit records, refused ones too: called
// (`callAction`), confirmed by their person after they were held
// (`confirmAction`), or read for how they ended (`auditedHeldOutcome`).
// What a call does is call.ts's; here its capability is checked before it
// runs, and its outcome recorded: an answer is returned only once the
// audit log has it, and a refusal whose record fails is logged
// (`auditFailure`).

/** How a call that threw ended, for the audit log. */
const outcomeOf = (code: string | undefined): CallOutcome => {
  switch (code) {
    case "connect.outcome_unknown": {
      return "unknown";
    }
    case "connect.action_failed":
    case "connect.answer_too_large":
    case "connect.server_unavailable":
    case undefined: {
      return "failed";
    }
    default: {
      return "refused";
    }
  }
};

/**
 * Records a call that didn't go through. If even that fails, it is logged:
 * the caller learns why its call failed, not why its event did.
 */
const auditFailure = async (env: Env, record: CallRecord): Promise<void> => {
  try {
    await auditCall(env, record);
  } catch (error) {
    log.error("audit.record_failed", errorFields(error));
  }
};

/**
 * Which version of a client's connector a call ran, or would have, and
 * why it wasn't run, for its audit event (`CallRecord`). Only a client's:
 * a release's connectors change with the release, which the log has.
 */
const versionAudited = ({
  provider,
  connectorVersion,
  versionRefused,
}: CallProgress): Pick<CallRecord, "connectorVersion" | "versionRefused"> =>
  clientConnectorIdSchema.safeParse(provider).success
    ? { connectorVersion, versionRefused }
    : {};

/** How a call that returned ended, for the audit log. */
const callOutcome = ({
  failed,
  replayed,
  pending,
  reconciled,
}: CallDone): CallOutcome => {
  if (pending !== undefined) {
    return "held";
  }
  // Recovered by finding the effect: the original's answer, not a send.
  if (reconciled === true) {
    return "reconciled";
  }
  if (replayed) {
    return "replayed";
  }
  return failed ? "failed" : "ok";
};

type StatedCall = Omit<
  ConnectCall,
  "capability" | "input" | "attachments" | "typedAddresses"
>;

/**
 * The call as the audit log states it: never its input, its files or the
 * addresses of it its person typed.
 */
const statedOf = ({
  input: _input,
  attachments: _attachments,
  typedAddresses: _typedAddresses,
  ...stated
}: Omit<ConnectCall, "capability">): StatedCall => stated;

/** An expected error's details, such as a `retryAfterSeconds`, if any. */
const detailsOf = (error: unknown): ErrorPayload["details"] =>
  isExpectedError(error) ? error.details : undefined;

/** `connect.outcome_unknown`, with `details`. */
const unknownOutcome = (details?: ErrorPayload["details"]): Error =>
  connectErrors.create("connect.outcome_unknown", details);

const codeOf = (error: unknown): string | undefined =>
  connectErrors.codeOf(error) ?? capabilityErrors.codeOf(error);

/**
 * Carries out a call whose capability is verified, or the held action
 * `held` its person confirmed, and records it, refused ones too.
 */
const carryOutAudited = async (
  env: Env,
  call: Omit<ConnectCall, "capability">,
  claims: CapabilityClaims,
  held?: HeldAction,
  taken?: Date
): Promise<ConnectResult> => {
  const stated = statedOf(call);
  let done: CallDone;
  const progress: CallProgress = {};
  try {
    done = await carryOut(env, claims, call, progress, held, taken);
  } catch (error) {
    let reason = codeOf(error);
    // Once the key was claimed the call may have gone out: an error that
    // is none of connect's own answers (spending or freeing the key
    // failed, say) leaves its outcome unknown, never a plain failure.
    const lost = progress.claimed === true && reason === undefined;
    if (lost) {
      log.error("connect.call_after_claim_failed", errorFields(error));
      reason = "connect.outcome_unknown";
    }
    await auditFailure(env, {
      call: stated,
      claims,
      // A repeat refused as its earlier call ended is of a side effect.
      sideEffect: progress.replayed === true ? true : progress.sideEffect,
      outcome: outcomeOf(reason),
      reason: reason ?? "internal",
      replayed: progress.replayed,
      recovery: progress.recovery,
      pendingActionId: held?.id,
      mailbox: progress.mailbox,
      ...versionAudited(progress),
    });
    // The runtime logs what leaves connect uncaught: never the call's input.
    throw reason === "connect.outcome_unknown"
      ? unknownOutcome(lost ? undefined : detailsOf(error))
      : withoutQueryValues(error);
  }
  // Nothing is returned, or stored for a repeat, that the audit log
  // doesn't have: a side effect's answer is stored with its events. If
  // that fails, the call happened but went unrecorded: its key is spent,
  // and it is recorded, as far as possible, with an unknown outcome.
  // What it changed is kept with its answer and events, its hash in them;
  // preparing it comes after the call went out, so its failure is one of
  // recording too.
  const record: CallRecord = {
    call: stated,
    claims,
    sideEffect: done.sideEffect,
    outcome: callOutcome(done),
    reason: done.failed ? "connect.action_failed" : undefined,
    replayed: done.replayed,
    recovery: done.recovery,
    provenance: done.result.provenance,
    provider: progress.provider,
    ...versionAudited(progress),
    pendingActionId: done.pending?.id ?? held?.id,
    mailbox: progress.mailbox,
  };
  try {
    const kept = await keptChange(env, claims, call, done.change);
    await auditCall(env, { ...record, changeHash: kept.hash }, [
      ...(done.commit === undefined ? [] : [done.commit]),
      ...kept.writes,
    ]);
  } catch (error) {
    log.error("audit.record_failed", errorFields(error));
    await done.spend?.().catch((spendError: unknown) => {
      log.error("idempotency.spend_failed", errorFields(spendError));
    });
    await auditFailure(env, {
      ...record,
      outcome: "unknown",
      reason: "connect.outcome_unknown",
    });
    // Sent, unrecorded: as any lost answer, a native one waits for its
    // person to resolve it.
    throw unknownOutcome();
  }
  if (done.failed) {
    throw connectErrors.create("connect.action_failed", {
      output: done.result.output,
    });
  }
  if (done.pending === undefined) {
    return done.keep === undefined
      ? done.result
      : { ...done.result, keep: done.keep };
  }
  return { ...done.result, pending: done.pending };
};

/**
 * `ConnectApi.call`: a tool call core's capability allows, carried out and
 * recorded, a refused one too.
 */
export const callAction = async (
  env: Env,
  request: unknown
): Promise<ConnectResult> => {
  const parsed = connectCallSchema.safeParse(request);
  if (!parsed.success) {
    await auditFailure(env, {
      outcome: "refused",
      reason: "connect.invalid",
    });
    throw connectErrors.create("connect.invalid");
  }
  const { capability, ...call } = parsed.data;
  let claims: CapabilityClaims;
  try {
    claims = await verifyCapability(signingKeys(env), capability, call);
    // A decision's capability decides its call through `confirmAction`
    // or `resolveOutcome`, never anything here.
    requireDecision(claims);
  } catch (error) {
    const reason = codeOf(error);
    await auditFailure(env, {
      call: statedOf(call),
      outcome: outcomeOf(reason),
      reason: reason ?? "internal",
    });
    throw error;
  }
  if (claims.authority.mode !== "teammate") {
    return await carryOutAudited(env, call, claims);
  }
  if (
    call.attachments !== undefined ||
    call.stamp !== undefined ||
    call.typedAddresses !== undefined
  ) {
    await auditFailure(env, {
      call: statedOf(call),
      claims,
      outcome: "refused",
      reason: "connect.invalid",
    });
    throw connectErrors.create("connect.invalid");
  }
  const { busyProjection } = await import("./teammate-calendar.ts");
  const result = await carryOutAudited(env, call, claims);
  try {
    return busyProjection(call.action, result);
  } catch {
    // The provider's answer may hold what a calendar says: never in an error.
    throw connectErrors.create("connect.invalid");
  }
};

/**
 * Runs a held action its person confirmed: the stored call, exactly, on
 * the normal path, once. Only with the capability core signed for
 * confirming this action for this person, from their session, once it
 * checked the permission and the context again; and only while the input
 * is the one they were shown. The fields they changed on its card
 * (`edits`) take their place in it first (`editedBy`), so everything
 * below checks, sends and records the input as it runs.
 *
 * What can still refuse it is checked before it is taken, so a refusal
 * leaves it waiting and is recorded as refused, not confirmed: the
 * capability, the input, and the connection (active, the person's to
 * use, the same account). The call path checks them all again once it is
 * taken, and those checks are the ones that count.
 */
export const confirmAction = async (
  env: Env,
  request: unknown
): Promise<ConnectResult> => {
  const parsed = confirmActionSchema.safeParse(request);
  if (!parsed.success) {
    throw connectErrors.create("connect.invalid");
  }
  const { capability, person, id, inputHash, edits, via, attachments } =
    parsed.data;
  const waiting = await heldFor(env, person, id, "confirm", via);
  // Its day over: declined as expired, whatever the press carries.
  await refuseEnded(env, person, waiting, via);
  let held = waiting;
  let call = callOf(held);
  let claims: CapabilityClaims | undefined;
  try {
    claims = await verifyCapability(signingKeys(env), capability, call);
    requireDecision(claims, {
      decision: { kind: "confirm", pendingActionId: held.id },
      person,
      call: decidedCallOf(held),
    });
    if (inputHash !== held.inputHash) {
      throw connectErrors.create("connect.pending_changed");
    }
    const connection = await connectionFor(
      env,
      claims,
      call.connectionId,
      waiting
    );
    const manifests = manifestsFor(env);
    held = await editedBy(waiting, edits, manifests, connection);
    call = callOf(held);
    // The files it attaches (GRA-887): only the bytes of the digests the
    // person was shown, checked before the action is taken, so bytes
    // that differ leave it waiting. None are kept with it.
    await requireHeldFiles(manifests, connection, call, attachments);
    await requireUnpaused(env.DB, connection.id);
  } catch (error) {
    await auditRefusedDecision(
      env,
      person,
      "confirm",
      id,
      codeOf(error) ?? "internal",
      waiting,
      via
    );
    throw error;
  }
  // Taken and claimed as being sent in one write: never nowhere.
  const taken = await takeToSend(
    env,
    person,
    held,
    inputHash,
    keptOf(claims, call.input),
    via
  );
  try {
    return await carryOutAudited(
      env,
      attachments === undefined ? call : { ...call, attachments },
      claims,
      held,
      taken
    );
  } catch (error) {
    // Taken, and failed: said so, so core tells the action's chat. What
    // went unexpectedly wrong is logged here; should it have left the
    // call being sent, its outcome is unknown from now, and said so.
    if (!isExpectedError(error)) {
      log.error("connect.confirmed_action_failed", errorFields(error));
    }
    const unknown =
      taken !== undefined &&
      (await endTakenUnknown(env, claims, call, held, taken).catch(
        (spendError: unknown) => {
          log.error("idempotency.spend_failed", errorFields(spendError));
          return false;
        }
      ));
    throw markTaken(unknown ? unknownOutcome() : error);
  }
};

/**
 * How a held call ended, for a caller with core's capability for that
 * call, checked as `callAction` checks one. Recorded as a call is, refused
 * ones too: what it hands over as a repeat's answer (`replayed`), with
 * what that read; still waiting as `held`; declined, or not ended well,
 * as refused or failed with why.
 */
export const auditedHeldOutcome = async (
  env: Env,
  request: unknown
): Promise<HeldOutcome> => {
  const parsed = heldOutcomeRequestSchema.safeParse(request);
  if (!parsed.success) {
    await auditFailure(env, {
      outcome: "refused",
      reason: "connect.invalid",
    });
    throw connectErrors.create("connect.invalid");
  }
  const { capability, ...call } = parsed.data;
  let claims: CapabilityClaims | undefined;
  let read: Awaited<ReturnType<typeof heldOutcome>>;
  try {
    claims = await verifyCapability(signingKeys(env), capability, call);
    requireDecision(claims);
    read = await heldOutcome(env, claims);
  } catch (error) {
    const reason = codeOf(error);
    await auditFailure(env, {
      call,
      claims,
      outcome: outcomeOf(reason),
      reason: reason ?? "internal",
    });
    throw error;
  }
  const { outcome, pendingActionId } = read;
  const ended = { call, claims, sideEffect: true, pendingActionId };
  if (outcome.state === "done") {
    await auditCall(env, {
      ...ended,
      outcome: "replayed",
      replayed: true,
      provenance: outcome.result.provenance,
    });
  } else if (outcome.state === "waiting" || outcome.state === "sending") {
    await auditCall(env, { ...ended, outcome: "held" });
  } else {
    const reason =
      outcome.state === "declined" || outcome.state === "expired"
        ? "connect.declined"
        : outcome.reason;
    await auditCall(env, {
      ...ended,
      // A tool's own error is an answer, handed over as a repeat gets it.
      outcome:
        reason === "connect.action_failed" ? "replayed" : outcomeOf(reason),
      reason,
      // How it ended, read again: no send of its own.
      replayed: true,
    });
  }
  return outcome;
};
