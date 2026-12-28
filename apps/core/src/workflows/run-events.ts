import { sha256Hex } from "@grasp-os/shared/encoding";
import { resourceAliasPattern } from "@grasp-os/shared/function-limits";
import { runIdSchema, workflowResourceIdSchema } from "@grasp-os/shared/ids";
import type { AppId } from "@grasp-os/shared/ids";
import { canonicalJson } from "@grasp-os/shared/json";
import {
  workflowEventSubjectSchema,
  workflowEventTypeSchema,
  workflowResourceErrors,
} from "@grasp-os/shared/workflow-resources";
import { decode } from "@grasp-os/workerflow/codec";
import { z } from "zod";

import { heldBy, outsideHeld } from "../apps/provenance.ts";
import { runEngine } from "./engine.ts";
import { acceptedEventData, pinnedEventDataOf } from "./event-contracts.ts";
import {
  attributesOf,
  contentType,
  eventTypeKey,
  matchAttribute,
  storedEventSchema,
} from "./event-envelopes.ts";
import type { StoredEvent } from "./event-envelopes.ts";
import { quotaLimits } from "./quotas.ts";
import { callingRunOf, requireCallAuthority } from "./resource-authority.ts";
import { runOf } from "./resource-run-rows.ts";
import { markOutsideData, stageEventPins } from "./run-evidence.ts";
import type { EventEvidence } from "./run-evidence.ts";

// Events into a run's inbox (platform specification 13.5, 10.4.6, 14.3):
// what a JSON workflow's `listen` task takes. Every event is admitted for
// one run, through one of the event bindings its start froze, as the host
// makes it: the run's engine object keeps it, in order, until a wait that
// matches it takes it, once (`waitForMatch`, @grasp-os/workerflow). Who
// may send is the caller's to decide (an App's page or a committed
// mutation, GRA-420): nothing here is reachable by RPC, and this module
// decides only what the run itself takes.
//
// Threat model, and how each is closed:
//
// - A sender forging provenance. A sender gives a type, its data, an
//   optional subject and its delivery key; the host mints the rest of the
//   envelope (`StoredEvent`): its ID from the run, the binding, the
//   sender's source and key, its source from who the caller is (a URI the
//   caller derives from its own authority, never the sender's input), and
//   its time from when the run accepted it. Nothing a sender gives becomes
//   an ID, a source or a time.
// - An event through a binding the run doesn't have, or of a type it
//   doesn't admit. The binding must be an event binding the run's start
//   froze, and its pinned catalog contract (by its fingerprint) must admit
//   the type; the data must match that type's contract, by the SDK's
//   native validator, before anything is accepted (`workflow.event_invalid`).
// - An event through one binding taken by a listen on another. Each event
//   is kept under a type of the engine's that names its binding and its
//   type together (`eventTypeKey`), so a listen matches only events of
//   its own binding, whatever types two bindings share.
// - An event to a run that may no longer act. The authority behind the
//   binding is read again as the event is admitted, as a call's is
//   (resource-authority.ts, `requireCallAuthority`): the person the run
//   acts for still in the workflow, the workflow live, the binding's
//   approval still active, the start's grant still standing
//   (`workflow.event_denied`). An ended run takes none
//   (`workflow.run_ended`).
// - Another workflow's run. The caller names the workflow and the run:
//   a run of another workflow is no such run (`workflow.run_unavailable`).
// - A run's inbox filled without bound, or by one sender for all the
//   others. The engine refuses an event past its count or byte limit, or
//   past its sender's share of them (every delivery names its sender,
//   from the caller's authority), or too large, before it answers; a run
//   past its lineage's age takes none (`workflow.event_refused`). An event
//   is never accepted and then dropped.
// - The same event delivered twice. Its key is the engine's delivery key:
//   the same key, type, data and attributes again is the same event,
//   accepted once, and answered with the same ID; the same key with
//   another event is refused (`workflow.event_conflict`). One sent again
//   once the run took it and ended, or once the authority it was sent on
//   went, is still the event it was: answered with its ID
//   (`acceptedEvent`), never refused as if it were lost, and the same key
//   with another event is a conflict there too. The inbox keeps a key as
//   long as it keeps its event.
// - A wait answered twice. An event that answers a wait (`answers`, a
//   match wait's own key, event-waits.ts) is kept under that key, not its
//   own, so the inbox takes one event a wait: the same event again is
//   the same, any other (another key, its ID another) a conflict.

/** Text on one line: no control characters. */
// oxlint-disable-next-line no-control-regex -- control characters are what it refuses
const oneLine = /^[^\u0000-\u001F\u007F]*$/u;

const deliverySchema = z.strictObject({
  workflowId: workflowResourceIdSchema,
  runId: runIdSchema,
  binding: z.string().regex(resourceAliasPattern),
  type: workflowEventTypeSchema,
  data: z.json(),
  subject: workflowEventSubjectSchema.optional(),
  key: z.string().min(1).max(200).regex(oneLine),
  source: z
    .string()
    .min(1)
    .max(1024)
    .refine((text) => URL.canParse(text), "An absolute URI"),
  sender: z.string().min(1).max(256),
  match: z
    .string()
    .regex(/^[0-9a-f]{64}$/u)
    .optional(),
  answers: z.string().min(1).max(200).regex(oneLine).optional(),
});

