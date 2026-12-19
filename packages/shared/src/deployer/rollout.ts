/**
 * What the deployer answers of releases moving through the channels:
 * each channel's progress, an organization's drift and a change's
 * preview, and why a rollout change was refused (apps/deployer/src/rollout/).
 */
import { z } from "zod";

import { releaseIdSchema } from "../release-id.ts";
import { isTimeZone } from "../workflows.ts";
import type { Change } from "./change.ts";
import type { Channel } from "./channel-ids.ts";
import { channelIds } from "./channel-ids.ts";
import { organizationSchema } from "./client-id.ts";
import { operationPhases } from "./hosting.ts";
import type { WorkerDeployment } from "./hosting.ts";
import type { ReleaseChanges } from "./releases.ts";
import type { ManifestRefusal } from "./stop-codes.ts";
import { weekdays } from "./weekdays.ts";

/** A fact that should make staff stop before a change to Stable. */
export type Caution =
  /** It goes to an older release than the one it moves from. */
  | { kind: "goes_back" }
  /** The release never reached Beta: no organization there ran it first. */
  | { kind: "not_on_beta" }
  /** The release reached Beta only `since` then. */
  | { kind: "fresh_on_beta"; since: Date }
  /** Its rollout on Beta had `failed` organizations fail, `halted` or not. */
  | { kind: "beta_failures"; failed: number; halted: boolean };

/**
 * How long a deploy usually takes: its likely low and high (the 25th and
 * 75th percentile), and past when one running is late (the 90th; null
 * with too few measured), in milliseconds.
 */
export interface DeployLength {
  low: number;
  high: number;
  lateAfter: number | null;
}

/**
 * What a move of a channel would leave out, as its confirmation says it:
 * how many wait for their window, how many the new rollout passes over
 * (set aside, or failed and waiting for staff), and how long a deploy
 * usually takes.
 */
export interface MoveEstimate {
  windows: number;
  setAside: number;
  failed: number;
  usual: DeployLength | null;
}

/** A change, as the confirmation dialog shows it. */
export interface ChangePreview {
  change: Change;
  /** The channel moved, or the one the organization follows now. */
  channel: Channel;
  /** The organization's name, when it's about one. */
  organization: string | null;
  /** The release that organization is pinned to now; null for none, or no organization. */
  pinnedReleaseId: string | null;
  /**
   * What runs now: the channel's release, which a move is made only from,
   * or the release the organization runs, as best known (null when unknown).
   */
  fromReleaseId: string | null;
  /** How many organizations it gives another release. */
  reach: number;
  /** The release they get; null when it gives them none (a channel with none yet). */
  releaseId: string | null;
  /** What it changes for them (`changesOfMove`); null when it gives them no release. */
  changes: ReleaseChanges | null;
  cautions: Caution[];
  /**
   * For a move of a channel: whom it leaves out for now (waiting for
   * their window, set aside, failed) and how long a deploy usually takes
   * (apps/deployer/src/rollout/progress.ts, `moveEstimate`); null otherwise.
   */
  estimate: MoveEstimate | null;
}

/** A channel's release as it changed: one promotion, from the audit log. */
export interface Promotion {
  channel: Channel;
  releaseId: string;
}

/** A change of a channel's release, as the audit log has it. */
export interface PromotionEvent extends Promotion {
  /** The release it pointed at before; null for its first. */
  from: string | null;
  /** Whether it went back to a release the channel had before. */
  back: boolean;
  /** Who: a staff member's email, or `system` for Edge's new releases. */
  actor: string;
  at: Date;
}

/** Where a client stands against its target. */
export type ClientState =
  | "up_to_date"
  | "deploying"
  | "waiting"
  | "failed"
  | "no_release";

/**
 * A Worker's drift: `in_sync` (all its traffic on the version the admin
 * made live), `drifted` (all of it on another), `split` (between
 * versions), or `unknown` (the account didn't answer).
 */
