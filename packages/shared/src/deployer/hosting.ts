/**
 * What the deployer answers of a client's hosting: where it is placed, its
 * provisioning and offboarding, and why each was refused or stopped, as
 * the admin's pages show it (apps/deployer/src/hosting/).
 */
import { z } from "zod";

import type { Channel } from "./channel-ids.ts";
import type {
  InventoryErrorCode,
  ManifestRefusal,
  ProvisionOperationErrorCode,
  TargetRefusal,
} from "./stop-codes.ts";

/** How an organization is hosted: in Grasp's cloud, or on its own premises. */
export const hostingKinds = ["grasp_cloud", "on_prem"] as const;

/** Where Grasp Cloud keeps an organization's data: in the EU, or in no jurisdiction. */
export const jurisdictions = ["eu", "none"] as const;

export const organizationHostingSchema = z.object({
  hosting: z.enum(hostingKinds),
  jurisdiction: z.enum(jurisdictions),
});

export type OrganizationHosting = z.infer<typeof organizationHostingSchema>;

/**
 * Why a client's provisioning hasn't started by itself: it runs on its
 * own premises, which Grasp's cloud doesn't provision (`on_prem`); the
 * deployer's STAGE names no stage, so it has no destination
 * (`no_destination`); its channel has no release yet (`no_release`); or
 * the release it should run, its pin or its channel's, can't start it
 * (`TargetRefusal`), until staff choose another or it's fixed.
 */
export type NotStarted =
  | "on_prem"
  | "no_destination"
  | "no_release"
  | TargetRefusal;

/**
 * Where a client's current run is: the engine's status, `starting` for a
 * run claimed a moment ago that the engine doesn't have yet (its creation
 * is under way), or `gone` for one the engine doesn't have after that
 * (its retention passed, or its creation failed).
 */
export type RunStatus =
  | "starting"
  | "queued"
  | "running"
  | "waiting"
  | "waitingForPause"
  | "paused"
  | "rollingBack"
  | "complete"
  | "errored"
  | "terminated"
  | "gone";

/**
 * What a client's status and its one operation mean together, worked out
 * once (apps/deployer/src/hosting/operation.ts, `operationStateOf`): every
 * view of it reads this, and none works it out again.
 */
export interface OperationState {
  /** Whether it's active: its people use it. */
  live: boolean;
  /**
   * While it's provisioned: a first setup, or one taken back after it was
   * live (`hasBeenLive`); null otherwise.
   */
  setup: "first" | "returning" | null;
  /**
   * Its last change: done, going, or failed, and the last step it
   * finished (null before the first). Null before it has one.
   */
  last: {
    state: "running" | "done" | "failed";
    step: string | null;
  } | null;
}

/** A client's hosting, as its page shows it. */
export interface ClientHostingView {
  clientId: string;
  /** Where it runs, fixed once provisioned (apps/deployer/src/hosting/organization.ts). */
  hosting: OrganizationHosting;
  placement: {
    destinationId: string;
    placedBy: string;
    placedAt: Date;
  } | null;
  /**
   * Where it goes, or is: its placement's destination, else its stage's
   * (`stageDestinationId`); null on a deployer whose STAGE names no stage.
   */
  destinationId: string | null;
  /**
   * What its status and its operation mean together: whether it's live
   * (its later releases and rollbacks run the operation again), being set
   * up or taken back, and how its last change stands.
   */
  state: OperationState;
  /** When staff offboarded it; null while they haven't (apps/deployer/src/hosting/offboarding.ts). */
  offboardedAt: Date | null;
  /** Its provisioning operation (`client_provisions`), if it has one. */
  operation: {
    releaseId: string;
    /** What it ran before its latest release or rollback started; null before its first. */
    previousReleaseId: string | null;
    /** The code it stopped with. */
    error: string | null;
    startedBy: string;
    updatedAt: Date;
  } | null;
  /**
   * The release it should run (apps/deployer/src/rollout/desired.ts): its pin, or
   * its channel's, what provisioning starts it on; null while its channel has
   * none.
   */
  suggestedReleaseId: string | null;
  /**
   * Why its provisioning hasn't started, while it has no operation: no
   * destination to place it in, or no release it may be provisioned with. Null
   * once it has one, or when nothing keeps it.
   */
  notStarted: NotStarted | null;
  /**
   * Its current attempt's status, when its runner is a provisioning attempt;
   * `gone` when its operation runs with no runner at all, as Setup reads it
   * (apps/deployer/src/provision/queries.ts). Null under another kind of runner,
   * or with nothing running.
   */
  run: RunStatus | null;
  /** Whether that attempt is still going, so the page follows it. */
  going: boolean;
}

export const placementErrorCodes = [
  /** The deployer's STAGE names no stage, so it has no destination to place in. */
  "no_destination",
  /**
   * The client's last run was another kind's (provisioning in an account of
   * its own): placing it would take that run's claim, so it could never resume.
   */
  "other_run_held",
  /** Its channel has no release yet: one must be promoted to it first. */
  "no_release",
  /** It runs on its own premises: Grasp's cloud provisions nothing for it. */
  "hosted_on_prem",
] as const;

