/**
 * Every organization as the admin's model sees it: for each client whose
 * core answered, its snapshot read as an organization (`adminOrgOf`) and
 * that organization's view on core's own day (`adminViewOf`), from which
 * the overview and the sidebar say where it stands and what needs Grasp.
 * A client whose core didn't answer has no view: nothing is known of it
 * now, so nothing is shown for it but why.
 */
import { adminOrgOf } from "@grasp-os/shared/admin/admin-snapshot-adapter";
import { adminViewOf, byUrgency } from "@grasp-os/shared/admin/admin-view";
import type { AdminView } from "@grasp-os/shared/admin/admin-view";
import type { Need } from "@grasp-os/shared/admin/onboarding-admin";
import type { Channel } from "@grasp-os/shared/deployer/channel-ids";
import { channelWords } from "@grasp-os/shared/deployer/channel-words";
import type { GridRow } from "@grasp-os/shared/deployer/organizations";

import type { ListBilling } from "../billing/billing.ts";
import type { ClientAdmin, ListedAdmin } from "../clients/admin.ts";

/**
 * One organization: the client as the admin reads it, on a list or its own
 * page, and its view when its core answered.
 */
export interface Organization {
  admin: ListedAdmin;
  view: AdminView | null;
}

/**
 * What Stripe says needs Grasp: invoices past their due date, in the
 * currency of the first (a company is billed in one).
 */
export const billingNeeds = (billing: ListBilling): Need[] => {
  if (billing.state !== "read") {
    return [];
  }
  const { overdue } = billing.account;
  const [amount] = overdue.amount;
  if (overdue.count === 0 || amount === undefined || overdue.since === null) {
    return [];
  }
  return [
    {
      kind: "overdue",
      count: overdue.count,
      amount: amount.amount,
      currency: amount.currency,
      since: overdue.since,
    },
  ];
};

/**
 * The view of one answered client, counted up to the day its core
 * answered on, with what its billing says needs Grasp among its needs.
 */
const viewOf = (admin: ListedAdmin): AdminView | null => {
  if (admin.state !== "answered") {
    return null;
  }
  const { snapshot, client } = admin;
  const { org, state } = adminOrgOf(snapshot, {
    id: client.id,
    name: client.name,
  });
  // Core's clock is what the snapshot's days count to, not the admin's.
  const view = adminViewOf(org, state, snapshot.now.slice(0, 10));
  const billed = billingNeeds(admin.billing);
  return billed.length === 0
    ? view
    : { ...view, needs: [...view.needs, ...billed].toSorted(byUrgency) };
};

/** One client, with its view when its core answered. */
export const organizationOf = (admin: ListedAdmin): Organization => ({
  admin,
  view: viewOf(admin),
});

/** Every client, in the loader's order, each with its view when its core answered. */
export const organizationsOf = (
  admins: readonly ListedAdmin[]
): Organization[] => admins.map(organizationOf);

/**
 * How many organizations are missing from what a model reads, so it
 * doesn't take one whose core didn't answer for one with nothing to say.
 */
export const unansweredNote = (count: number): string =>
  count === 1
    ? "1 organization did not answer and is not counted above."
    : `${count} organizations did not answer and are not counted above.`;

/** Why a client's core isn't read now, in words: not deployed yet, or not answering. */
export const unreadWords = (
  admin: Extract<ClientAdmin, { state: "unreachable" }>
): string => (admin.error === "not_deployed" ? "not deployed" : "unreachable");

/** Why a core didn't answer, as the rest of a sentence. */
const whyWords: Record<
  Exclude<
    Extract<ClientAdmin, { state: "unreachable" }>["error"],
    "not_deployed"
  >,
  string
> = {
  no_route: "the router has no route to it",
  unconfigured: "the admin can’t sign or route a request for it",
  not_served: "its release is older than the admin",
  staff_access_off: "the organization has turned Grasp staff access off",
  refused: "it refused the admin’s request",
  core_error: "it answered with an error",
  invalid_answer: "what it answered can’t be read",
  timeout: "it didn’t answer in time",
  no_answer: "the admin's request to it didn't complete",
};

/** Why a core wasn't read, as the rest of a sentence. */
export const whyUnread = (
  error: Extract<ClientAdmin, { state: "unreachable" }>["error"]
): string => (error === "not_deployed" ? "it isn’t deployed" : whyWords[error]);

/**
 * Why a client's core isn't read now, in a sentence: not deployed yet, or
 * not answering and why.
 */
export const unreadWhy = (
  admin: Extract<ClientAdmin, { state: "unreachable" }>
): string => {
  if (admin.error === "not_deployed") {
    return admin.client.state.setup === "returning"
      ? "Workspace data will be available once the restore finishes."
      : "Workspace data will be available after deployment.";
  }
  if (admin.error === "staff_access_off") {
    return "This organization doesn’t let Grasp staff in. Its admins can turn Grasp staff access back on in its settings.";
  }
  return `Workspace data unavailable · ${whyWords[admin.error]}.`;
};

/**
 * How many releases a live client may be behind the one it should run
 * before it needs Grasp: a deploy or two still on their way is normal.
 */
export const releasesBehindAllowed = 2;

/**
 * What a live client's own platform needs of Grasp, from what the admin
 * recorded, its core answering or not: its channel's rollout halted,
 * its deploy failed and nobody retried it, or it fell behind its
 * release. Each is acted on from its Setup, where its deploy is retried.
 * They come before anything its core says: Grasp fixes nothing there
 * while it can't deploy.
 */
export type RolloutNeed =
  | { kind: "channel_stopped"; channel: Channel; error: string }
  | { kind: "deploy_failed"; releaseId: string; error: string | null }
  | { kind: "behind"; releases: number };

/** What client `client`'s rollout needs of Grasp (`RolloutNeed`). */
export const rolloutNeeds = (client: GridRow): RolloutNeed[] => {
  if (client.status !== "active") {
    return [];
  }
  const { failed, behind, channelStopped } = client.rollout;
  const needs: RolloutNeed[] = [];
  if (channelStopped !== null) {
    needs.push({
      kind: "channel_stopped",
      channel: client.channel,
      error: channelStopped,
    });
  }
  if (failed !== null) {
    needs.push({ kind: "deploy_failed", ...failed });
  }
  if (behind > releasesBehindAllowed) {
    needs.push({ kind: "behind", releases: behind });
  }
  return needs;
};

/** A rollout need, said in a sentence. */
export const rolloutNeedLine = (need: RolloutNeed): string => {
  if (need.kind === "behind") {
    return `${need.releases} releases behind. Review the rollout in Setup.`;
  }
  if (need.kind === "channel_stopped") {
    return `${channelWords[need.channel]} rollout stopped. Check Platform before resuming.`;
  }
  return `Deployment of ${need.releaseId} failed. Check Setup before retrying.`;
};
