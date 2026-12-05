/**
 * What staff read when placing, discarding, offboarding, taking back or
 * deleting an organization is refused, by its code, in the admin's own
 * words (it's English only). Codes stay on screen beside them, as staff
 * search the audit log and the code by them.
 */
import { retentionDays } from "@grasp-os/shared/deployer/hosting";
import type {
  DiscardErrorCode,
  OffboardingErrorCode,
  PlaceRefusal,
  TakeBackRefusal,
} from "@grasp-os/shared/deployer/hosting";
import {
  inventoryWords,
  operationWords,
} from "@grasp-os/shared/deployer/stop-words";

/** What staff read when placing and provisioning is refused, by its code. */
export const placeRefusals: Readonly<Record<PlaceRefusal, string>> = {
  ...inventoryWords,
  ...operationWords,
  no_destination:
    "The deployer's STAGE names no stage, so it has no destination to place the organization in: set it in apps/deployer/wrangler.jsonc.",
  other_run_held:
    "Another kind of run last worked on the organization: let it end first.",
  hosted_on_prem:
    "It runs on its own premises: Grasp's cloud sets nothing up for it.",
  no_release:
    "Its channel has no release yet: promote a release to it first, from Platform.",
  already_running:
    "Something is working on the organization already: wait for it to end.",
  not_provisioning:
    "The organization isn't being provisioned: it's live or offboarded.",
};

/** What staff read when discarding an organization is refused, by its code. */
export const discardRefusals: Readonly<Record<DiscardErrorCode, string>> = {
  client_unknown: "There's no such organization.",
  not_provisioning: `It's live or offboarded: offboard it instead, which keeps its data for ${retentionDays} days.`,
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
    client_unknown: "There's no such organization.",
    not_placed:
      "It isn't placed in a hosting destination, which this offboarding is for.",
    client_busy:
      "Something is working on it right now: wait for that to end, then try again.",
    not_offboarded: "It isn't offboarded: offboard it first.",
    retention_running: `Its resources are kept for ${retentionDays} days after it was offboarded: try again once that's over.`,
    export_unconfirmed:
      "Confirm that no export of it was made before deleting its resources.",
    resource_not_owned:
      "A resource recorded for it, or what its destination has under that name, isn't its own, so it was left: look at its inventory.",
    destination_unsupported:
      "Its destination isn't one the admin offboards or deletes in.",
    routing_unconfigured:
      "The admin has no CLIENT_DOMAIN set, so it can't take the organization's address out of the router: set it first.",
    hostname_not_ours:
      "Its address goes to another organization in the router's map, so it was left: find out why before offboarding it.",
    nothing_deployed:
      "Its channel has no release, and it ran none, so there's nothing to run: promote a release to its channel first, from Platform.",
    retention_over: `Its ${retentionDays} days are over, so its data may be deleted now: it can't be taken back any more.`,
  };

/** What staff read when taking an organization back is refused, by its code. */
export const takeBackRefusals: Readonly<Record<TakeBackRefusal, string>> = {
  ...placeRefusals,
  ...offboardRefusals,
  not_offboarded: "It isn't offboarded, so there's nothing to take back.",
  already_running:
    "Something is working on the organization right now, such as deleting its data: wait for that to end, then try again.",
};
