/**
 * The parts and words of the admin's Platform page, ported from the
 * prototype (grasplabs/prototype `components/admin/platform-parts.tsx`
 * and `platform-words.ts`): how a company stands, and the admin's own
 * records in words staff read.
 */
import type {
  AttentionReason,
  NotStarted,
} from "@grasp-os/shared/deployer/hosting";
import type { StaffEvent } from "@grasp-os/shared/deployer/platform";
import type { ClientProgress } from "@grasp-os/shared/deployer/rollout";
import { targetRefusalWords } from "@grasp-os/shared/deployer/stop-reasons";
import { Badge } from "@grasp-os/ui/components/badge";

import type { PlatformNeed, PlatformStanding } from "./platform.ts";

/** Where a company stands against its channel. */
export const clientStateWords: Record<ClientProgress["state"], string> = {
  up_to_date: "Up to date",
  deploying: "Deploying",
  waiting: "Waiting",
  window: "Waiting for maintenance window",
  set_aside: "Set aside",
  failed: "Failed",
  pinned: "Pinned",
  no_release: "No release",
};

export const platformStandingWords: Record<PlatformStanding, string> = {
  attention: "Needs attention",
  setup: "Provisioning",
  unread: "Status unavailable",
  healthy: "Healthy",
  offboarded: "Offboarded",
};

const driftWords: Record<
  Extract<PlatformNeed, { kind: "drift" }>["drift"],
  string
> = {
  drifted: "Running a different release than expected",
  split: "Running two releases at once",
  off_pin: "Running a different release than the pinned release",
};

/** Why setting a company up hasn't started, in a line with the next step. */
const notStartedLine: Record<NotStarted | "ready", string> = {
  no_destination: "Not started: no hosting destination is ready.",
  no_release:
    "Not started: promote a release to this organization's channel first.",
  on_prem: "On-premises: on-prem setup is not yet available (GRA-1291).",
  ...targetRefusalWords,
  ready: "Not started: provision this organization from its Setup page.",
};

/** Why setting a company up needs a person, in a line with the next step. */
export const attentionWords: Record<AttentionReason, string> = {
  stuck:
    "Needs attention: automatic provisioning retries did not finish. Fix the issue, then select Retry now on the Setup page.",
  needs_person:
    "Needs attention: provisioning stopped due to an issue requiring manual action. Fix the issue, then select Retry now on the Setup page.",
};

/** What a company needs, in a line. */
export const platformNeedWords = (need: PlatformNeed): string => {
  switch (need.kind) {
    case "not_started": {
      return notStartedLine[need.why ?? "ready"];
    }
    case "needs_attention": {
      return attentionWords[need.reason];
    }
    case "stopped": {
      return "Provisioning stopped: automatic retries are running.";
    }
    case "setup_unread": {
      return "Provisioning: status is currently unavailable. Open the Setup page to check again.";
    }
    case "failed": {
      return `Last deploy failed (${need.releaseId}).`;
    }
    case "drift": {
      return `${driftWords[need.drift]}.`;
    }
    case "unreachable": {
      return "Core unreachable.";
    }
    default: {
      return "";
    }
  }
};

/**
 * What someone at Grasp did, in a line: who, then what, naming the company
 * by `nameOf` and the release by its id.
 */
export const eventWords = (
  event: StaffEvent,
  nameOf: (clientId: string) => string
): string => {
  const company = event.clientId === null ? "" : nameOf(event.clientId);
  const target = event.target ?? "";
  const what: Record<StaffEvent["action"], string> = {
    "channel.promote": `set a channel to ${target}`,
    "channel.retry": "retried failed deploys on a channel",
    "client.retry": `retried ${company}'s failed deploy`,
    "client.create": `added ${company}`,
    "client.discard": `discarded unprovisioned organization ${company}`,
    "client.channel": `changed ${company}'s release channel`,
    "client.pin": `pinned ${company} to ${target}`,
    "client.unpin": `unpinned ${company}`,
    "client.maintenance_window": `updated ${company}'s maintenance window`,
    "client.outside_window": `deployed ${target} to ${company} outside its maintenance window`,
    "client.rotate_secrets": `rotated ${company}'s secrets`,
    "client.apply_settings": `applied ${company}'s settings`,
    "client.sign_in": `updated ${company}'s sign-in settings`,
    "client.sealed_secret": `updated a secret for ${company}`,
    "client.teams_bot": `updated ${company}'s Teams bot`,
    "client.mail_cap": `updated ${company}'s daily mail limit`,
    "client.mail_stop": `paused mail for ${company}`,
    "client.mail_start": `resumed mail for ${company}`,
    "alerts.on": `enabled ${target} alerts`,
    "alerts.off": `disabled ${target} alerts`,
    "alerts.test": `sent a test alert to ${target}`,
  };
  return `${event.actor} ${what[event.action]}`;
};

/** How serious each standing is, as the colour of its dot. */
const standingVariant: Record<
  PlatformStanding,
  "warning" | "info" | "default" | "success"
> = {
  attention: "warning",
  setup: "info",
  unread: "default",
  healthy: "success",
  offboarded: "default",
};

/** How a company stands, as a dot and a word. */
export const StandingMark = ({ standing }: { standing: PlatformStanding }) => (
  <Badge dot size="sm" variant={standingVariant[standing]}>
    {platformStandingWords[standing]}
  </Badge>
);