/**
 * The reason `workflow.event_refused` gives when the run's start isn't
 * confirmed yet: the same delivery later may be accepted.
 */
export const notStartedYet = "not_started";

/** An event a caller admits to a run: everything but what the host mints. */
export interface RunEventDelivery {
  readonly workflowId: string;
  readonly runId: string;
  /** The run's event binding it comes through, by its alias. */
  readonly binding: string;
  /** Its CloudEvents type, one the binding's contract admits. */
  readonly type: string;
  readonly data: unknown;
  readonly subject?: string;
  /** The sender's delivery key: the same key again is the same event. */
  readonly key: string;
  /**
   * Who sends it, as a URI the caller derives from its own authority
   * (say, the App and person a page's send acts for): never the
   * sender's input.
   */
  readonly source: string;
  /**
   * Who sends it, for its share of the run's inbox: the same for every
   * delivery of one sender (say, the App and person a page's send acts
   * for, whatever release), derived as `source` is, never from the input.
   */
  readonly sender: string;
  /**
   * The match core took it to the run by, if any (event-waits.ts): kept
   * beside it as an engine attribute, so only the wait of that match
   * takes it.
   */
  readonly match?: string;
  /**
   * The wait it answers, by that wait's own key (event-waits.ts
   * `fenceOf`): the inbox keeps it under that key, so it takes one event
   * a wait. Its ID stays its own (`key`).
   */
  readonly answers?: string;
}

/** `stored`'s attributes (`attributesOf`), and its match if it has one. */
const attributesWith = (
  stored: StoredEvent,
  match: string | undefined
): Record<string, string> => ({
  ...attributesOf(stored),
  ...(match === undefined ? {} : { [matchAttribute]: match }),
});

/** An admitted event: its ID, and whether this delivery was the first. */
export interface AdmittedEvent {
  readonly id: string;
  readonly accepted: boolean;
}

/** The ID the host mints for an event of `delivery`'s run, binding, source and key. */
export const eventIdOf = async (
  delivery: Pick<RunEventDelivery, "runId" | "binding" | "source" | "key">
): Promise<string> => {
  const digest = await sha256Hex(
    canonicalJson([
      delivery.runId,
      delivery.binding,
      delivery.source,
      delivery.key,
    ])
  );
  return `evt_${digest.slice(0, 48)}`;
};

/** What of a delivery tells it apart from another under its key. */
type DeliveredAs = Pick<
  RunEventDelivery,
  | "runId"
  | "binding"
  | "source"
  | "key"
  | "type"
  | "data"
  | "subject"
  | "answers"
>;

/**
 * The event `delivery` names, if its run's inbox took it already, ended
 * or not: a delivery sent again after its answer was lost, whatever came
 * since (the run ended, the authority it was sent on went). The same key
 * with another type, subject or data is `workflow.event_conflict`, as the
 * inbox answers a live run. It admits nothing, but wakes a run whose wake
 * for it was lost, as sending it again would.
 */
export const acceptedEvent = async (
  env: Env,
  delivery: DeliveredAs
): Promise<AdmittedEvent | undefined> => {
  const id = await eventIdOf(delivery);
  const sent = await runEngine(env).eventOf(
    delivery.runId,
    delivery.answers ?? id
  );
  if (sent === null) {
    return undefined;
  }
  const stored = storedEventSchema.safeParse(decode(sent.payload));
  const data = z.json().safeParse(delivery.data);
  const same =
    stored.success &&
    data.success &&
    stored.data.id === id &&
    sent.type === (await eventTypeKey(delivery.binding, delivery.type)) &&
    stored.data.type === delivery.type &&
    stored.data.subject === delivery.subject &&
    canonicalJson(stored.data.data) === canonicalJson(data.data);
  if (!same) {
    throw workflowResourceErrors.create("workflow.event_conflict");
  }
  return { id, accepted: false };
};

/**
 * `refusal`, unless the run took `delivery` already (`acceptedEvent`):
 * then that event, its answer lost. For a caller refusing a delivery on
 * authority of its own, as the inbox does on the run's.
 */
export const unlessAccepted = async (
  env: Env,
  delivery: DeliveredAs,
  refusal: unknown
): Promise<AdmittedEvent> => {
  const accepted = await acceptedEvent(env, delivery);
  if (accepted === undefined) {
    throw refusal;
  }
  return accepted;
};

/**
 * The binding of `run` `event` names, and the descriptor of the data its
 * pinned contract takes for the event's type (`pinnedEventDataOf`);
 * `workflow.event_invalid` for none.
 */
const eventBindingOf = async (
  env: Env,
  run: NonNullable<Awaited<ReturnType<typeof callingRunOf>>>,
  event: { readonly binding: string; readonly type: string },
  sentByApp: boolean
) => {
  const binding = run.bindings.get(event.binding);
  const descriptor =
    binding?.kind === "event"
      ? await pinnedEventDataOf(env, binding, event.type, sentByApp)
      : undefined;
  if (binding === undefined || descriptor === undefined) {
    throw workflowResourceErrors.create("workflow.event_invalid");
  }
  return { binding, descriptor };
};