export type DriftState = "in_sync" | "drifted" | "split" | "unknown";

/**
 * A client's drift: its worst Worker's, or `off_pin` when it runs what the
 * admin made live but that isn't the release it's pinned to, or
 * `unknown` when the admin has made nothing live on it yet.
 */
export type ClientDriftState = DriftState | "off_pin";

/** One of a client's Workers, as drift reads it. */
export interface WorkerDrift {
  worker: string;
  scriptName: string;
  /** The version the admin last made live; null when it has no record of the Worker. */
  recorded: string | null;
  /** Its current deployment's versions and shares; null when unknown. */
  live: WorkerDeployment["versions"] | null;
  state: DriftState;
}

/** A client's drift. */
export interface ClientDrift {
  clientId: string;
  /**
   * The release it should run: the one it's pinned to, else the one the
   * admin last made live on it.
   */
  intendedRelease: string | null;
  /** Its drift: drifted, then split, off its pin, unknown, in sync. */
  state: ClientDriftState;
  workers: WorkerDrift[];
}

/** The run's steps, in order: its start, then the operation's phases. */
export const steps = ["start", ...operationPhases] as const;

/**
 * Every step a run takes the client for, by its ordinal less one
 * (`ordinalOf`): its steps, then the restore after them. What the status
 * screens name a deploy's step by (apps/deployer/src/rollout/progress.ts).
 */
export const runSteps = [...steps, "restore"] as const;

export type RunStep = (typeof runSteps)[number];

/** A channel's current rollout: its live one, else its latest done one of the channel's release. */
export interface Rollout {
  id: string;
  channel: Channel;
  releaseId: string;
  status: "running" | "halted" | "done";
}

/** A deploy's step, as the status screens name it: its run's (apps/deployer/src/rollout/org-rollout.ts). */
export type DeployStep = RunStep;

/** One client of a channel, as its progress shows it. */
export interface ClientProgress {
  id: string;
  name: string;
  /**
   * Where it stands (`standingOf`); `pinned` for a client on a release of
   * its own, `window` for one that waits for its maintenance window to
   * open, `set_aside` for one its rollout passed over after platform
   * faults.
   */
  state: ClientState | "pinned" | "window" | "set_aside";
  /** Its place in its rollout's line, from 1, while it waits its turn; else null. */
  place: number | null;
  /** Whether it waits for its halted rollout to resume: nothing starts it until then. */
  held: boolean;
  /** The step its deploy is at (`runSteps`, apps/deployer/src/rollout/org-rollout.ts), while it deploys; else null. */
  step: DeployStep | null;
  /** When its deploy started, while it deploys; else null. */
  since: Date | null;
  /**
   * How long a deploy usually takes, when its deploy has run past when one
   * is late (and isn't putting the release before back); else null.
   */
  late: DeployLength | null;
  /** Why it failed or was set aside, in plain words; else null. */
  reason: string | null;
  /** When its maintenance window next opens, while it waits for it; else null. */
  windowOpensAt: Date | null;
  /** The release its Workers run; null when they don't run one. */
  running: string | null;
  /** The release it's pinned to; null when it follows the channel. */
  pinnedReleaseId: string | null;
  /** Why its last deploy failed, as a code; null unless it did. */
  error: string | null;
  /**
   * Why it waits though the pass would deploy it: its release needs a newer
   * admin (`waits_for_admin`), or the pass tries it again by itself though
   * its last deploy of its release failed: a platform fault (a 429), or
   * that deploy wasn't this rollout's. It waits, not failed. Null otherwise.
   */
  retrying: "waits_for_admin" | "platform_fault" | "outside_rollout" | null;
}

