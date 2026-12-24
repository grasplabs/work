/**
 * What the deployer answers of each organization it deploys: its row on
 * the grid, its settings and what changed them, and why a settings
 * change was refused (apps/admin/src/clients/).
 */
import { z } from "zod";

import { flowPresetNames } from "../onboarding-flow.ts";
import { newClientIdSchema } from "../router.ts";
import type { Channel } from "./channel-ids.ts";
import { organizationSchema } from "./client-id.ts";
import type {
  AttentionReason,
  NotStarted,
  OperationState,
  ProvisioningView,
} from "./hosting.ts";
import { hostingKinds, jurisdictions } from "./hosting.ts";
import type { ClientProgress, MaintenanceWindow } from "./rollout.ts";
import { adminUnreachable, clientSignInSchema } from "./sign-in.ts";
import type { ClientSignInRecord } from "./sign-in.ts";
import type { ManifestRefusal } from "./stop-codes.ts";

/** The secrets staff may seal for a client: each the Worker secret it becomes. */
export const sealedSecretNames = [
  "TEAMS_BOT_SECRET",
  "SLACK_BOT_TOKEN",
  "SLACK_SIGNING_SECRET",
] as const;

/** A sealed secret's name: the Worker secret it becomes. */
export type SealedSecretName = (typeof sealedSecretNames)[number];

/** How a deploy of a client's release stands. */
export const deployStatuses = ["deploying", "done", "failed"] as const;

/** A client as the grid shows it at once, from what the admin recorded. */
export interface GridRow {
  id: string;
  name: string;
  status: "provisioning" | "active" | "offboarded";
  /** The release channel it follows (apps/deployer/src/rollout/channels.ts). */
  channel: Channel;
  /** `<id>.<domain>`; null while the admin has no domain. */
  hostname: string | null;
  /** The release the admin made live on every Worker; null when none, or they differ. */
  release: string | null;
  pinnedReleaseId: string | null;
  /** What its status and its operation mean together (`OperationState`). */
  state: OperationState;
  /**
   * Its operation's latest change (apps/deployer/src/hosting/operation.ts):
   * the release, how it stands (`OperationState["last"]`), and when it last
   * changed; null before it has one.
   */
  lastDeploy: {
    releaseId: string;
    status: "running" | "done" | "failed";
    at: Date;
  } | null;
  /**
   * While it's being provisioned, what waits for staff: it hasn't started (and
   * why, `notStartedOf`; null when nothing keeps it), or it stopped (its
   * operation failed, or its attempt ended without saying why), which the admin
   * resumes by itself (apps/deployer/src/hosting/reconcile.ts), or it needs a
   * person as the admin gave up. Null while it's going, and once it's live.
   */
  setup:
    | { state: "not_started"; why: NotStarted | null }
    | { state: "stopped" }
    | { state: "unread" }
    | { state: "needs_attention"; reason: AttentionReason }
    | null;
  /**
   * Where its rollout stands: its deploy that failed and waits for staff
   * (apps/deployer/src/rollout/deploy.ts, `deploy.fail`), classified as the pass
   * will treat it (`standingOf`, apps/deployer/src/rollout/plan.ts), and how many
   * imported releases it is behind the one it should run (its pin, or its
   * channel's), counted from the oldest any of its Workers runs, and why why
   * nothing new deploys on its channel, if nothing does: its rollout halted
   * (apps/deployer/src/rollout/scheduler.ts).
   */
  rollout: {
    failed: { releaseId: string; error: string | null } | null;
    /**
     * The release of its last deploy that failed which the pass deploys
     * again by itself (a platform fault, a deploy outside this rollout, a
     * release its channel moved on from): nothing for staff. Null when
     * none.
     */
    retried: string | null;
    behind: number;
    channelStopped: string | null;
  };
}

/** A secret staff sealed for the client, as the Setup shows it: never its value. */
export interface SetupSealedSecret {
  name: SealedSecretName;
  setBy: string;
  setAt: Date;
}

/** A Worker the admin deployed to the client, and what it last made live there. */
export interface SetupWorker {
  worker: "core" | "connect";
  scriptName: string;
  releaseId: string | null;
  versionId: string | null;
  deployedAt: Date | null;
}

