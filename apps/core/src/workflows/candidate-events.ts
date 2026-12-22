import {
  isPlainObject,
  pointerTokens,
  valueAtPointer,
} from "@grasp-os/shared/json";
import type { Json } from "@grasp-os/shared/json";
import {
  workflowCandidateEventAnswerSchema,
  workflowResourceErrors,
} from "@grasp-os/shared/workflow-resources";
import type { SealedTask } from "@grasp-os/workflow-schema/sealed";

import { runEngine } from "./engine.ts";
import { acceptedEventData, pinnedEventDataOf } from "./event-contracts.ts";
import {
  attributesOf,
  contentType,
  eventTypeKey,
  matchAttribute,
} from "./event-envelopes.ts";
import type { StoredEvent } from "./event-envelopes.ts";
import type { EventMatchValue } from "./event-matches.ts";
import type { CandidateBinding } from "./resource-authority.ts";
import { eventIdOf } from "./run-events.ts";

// The events of a draft's test run that simulates its waits
// (candidate-runs.ts): as the run reaches an event wait, its own inbox
// takes the event its start's fixture gives, held to what a real one is
// (run-events.ts): a type the wait takes, data the binding's contract
// takes, the value a wait's match asks. The wait then takes it from the
// inbox as any run's does, journaled by the engine, so a replay takes the
// same one. Nothing is read or kept outside the run's object.

const invalid = (issue: string) =>
  workflowResourceErrors.create("workflow.event_invalid", { issues: [issue] });

/**
 * `data` with `value` where the pointer's `tokens` lead, in the objects on
 * the way there, made where there are none; as it is where it has a value,
 * or where the way goes through anything else.
 */
const filled = (
  data: Json | undefined,
  [token, ...rest]: readonly string[],
  value: Json
): Json => {
  if (token === undefined) {
    return data ?? value;
  }
  const holder = data ?? {};
  if (!isPlainObject(holder)) {
    return holder;
  }
  const inner = Object.hasOwn(holder, token) ? holder[token] : undefined;
  return Object.fromEntries([
    ...Object.entries(holder),
    [token, filled(inner, rest, value)],
  ]);
};

/**
 * `data` as an event the wait's `match` takes: its field given the value
 * the run waits for where `data` leaves it out; refused where it has
 * another, as no real run would take that event.
 */
const matching = (data: Json, { field, key }: EventMatchValue): Json => {
  const given = filled(data, pointerTokens(field), key);
  if (valueAtPointer(given, field) !== key) {
    throw invalid(
      `data${field}: Not the value the run waits for. Leave it out to have it filled in.`
    );
  }
  return given;
};

/**
 * Admits the event `answer` gives event wait `step` of a test run to the
 * run's own inbox, once however often it is asked; none for an answer that
 * no event came. `workflow.event_invalid` for one a real wait wouldn't
 * take.
 */
export const admitCandidateEvent = async (
  env: Env,
  wait: {
    readonly runId: string;
    readonly step: string;
    readonly listen: Extract<SealedTask, { kind: "listen" }>["listen"];
    readonly binding: CandidateBinding | undefined;
  },
  answer: Json,
  match?: EventMatchValue
): Promise<void> => {
  const read = workflowCandidateEventAnswerSchema.parse(answer);
  if (read.timedOut) {
    return;
  }
  const { runId, step, listen, binding } = wait;
  const { type, data, subject } = read.event;
  const descriptor =
    binding !== undefined && listen.filters.some((each) => each.type === type)
      ? await pinnedEventDataOf(env, binding, type)
      : undefined;
  if (descriptor === undefined) {
    throw invalid("type: Not an event this step waits for.");
  }
  const source = `urn:grasp:test:${runId}`;
  const id = await eventIdOf({
    runId,
    binding: listen.binding,
    source,
    key: step,
  });
  const stored: StoredEvent = {
    id,
    source,
    type,
    ...(subject === undefined ? {} : { subject }),
    datacontenttype: contentType,
    data: acceptedEventData(
      descriptor,
      match === undefined ? data : matching(data, match)
    ),
  };
  const outcome = await runEngine(env).admitEvent(runId, {
    type: await eventTypeKey(listen.binding, type),
    payload: stored,
    key: id,
    attributes: {
      ...attributesOf(stored),
      ...(match === undefined ? {} : { [matchAttribute]: match.hash }),
    },
    sender: source,
  });
  if (outcome !== "accepted" && outcome !== "duplicate") {
    throw workflowResourceErrors.create("workflow.event_refused");
  }
};