/** Mark outside data before the inbox can wake a waiting run. */
const markEventSource = async (
  env: Env,
  row: NonNullable<Awaited<ReturnType<typeof runOf>>>,
  sentBy: AppId | undefined
): Promise<void> => {
  // What anyone outside sent (a reply to the run's mail, a webhook
  // source's event), or what an App that may hold such data sent, marks
  // the run before the engine takes it: it then hands the Brain only how
  // it ended (run-evidence.ts). What an App holding none sent is the
  // company's own. A run marked already needs no walk of the App.
  if (
    row.outsideDataAt === null &&
    (sentBy === undefined || outsideHeld(await heldBy(env, sentBy)))
  ) {
    await markOutsideData(env, row.id);
  }
};

/**
 * Admits `delivery` to its run's inbox, as the header says: its ID, and
 * whether this delivery was the first of it. Refused before anything is
 * accepted: `workflow.run_unavailable` for no such run of the workflow,
 * `workflow.run_ended` for one that ended, `workflow.event_invalid` for
 * an event its binding doesn't take, `workflow.event_denied` when the
 * authority behind the binding no longer holds, `workflow.event_refused`
 * when the run can't take it now (`reason: "not_started"` when its start
 * isn't confirmed yet), `workflow.event_conflict` for a key
 * used for another event.
 */
export const admitRunEvent = async (
  env: Env,
  delivery: RunEventDelivery,
  /**
   * The App that sends it, if one does (a page's `send`, a mutation's
   * `ctx.sendEvent`): then only a type its binding's contract lets a page
   * send (`pinnedEventDataOf`), whatever the App's release declares.
   */
  sentBy?: AppId,
  evidence?: EventEvidence
): Promise<AdmittedEvent> => {
  const parsed = deliverySchema.safeParse(delivery);
  if (!parsed.success) {
    throw workflowResourceErrors.create("workflow.event_invalid");
  }
  const event = parsed.data;
  const row = await runOf(env, event.runId);
  if (row === undefined || row.workflowResourceId !== event.workflowId) {
    throw workflowResourceErrors.create("workflow.run_unavailable");
  }
  const run = await callingRunOf(env, event.workflowId, event.runId);
  if (run === undefined) {
    return await unlessAccepted(
      env,
      event,
      workflowResourceErrors.create("workflow.run_ended")
    );
  }
  const { binding, descriptor } = await eventBindingOf(
    env,
    run,
    event,
    sentBy !== undefined
  );
  try {
    await requireCallAuthority(env, run, binding);
  } catch (error) {
    if (workflowResourceErrors.codeOf(error) === "workflow.call_denied") {
      return await unlessAccepted(
        env,
        event,
        workflowResourceErrors.create("workflow.event_denied")
      );
    }
    throw error;
  }
  const data = acceptedEventData(descriptor, event.data);
  // A run past its age can take no more steps: an event it would never
  // take isn't accepted. By its own start: one a trigger started late in a
  // lineage may take an event its next step is then refused for, by the
  // lineage's age (`workflow.lineage_limit`).
  if (Date.now() - row.createdAt.getTime() >= quotaLimits(env).workflowAgeMs) {
    throw workflowResourceErrors.create("workflow.event_refused");
  }
  const id = await eventIdOf(event);
  if (evidence && !(await stageEventPins(env, row.id, id, evidence))) {
    return await unlessAccepted(
      env,
      event,
      workflowResourceErrors.create("workflow.event_denied")
    );
  }
  await markEventSource(env, row, sentBy);
  const stored: StoredEvent = {
    id,
    source: event.source,
    type: event.type,
    ...(event.subject === undefined ? {} : { subject: event.subject }),
    datacontenttype: contentType,
    data,
  };
  const outcome = await runEngine(env).admitEvent(event.runId, {
    type: await eventTypeKey(event.binding, event.type),
    payload: stored,
    // Its ID names the delivery: a sender's key is its own, never
    // another's; or the wait it answers does, one event a wait.
    key: event.answers ?? id,
    attributes: attributesWith(stored, event.match),
    sender: event.sender,
  });
  switch (outcome) {
    case "accepted":
    case "duplicate": {
      return { id, accepted: outcome === "accepted" };
    }
    case "conflict": {
      throw workflowResourceErrors.create("workflow.event_conflict");
    }
    case "ended": {
      throw workflowResourceErrors.create("workflow.run_ended");
    }
    case "too_large":
    case "full": {
      // Full: the inbox, or its sender's share of it.
      throw workflowResourceErrors.create("workflow.event_refused");
    }
    case "missing": {
      // The engine has no record of the run yet (its start isn't
      // confirmed): a delivery later may find it, which a caller that can
      // try again later tells by its reason (`notStartedYet`).
      throw workflowResourceErrors.create("workflow.event_refused", {
        reason: notStartedYet,
      });
    }
    default: {
      return outcome satisfies never;
    }
  }
};
