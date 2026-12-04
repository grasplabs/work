/**
 * What the deployer answers of the platform as a whole: what staff did,
 * whether a stage is ready to onboard organizations, and the alert
 * channels (apps/deployer/src/alerts/).
 */
import type { ImportFailure } from "./releases.ts";
import type { ChannelProgress, PromotionEvent } from "./rollout.ts";

/**
 * What someone at Grasp does to the platform by hand, as the admin's
 * audit log names it: promoting a release, retrying a channel or a
 * client's deploy, adding, moving, pinning or rotating a client, and
 * switching or testing an alert channel. The
 * admin's own jobs (actor `system`) and each deploy's steps aren't "done
 * here".
 */
export const staffActions = [
  "channel.promote",
  "channel.retry",
  "client.retry",
  "client.create",
  "client.discard",
  "client.channel",
  "client.pin",
  "client.unpin",
  "client.maintenance_window",
  "client.outside_window",
  "client.rotate_secrets",
  "client.apply_settings",
  "client.sign_in",
  "client.sealed_secret",
  "client.teams_bot",
  "client.mail_cap",
  "client.mail_stop",
  "client.mail_start",
  "alerts.on",
  "alerts.off",
  "alerts.test",
] as const;

export type StaffAction = (typeof staffActions)[number];

/** One thing someone at Grasp did, as the audit log keeps it: identifiers only. */
export interface StaffEvent {
  id: string;
  at: Date;
  actor: string;
  action: StaffAction;
  clientId: string | null;
  target: string | null;
}

/** What the Platform page reads of the channels and staff's actions. */
export interface PlatformData {
  /** Edge, Beta, Stable. */
  channels: ChannelProgress[];
  /** The latest changes of a channel's release, newest first (`historyShown`). */
  history: PromotionEvent[];
  /** What staff did, the latest first (`staffEvents`). */
  events: StaffEvent[];
  /** Releases that didn't import and are tried again, the newest failure first. */
  importFailures: ImportFailure[];
}

/**
 * How a check stands:
 * - `ready`: nothing to do;
 * - `blocked`: something to fix before an organization can be onboarded
 *   (or, for an optional check, before that feature works);
 * - `waiting`: it can't be checked until a line above it is ready;
 * - `not_configured`: an optional feature that isn't set up.
 */
export type CheckStatus = "ready" | "blocked" | "waiting" | "not_configured";

/** Where a check's next step is done in the admin, when it's done there. */
export type CheckLink = "releases" | "organizations";

/** One line of the checklist. */
export interface ReadinessCheck {
  id: string;
  title: string;
  /** Whether onboarding an organization needs it; an optional one is a feature. */
  required: boolean;
  status: CheckStatus;
  /** What stands, in plain words, then what to do next when there's something to do. */
  words: string;
  link?: CheckLink;
}

/** The checklist, and whether every required line is ready. */
export interface Readiness {
  checks: ReadinessCheck[];
  /** The required lines that aren't ready. */
  blocking: number;
  /** Releases that didn't import and are tried again: told on Home's banner too. */
  importFailures: number;
}

/**
 * Where the admin alerts staff (apps/deployer/src/alerts/alert.ts): mail through
 * Cloudflare's Email Sending, and a Discord channel through its webhook.
 * Defined here, beside the table that stores them, for the alerts'
 * modules alike; pages take only the type.
 */
export const alertChannelIds = ["mail", "discord"] as const;

export type AlertChannel = (typeof alertChannelIds)[number];

/** One channel as the Maintenance page shows it. */
export interface AlertChannelState {
  channel: AlertChannel;
  on: boolean;
  /** Whether its binding or webhook is there: switched on without it, nothing is sent. */
  ready: boolean;
  /** The one mailbox mail goes to, for the mail channel once it's set up. */
  mailbox: string | null;
}

/** What became of a test alert: `sent`, `not_ready` (not set up), or the channel's code for refusing it. */
export type TestOutcome = string;