/** How many of a client's latest admin actions its page shows. */
export const historyLimit = 50;

/** One admin action on a client, as its history shows it. */
export interface HistoryEntry {
  id: string;
  at: Date;
  actor: string;
  action: string;
  target: string | null;
  detail: string | null;
}

/** A bot as its client's record keeps it. */
export const teamsBotSchema = z.object({
  /** The bot's Microsoft app id: its Entra app registration's client id. */
  appId: z.guid(),
  /** The Entra tenant the bot's app is registered in: the client's own. */
  tenantId: z.guid(),
  /** The day its client secret expires, as Entra shows it: `YYYY-MM-DD`. */
  secretExpiresOn: z.iso.date(),
});

export type TeamsBot = z.output<typeof teamsBotSchema>;

/** A client's Teams app package, as its page downloads it. */
export interface TeamsPackageDownload {
  fileName: string;
  /** The zip, base64url. */
  zip: string;
}

/** Why staff's change to a client's settings was refused, as the page words it. */
export const settingsErrorCodes = [
  /** No such client. */
  "unknown_client",
  /** The sign-in isn't one: no IdP, a domain or email that isn't one. */
  "sign_in_invalid",
  /** The sign-in names no first admin, or one whose email isn't in its domains. */
  adminUnreachable,
  /** The client isn't active, so there's nothing live to apply settings to. */
  "not_active",
  /** The client's Workers don't run one release the admin made live. */
  "nothing_deployed",
  /** Another runner (provisioning, a deploy) has the client. */
  "client_busy",
  /**
   * The release it runs reads an older shape of the config than the admin
   * writes (deployment-config.ts `coreConfigShape`): it couldn't parse it.
   */
  "release_older_than_config",
  /** The release it runs reads a newer shape of the config than the admin writes. */
  "admin_older_than_release",
  /** Secrets Store has no `CLIENT_KEY` to fingerprint a sign-in's admins, or seal a secret, with. */
  "store_secret_missing",
  /** A secret to seal isn't one: empty, with spaces in it, or too long. */
  "secret_invalid",
  /** A Teams bot that isn't one: an app id or tenant that isn't a GUID, or no expiry day. */
  "teams_bot_invalid",
] as const;

export type SettingsErrorCode = (typeof settingsErrorCodes)[number];