export type PlacementErrorCode = (typeof placementErrorCodes)[number];

export const provisionErrorCodes = [
  /** The admin has no CLIENT_DOMAIN, so no client can get a hostname. */
  "domain_not_set",
  /** A client of that id exists already. */
  "client_exists",
  /** A run for that client is still going, or another staff member just started or resumed one. */
  "already_running",
  /** The client isn't being provisioned, so there's nothing to do. */
  "not_provisioning",
] as const;

export type ProvisionErrorCode = (typeof provisionErrorCodes)[number];

/** Why placing and provisioning a client was refused: a fixed code staff act on. */
export type PlaceRefusal =
  | PlacementErrorCode
  | InventoryErrorCode
  | ProvisionOperationErrorCode
  | ManifestRefusal
  | Extract<ProvisionErrorCode, "already_running" | "not_provisioning">;

/** Where one line stands. */
export type LineState =
  | "waiting"
  | "doing"
  | "done"
  | "retrying"
  | "failed"
  | "needs_attention";

export interface ProgressLine {
  id: string;
  label: string;
  state: LineState;
  /** What's technical about it, for staff who open its details. */
  details: string[];
}

/** The organization's setting up, as its progress view shows it. */
export interface ProvisioningProgress {
  hosting: "grasp_cloud" | "on_prem";
  /** `<id>.<domain>`; null while the admin has no domain. */
  hostname: string | null;
  /**
   * Whether it's provisioned again after it was live (taken back;
   * apps/deployer/src/hosting/operation.ts, `hasBeenLive`), not set up.
   */
  returning: boolean;
  lines: ProgressLine[];
  /** Where it all stands: still going, live, or waiting on someone. */
  state: "working" | "ready" | "needs_attention" | "waiting";
  /** Why it waits, or needs a look, in a sentence; null while it goes. */
  notice: string | null;
  /** The code it stopped with, for its details. */
  code: string | null;
  startedAt: Date;
  /** When it went live; null until then. */
  readyAt: Date | null;
  admins: string[];
}

/** A bucket a deletion emptied rather than deleted, still in its destination. */
export interface EmptyingBucket {
  physicalName: string;
  /** When its objects have all expired, and deleting again deletes it. */
  emptyBy: Date;
}

/**
 * How many days an offboarded client is kept, stopped, before its
 * resources may be deleted, and until when it may be taken back
 * (apps/deployer/src/hosting/offboarding.ts): what both the deployer
 * counts and the admin says.
 */
export const retentionDays = 90;

/** An offboarded placed client, as Platform's Offboarded page lists it. */
export interface OffboardedClient {
  clientId: string;
  name: string;
  destinationId: string;
  offboardedAt: Date;
  /** When its resources may be deleted, and it can no longer be taken back: `retentionDays` after it was offboarded. */
  deletableFrom: Date;
  /** Whether that time has come, as of the read. */
  deletable: boolean;
  /** Its resources still in its destination, as its inventory records them. */
  remaining: number;
  /** Its resources deleted from its destination: more than none once deleting it began. */
  deleted: number;
  /** Whether it was live before it was offboarded: only then is there anything to take back. */
  wasLive: boolean;
  /**
   * Its buckets a deletion found holding objects and emptied, still
   * recorded in its destination: read from what was audited
   * (`client.empty_bucket`), so a reload says it as the deletion did.
   */
  emptying: EmptyingBucket[];
}

export const offboardingErrorCodes = [
  /** No such client. */
  "client_unknown",
  /** The client isn't placed in a hosting destination: this path doesn't reach it. */
  "not_placed",
  /** Something is working on the client: it's offboarded once that has ended. */
  "client_busy",
  /** Deleting a client that isn't offboarded. */
  "not_offboarded",
  /** Deleting before the retention window from its offboarding is over. */
  "retention_running",
  /** Deleting without staff confirming that no export of the client was made. */
  "export_unconfirmed",
  /** An inventory row, or what the provider has under its name, isn't the client's own. */
  "resource_not_owned",
  /** Its destination isn't one the admin deletes in. */
  "destination_unsupported",
  /** No client domain is set, so its hostname can't be taken out of the router's map. */
  "routing_unconfigured",
  /** The router's map gives its hostname another client: left as it is. */
  "hostname_not_ours",
  /** Taking back a client that was never live: there's nothing to take back. */
  "nothing_deployed",
  /** Taking back a client whose retention is over: its resources may be deleted. */
  "retention_over",
] as const;

export type OffboardingErrorCode = (typeof offboardingErrorCodes)[number];

export const discardErrorCodes = [
  /** There's no such client. */
  "client_unknown",
  /** It isn't being provisioned: it's live or offboarded, which offboarding is for. */
  "not_provisioning",
  /** It's placed in a hosting destination: offboard it instead. */
  "placed",
  /** It has an operation, a resource or a Worker recorded: something of it may exist. */
  "has_resources",
  /** A runner is working on it now. */
  "client_busy",
] as const;