/** A channel's current rollout, as the status screens show it. */
export interface RolloutProgress {
  status: Rollout["status"];
  releaseId: string;
  startedAt: Date;
  /** Who started it: a staff member, or `system` for Edge. */
  startedBy: string;
  done: number;
  following: number;
  /** Of those deploying, how many put the release before back: they won't have it. */
  restoring: number;
  deploying: number;
  waiting: number;
  /** Organizations that failed on it, waiting for staff to retry them. */
  failed: number;
  /** Organizations waiting for their maintenance window. */
  windows: number;
  /** When the first of their windows opens; null for none. */
  nextWindowAt: Date | null;
  /** Organizations set aside after platform faults, waiting for staff. */
  setAside: number;
  /** How long a deploy usually takes; null with too few measured. */
  usual: DeployLength | null;
}

/** A channel, as its progress shows it. */
export interface ChannelProgress {
  channel: Channel;
  /** Its release; null before one was promoted to it. */
  releaseId: string | null;
  /** That release's note, as CI wrote it: what it holds. Empty without one. */
  notes: string;
  /** Its active clients, pinned ones included. */
  total: number;
  /** Of those, the ones that run the channel's release, pinned ones not counted. */
  upToDate: number;
  /** Of those, the ones that follow it (not pinned). */
  following: number;
  /** Whether its rollout halted: nothing new starts until staff resume it. */
  halted: boolean;
  /**
   * Whether its release needs a newer admin (its core reads a newer shape
   * of the config than the admin writes): its rollout waits, starting
   * nothing, until the admin is updated.
   */
  waitsForAdmin: boolean;
  clients: ClientProgress[];
  /** The releases it may be set to, newest first; `back` for one it had before. */
  promotable: { releaseId: string; back: boolean }[];
  /** Its current rollout; null before its first. */
  rollout: RolloutProgress | null;
  /** When this was read: what its times are said against (today's or another day's). */
  readAt: Date;
}

/** Which old shared secrets can be revoked, and why not the rest. */
export interface RevocationCheck {
  /**
   * Secrets every client runs Secrets Store's value of, by name: an older
   * value of one is no longer run anywhere.
   */
  revocable: string[];
  /**
   * Per secret in the store, the clients not known to run its value:
   * active ones that don't, read live, or whose account didn't answer in
   * time, and every client still being provisioned.
   */
  behind: Record<string, string[]>;
}

/** What a revocation check can't be made for. */
export type RevocationRefusal = "store_unreadable";

/** A local time of day, `HH:MM`, 24-hour. */
export const clockSchema = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/u);

/** `clock`, `HH:MM`, in minutes after midnight. */
export const minutesOf = (clock: string): number =>
  Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3, 5));

export const dayMinutes = 24 * 60;

export const minuteMs = 60_000;

/** How long `window` stays open, in milliseconds: up to a day less a minute. */
export const windowLengthMs = ({
  from,
  to,
}: {
  from: string;
  to: string;
}): number =>
  ((((minutesOf(to) - minutesOf(from)) % dayMinutes) + dayMinutes) %
    dayMinutes) *
  minuteMs;

/** The shortest a window may be: an hour. */
export const minWindowMs = 60 * 60 * 1000;

/** An organization's maintenance window, as staff set it and the admin stores it. */
export const maintenanceWindowSchema = z
  .object({
    /** The days it opens on, at `from`. */
    days: z.array(z.enum(weekdays)).min(1),
    from: clockSchema,
    /** When it closes: the next day when at or before `from`. */
    to: clockSchema,
    /** The IANA time zone `from` and `to` are read in, such as `Europe/Amsterdam`. */
    timeZone: z.string().refine(isTimeZone, "Not a time zone"),
  })
  .refine(({ from, to }) => from !== to, "A window can't close as it opens")
  .refine(
    (window) => windowLengthMs(window) >= minWindowMs,
    "A window is open at least an hour"
  );

export type MaintenanceWindow = z.infer<typeof maintenanceWindowSchema>;

