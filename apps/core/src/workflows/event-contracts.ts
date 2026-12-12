import { issuesOf } from "@grasp-os/shared/errors";
import { workflowResourceErrors } from "@grasp-os/shared/workflow-resources";

import { resolveCatalogKeys } from "../workflow-catalog.ts";
import { acceptedBy } from "./accepted-values.ts";
import type { StoredEvent } from "./event-envelopes.ts";

// The event contracts a run's start pinned, as the events admitted to its
// inbox (run-events.ts) read them. A type is one only when the pinned
// contract, by its fingerprint, admits it, and data is what that type's
// native descriptor takes.

/**
 * `data` as the contract's descriptor `descriptor` takes it, normalized:
 * `workflow.event_invalid` with its issues (paths, never values)
 * otherwise, or past what one event's data may take.
 */
export const acceptedEventData = (
  descriptor: string,
  data: unknown
): StoredEvent["data"] => {
  const accepted = acceptedBy(descriptor, data);
  if (accepted.ok) {
    return accepted.value;
  }
  throw workflowResourceErrors.create("workflow.event_invalid", {
    issues:
      "issues" in accepted
        ? issuesOf(accepted)
        : ["data: Not JSON, or too large for an event."],
  });
};

/**
 * The data descriptor of type `type` in the event contract `binding` of
 * a run's start pinned, checked against the fingerprint it pinned; none
 * when the contract doesn't admit the type.
 */
export const pinnedEventDataOf = async (
  env: Env,
  binding: { contractId: string; fingerprint: string },
  type: string,
  /**
   * Whether an App sends it (a page's `send`, a mutation's
   * `ctx.sendEvent`): then only a type its contract lets a page send, never
   * a webhook's, a connector's or a timeout's, whatever the App declares.
   */
  sentByApp = false
): Promise<string | undefined> => {
  const resolved = await resolveCatalogKeys(env, [binding.contractId]);
  const contract = resolved.get(binding.contractId);
  const events = contract?.contract.events;
  if (
    contract === undefined ||
    contract.fingerprint !== binding.fingerprint ||
    events === undefined ||
    !Object.hasOwn(events, type)
  ) {
    return undefined;
  }
  const event = events[type];
  return sentByApp && event?.browser !== true ? undefined : event?.data;
};
