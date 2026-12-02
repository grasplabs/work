/**
 * What staff read when placing, discarding or offboarding a client is
 * refused, by its code, in the admin's own words (it's English only).
 * Codes stay on screen beside them, as staff search the audit log and the
 * code by them.
 */
import {
  inventoryWords,
  operationWords,
} from "@grasp-os/shared/deployer/stop-words";

import type { DiscardErrorCode } from "../hosting/discard.ts";
import type { OffboardingErrorCode } from "../hosting/offboarding.ts";
import type { PlaceRefusal } from "../hosting/placement.ts";

/** What staff read when placing and provisioning is refused, by its code. */
export const placeRefusals: Readonly<Record<PlaceRefusal, string>> = {
  ...inventoryWords,
  ...operationWords,
  no_destination:
    "This admin's STAGE names no stage, so it has no destination to place the client in: set it in its deploy.",
  other_run_held:
    "Another kind of run last worked on the client: let it end first.",
  hosted_on_prem:
    "It runs on its own premises: Grasp's cloud sets nothing up for it.",
  no_release:
    "Its channel has no release yet: promote a release to it first, from Platform.",
  already_running:
    "Something is working on the client already: wait for it to end.",
  not_provisioning:
    "The client isn't being provisioned: it's live or offboarded.",
};

/** What staff read when discarding a client is refused, by its code. */
export const discardRefusals: Readonly<Record<DiscardErrorCode, string>> = {
  client_unknown: "There's no such client.",
  not_provisioning:
    "It's live or offboarded: offboard it instead, which keeps its data for 30 days.",
  placed:
    "It's placed in a hosting destination: offboard it instead, then delete its resources.",
  has_resources:
    "Something of it is recorded (its provisioning, a resource or a Worker), so it may exist somewhere: offboard it instead.",
  client_busy:
    "Something is working on it right now: wait for that to end, then try again.",
};

/** What staff read when offboarding or deleting is refused, by its code. */
export const offboardRefusals: Readonly<Record<OffboardingErrorCode, string>> =
  {
    client_unknown: "There's no such client.",
    not_placed:
      "It isn't placed in a hosting destination, which this offboarding is for.",
    client_busy:
      "Something is working on it right now: wait for that to end, then try again.",
    not_offboarded: "It isn't offboarded: offboard it first.",
    retention_running:
      "Its resources are kept for 30 days after it was offboarded: try again once that's over.",
    export_unconfirmed:
      "Confirm that no export of it was made before deleting its resources.",
    resource_not_owned:
      "A resource recorded for it, or what its destination has under that name, isn't its own, so it was left: look at its inventory.",
    destination_unsupported: "Its destination isn't one the admin deletes in.",
    routing_unconfigured:
      "The admin has no client domain set, so it can't take the client's hostname out of the router: set CLIENT_DOMAIN first.",
    hostname_not_ours:
      "Its hostname routes to another client in the router's map, so it was left: find out why before offboarding it.",
  };