export const rolloutErrorCodes = [
  /** The release isn't imported. */
  "release_not_imported",
  /**
   * Not a move a channel may make: a release goes Edge, then Beta, then
   * Stable, and a channel goes back only to a release it had.
   */
  "promotion_not_allowed",
  /**
   * The release can't read the chats the channel's release stores: it's
   * from before a change in how they're stored, which no client goes back
   * across.
   */
  "channel_behind_chat_storage",
  /**
   * The release lacks a migration of a database the channel's release
   * changed: nothing confirms it reads it, so no client goes back across it.
   */
  "channel_behind_database",
  /**
   * The channel isn't on the release the page showed, or changed as it was
   * set: someone else moved it. Read it again.
   */
  "channel_changed",
  /**
   * The release's rollout on the channel before (Edge for Beta, Beta for
   * Stable) is halted: resume it, or promote a fix, first.
   */
  "previous_channel_halted",
  /** The channel's rollout isn't halted: there's nothing to resume. */
  "not_halted",
  /** No such client. */
  "unknown_client",
  /** The client changed as it was changed, twice: read it again. */
  "client_changed",
  /** The client has no maintenance window: it takes deploys at any time already. */
  "no_window",
  /** The client has no release to take: its channel has none, and it isn't pinned. */
  "no_target",
  /** The client's maintenance window is open: it takes its release in its turn now. */
  "window_open",
  /** The client should run another release now than the one confirmed: look again. */
  "target_changed",
  /** The client runs that release already. */
  "up_to_date",
] as const;

export type RolloutErrorCode = (typeof rolloutErrorCodes)[number];

/**
 * What the page showed of a client when staff chose a change to it: its
 * channel and pin. The change is made only while they're still so; one
 * that changed in between is refused (`client_changed`), to look again.
 */
export const shownSchema = {
  fromChannel: z.enum(channelIds),
  fromPinnedReleaseId: releaseIdSchema.nullable(),
  /**
   * The release it ran, when the confirmation showed what the change does
   * compared with it (src/admin/change-dialog.tsx); left out where nothing
   * was shown of it.
   */
  fromRunningReleaseId: releaseIdSchema.nullable().optional(),
};

/** Promoting a release to a channel, or setting it back, as staff choose it. */
export const promoteSchema = z.object({
  channel: z.enum(channelIds),
  releaseId: releaseIdSchema,
  /**
   * The release the channel had when staff chose this, as the page showed
   * it (null for none yet): the move is made only from that release.
   */
  fromReleaseId: releaseIdSchema.nullable(),
});

export type PromoteInput = z.infer<typeof promoteSchema>;

/** Resuming a channel's halted rollout. */
export const resumeSchema = z.object({ channel: z.enum(channelIds) });

export type ResumeInput = z.infer<typeof resumeSchema>;

/** Pinning a client: to a release, or to none (unpinned), from the channel and pin the page showed. */
export const pinSchema = organizationSchema.extend({
  releaseId: releaseIdSchema.nullable(),
  ...shownSchema,
});

export type PinInput = z.infer<typeof pinSchema>;

/** Moving a client to a channel, from the channel and pin the page showed. */
export const channelSchema = organizationSchema.extend({
  channel: z.enum(channelIds),
  ...shownSchema,
});

export type ChannelInput = z.infer<typeof channelSchema>;

/** Setting a client's maintenance window, or taking it away (`null`). */
export const windowSchema = organizationSchema.extend({
  window: maintenanceWindowSchema.nullable(),
});

export type WindowInput = z.infer<typeof windowSchema>;

/**
 * Letting a client's release deploy outside its maintenance window: the
 * release the staff member confirmed.
 */
export const outsideWindowSchema = organizationSchema.extend({
  releaseId: releaseIdSchema,
});

export type OutsideWindowInput = z.infer<typeof outsideWindowSchema>;

/** What a change to a rollout answers: done, or why it was refused. */
export type RolloutChange =
  | { done: true; refused: null }
  | { done: false; refused: RolloutErrorCode | ManifestRefusal };