export type DiscardErrorCode = (typeof discardErrorCodes)[number];

/**
 * Why a person needs to look: its automatic resumes haven't got it
 * through (`stuck`), or it stopped for something the admin can't fix by
 * itself (`needs_person`).
 */
export const attentionReasons = ["stuck", "needs_person"] as const;

export type AttentionReason = (typeof attentionReasons)[number];

/** A client needing a person, as Setup and the Platform grid show it. */
export interface NeedsAttention {
  reason: AttentionReason;
  /** The automatic resumes it had when the admin gave up. */
  attempts: number;
  /** The code it stopped with, when it said one. */
  code: string | null;
  at: Date;
}

/** One of a Worker's deployments, as Cloudflare names its versions. */
const deploymentSchema = z.object({
  id: z.string(),
  created_on: z.string(),
  versions: z.array(
    z.object({ version_id: z.string(), percentage: z.number() })
  ),
});

export type WorkerDeployment = z.infer<typeof deploymentSchema>;

/**
 * Where a client's provisioning is, as its page tells staff what to do:
 * - `placing`: recorded, and not yet placed in a hosting destination and
 *   provisioned there: staff do that from its Setup;
 * - `provisioning`: its operation is running
 *   (apps/deployer/src/hosting/operation.ts);
 * - `failed`: its operation stopped, or its attempt is gone, for staff to
 *   fix what it says and start it again, which resumes it;
 * - `active`: done.
 */
export type ProvisioningPhase =
  | "placing"
  | "provisioning"
  | "failed"
  | "active";

/** A client's provisioning, as its page shows it. */
export interface ProvisioningView {
  clientId: string;
  /** `<id>.<domain>`; null while the admin has no domain. */
  hostname: string | null;
  client: {
    name: string;
    /** The release channel it follows (apps/deployer/src/rollout/channels.ts). */
    channel: Channel;
    status: "provisioning" | "active" | "offboarded";
    createdBy: string | null;
    createdAt: Date;
    /** The release promotions leave it on, if it's pinned (apps/deployer/src/rollout/channels.ts). */
    pinnedReleaseId: string | null;
  };
  /** What its status and its operation mean together. */
  state: OperationState;
  /**
   * Why its operation stopped: the last step it finished and the error's
   * code; for an attempt that ended without recording why, `run_<how it
   * ended>` (`run_errored`, `run_terminated`, `run_gone`). Null while it
   * hasn't stopped.
   */
  stopped: { step: string; error: string } | null;
  /**
   * While it's `placing`: why its provisioning hasn't started (no
   * destination, no release), or null when nothing keeps it and staff
   * start it from Hosting. Null in every other phase.
   */
  notStarted: NotStarted | null;
  /**
   * While it's `failed`: whether the admin's own retries gave up and a person
   * needs to look (apps/deployer/src/hosting/attention.ts); null otherwise, and
   * once staff retried it.
   */
  needsAttention: NeedsAttention | null;
  phase: ProvisioningPhase;
}

export type Jurisdiction = (typeof jurisdictions)[number];

/**
 * The operation's phases, in order, each a few of its steps: what a run
 * takes as one step of its own. `preflight` checks and makes its
 * resources (`validated`, `resources`), `snapshot` keeps a restore point
 * of each database about to migrate, `migrate` migrates them, `install`
 * uploads connect and then core, `probe`, `route` and `record` (`done`).
 */
export const operationPhases = [
  "preflight",
  "snapshot",
  "migrate",
  "install",
  "probe",
  "route",
  "record",
] as const;

export type OperationPhase = (typeof operationPhases)[number];

/** What adding an organization answers: the organization, or why it was refused. */
export type CreateResult =
  | { clientId: string; refused: null }
  | { clientId: null; refused: ProvisionErrorCode };

/** What placing and provisioning answers: the attempt it started, or why it was refused. */
export type PlaceResult =
  | { runId: string; refused: null }
  | { runId: null; refused: PlaceRefusal };

/** What a deletion did: resources deleted, and buckets still emptying. */
export interface Deletion {
  deleted: number;
  /** Buckets that held objects: each now expires them, and a later run deletes it. */
  emptying: string[];
}

/** Why taking a client back was refused: as provisioning, or as offboarding. */
export type TakeBackRefusal = PlaceRefusal | OffboardingErrorCode;

/** What taking a client back answers: the provisioning attempt it started, or why it was refused. */
export type TakeBackResult =
  | { runId: string; refused: null }
  | { runId: null; refused: TakeBackRefusal };

/** What offboarding or deleting answers: what it did, or why it was refused. */
export type OffboardResult =
  | { refused: null; deletion: Deletion | null }
  | { refused: OffboardingErrorCode; deletion: null };

/** What discarding answers: done, or why it was refused. */
export interface DiscardResult {
  refused: DiscardErrorCode | null;
}