/** A client's own Grasp, as the Setup section shows it. */
export interface ClientSetup {
  provisioning: ProvisioningView;
  account: {
    generation: number;
    rotatedAt: Date | null;
    rotationLiveAt: Date | null;
    configChangedAt: Date | null;
  } | null;
  /** How its people sign in, as its record has it; null without one. */
  signIn: ClientSignInRecord | null;
  /** Its own Teams bot (apps/deployer/src/clients/teams-bot.ts); null when it has none. */
  teamsBot: TeamsBot | null;
  /**
   * Days until its Teams bot's secret expires, read now: negative once it
   * has; null without a bot. Microsoft refuses every send once it has, and
   * Stephen goes silent in Teams.
   */
  teamsBotSecretDays: number | null;
  /** Whether a change to what a deploy sets on its core waits for its next deploy. */
  configPending: boolean;
  /**
   * The secrets of its own staff sealed for it, such as its Teams bot's
   * (apps/deployer/src/deploy/sealed-secrets.ts): who set each and when, never the
   * value, sealed or not, so nothing of it reaches the page.
   */
  sealedSecrets: SetupSealedSecret[];
  workers: SetupWorker[];
  /**
   * What the release it runs keeps in its account: its databases and
   * buckets as that release's manifest names them. Null before anything
   * is live there.
   */
  resources: { databases: string[]; buckets: string[] } | null;
  /** The newest imported releases, newest first: the latest `setupReleaseLimit`. */
  releases: {
    id: string;
    notes: string;
    builtAt: Date;
  }[];
  /**
   * The imported releases it can be pinned to, newest first: the same
   * list `releases` is read from, before the limit.
   */
  pinChoices: { id: string; notes: string }[];
  /** The newest release of all, whether or not it is listed. */
  newestReleaseId: string | null;
  /** Whether the admin has older releases than those. */
  moreReleases: boolean;
  /** The release it should run (apps/deployer/src/rollout/desired.ts); null while its channel has none. */
  target: string | null;
  /** Whether that release needs a newer admin: it waits until the admin is updated. */
  targetWaitsForAdmin: boolean;
  /**
   * Where it stands in its channel's rollout, its row as Platform shows
   * it (no place in line: that takes its whole channel); null for one not
   * live.
   */
  standing: ClientProgress | null;
  /**
   * The release it ran before the deploy under way, which it serves until
   * that one is checked; null when none is under way, or none is known.
   */
  movingFrom: string | null;
  /** When it was read: what its times are said against (today's or another day's). */
  readAt: Date;
  /**
   * When it takes deploys (apps/deployer/src/rollout/windows.ts): its maintenance
   * window, null for any time; whether it's open now and when it next
   * opens; and the release staff let deploy outside it, if any.
   */
  maintenance: {
    window: MaintenanceWindow | null;
    open: boolean;
    opensAt: Date | null;
    /**
     * When the window open now, else the next, closes: its length after it
     * opened, so an hour off its set closing time on the night the clocks
     * change. Null without a window.
     */
    closesAt: Date | null;
    outsideWindowReleaseId: string | null;
    /**
     * Whether the shared secrets it was given are behind Secrets Store's:
     * a deploy of the release it runs would deliver new ones, which wait
     * for the window too unless let through.
     */
    secretsBehind: boolean;
  };
  /** Its last deploy by the rollout pass (apps/deployer/src/rollout/scheduler.ts); null before any. */
  deploy: {
    releaseId: string;
    status: (typeof deployStatuses)[number];
    error: string | null;
    startedAt: Date;
  } | null;
  /**
   * Everything the audit log keeps of it, the newest first: staff's
   * changes and its provisioning and deploys, the latest
   * `historyLimit` (apps/deployer/src/clients/queries.ts).
   */
  history: HistoryEntry[];
}

/**
 * A sign-in as the page sends it, checked here rather than by the server
 * function's validator, so a refusal comes back as its code.
 */
export const signInInputSchema = organizationSchema.extend({
  signIn: z.unknown(),
});

export type SignInInput = z.infer<typeof signInInputSchema>;

/**
 * A secret to seal as the page sends it: its value checked here rather
 * than by the server function's validator, so a refusal comes back as its
 * code and never carries the value back with it.
 */
export const sealedSecretInputSchema = organizationSchema.extend({
  name: z.enum(sealedSecretNames),
  value: z.unknown(),
});

export type SealedSecretInput = z.infer<typeof sealedSecretInputSchema>;

/**
 * A Teams bot as the page sends it, checked here rather than by the
 * server function's validator, so a refusal comes back as its code. Null
 * takes the bot away.
 */
export const teamsBotInputSchema = organizationSchema.extend({
  bot: z.unknown(),
});

export type TeamsBotInput = z.infer<typeof teamsBotInputSchema>;

/** What staff fill in to add a client. */
export const provisionInputSchema = z.object({
  clientId: newClientIdSchema,
  name: z.string().trim().min(1).max(100),
  /** How its people sign in: every deploy makes core's `SIGN_IN` from it. */
  signIn: clientSignInSchema,
  /**
   * The onboarding its company starts with: one of the flows staff start
   * from, all of it unless they choose another. In place before anyone
   * signs in, and changed on its Flow page since.
   */
  onboarding: z.enum(flowPresetNames).default("full"),
  /**
   * Where it runs (src/hosting/organization.ts): Grasp Cloud unless staff
   * choose its own premises, and for Grasp Cloud, its data in the EU
   * unless staff untick it. Both fixed once it is provisioned.
   */
  hosting: z.enum(hostingKinds).default("grasp_cloud"),
  jurisdiction: z.enum(jurisdictions).default("eu"),
});

export type ProvisionInput = z.output<typeof provisionInputSchema>;

/** What a change to an organization's settings answers: whether it changed anything, or why it was refused. */
export type SettingsChange =
  | { changed: boolean; refused: null }
  | { changed: null; refused: SettingsErrorCode | ManifestRefusal };
