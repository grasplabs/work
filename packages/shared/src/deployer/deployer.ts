/**
 * The deployer as the admin reaches it: the one way the admin's screens
 * and chat read and change the deploy pipeline, the shape it will have as
 * its own Worker's interface. Each read and act takes the staff member's
 * Access token, which the deployer verifies itself, and acts as the staff
 * member it names; `directory` takes none and only reads. Every answer is
 * plain data: a read that finds nothing says so as null, and anything
 * refused says so as a value, never as an error.
 */
import { z } from "zod";

import type { TrailEntry } from "../admin/trail.ts";
import type { Change } from "./change.ts";
import type { Channel } from "./channel-ids.ts";
import { placeInputSchema } from "./hosting.ts";
import type {
  ClientHostingView,
  CreateResult,
  DiscardResult,
  OffboardedClient,
  OffboardResult,
  PlaceResult,
  ProvisioningProgress,
} from "./hosting.ts";
import {
  provisionInputSchema,
  sealedSecretInputSchema,
  signInInputSchema,
  staffWindowInputSchema,
  teamsBotInputSchema,
} from "./organizations.ts";
import type {
  ClientSetup,
  GridRow,
  SettingsChange,
  TeamsPackageDownload,
} from "./organizations.ts";
import { alertChannelIds } from "./platform.ts";
import type {
  AlertChannelState,
  PlatformData,
  Readiness,
  TestOutcome,
} from "./platform.ts";
import type { ImportFailure, ReleaseSummary, ReleaseView } from "./releases.ts";
import {
  channelSchema,
  outsideWindowSchema,
  pinSchema,
  promoteSchema,
  resumeSchema,
  retryClientSchema,
  windowSchema,
} from "./rollout.ts";
import type {
  ChangePreview,
  ChannelProgress,
  ClientDrift,
  ClientDriftState,
  PromotionEvent,
  RevocationCheck,
  RevocationRefusal,
  RolloutChange,
} from "./rollout.ts";

/** What its account shows of an active client now, as the deployer reads it. */
export interface DeployedLive {
  drift: ClientDriftState;
  /** Whether it runs the shared secrets in Secrets Store now; null when that can't be told. */
  sharedSecretsCurrent: boolean | null;
}

/** The releases imported, newest first, with the channels each is on and what didn't import. */
export interface ReleaseList {
  releases: ReleaseSummary[];
  /** The newest of the older releases, past the list; null when none. */
  older: ReleaseSummary | null;
  channelsOn: Record<string, Channel[]>;
  failures: ImportFailure[];
}

/** One release: what is in it, its channels' history, and the companies whose core runs it. */
export type ReleaseDetail = ReleaseView & {
  history: PromotionEvent[];
  running: { id: string; name: string }[];
};

/** A client's drift as read from its account just now, and whether it runs the shared secrets. */
export type DriftCheck = ClientDrift & { sharedSecretsCurrent: boolean | null };

/** What staff read of the deploy pipeline, by kind. */
export type ReadQuery =
  | { kind: "grid"; clientId?: string }
  | {
      kind: "live";
      clientIds: string[];
      /** How many clients at once, and how long one may take all told. */
      concurrency: number;
      rowDeadlineMs: number;
    }
  | { kind: "setup"; clientId: string }
  | { kind: "hosting"; clientId: string }
  | { kind: "provisioning"; clientId: string }
  | { kind: "offboarded" }
  | { kind: "teamsPackage"; clientId: string }
  | { kind: "releases" }
  | { kind: "release"; id: string }
  | { kind: "channels" }
  | { kind: "platform" }
  | { kind: "changePreview"; change: Change }
  | { kind: "drift"; clientId: string }
  | { kind: "revocation" }
  | { kind: "alertChannels" }
  | { kind: "readiness" }
  | { kind: "trail"; clientId: string }
  | { kind: "clientIdAvailable"; clientId: string };

/** What each kind of read answers. */
export interface ReadAnswers {
  grid: GridRow[];
  /** By client id; a client whose reads failed or ran out of time, unknown throughout. */
  live: Record<string, DeployedLive>;
  setup: ClientSetup | null;
  hosting: ClientHostingView | null;
  provisioning: ProvisioningProgress | null;
  offboarded: OffboardedClient[];
  teamsPackage: TeamsPackageDownload | null;
  releases: ReleaseList;
  release: ReleaseDetail | null;
  channels: ChannelProgress[];
  platform: PlatformData;
  /** Null for a change that can't be made as asked. */
  changePreview: ChangePreview | null;
  drift: DriftCheck | null;
  revocation: RevocationCheck | RevocationRefusal;
  alertChannels: AlertChannelState[];
  readiness: Readiness;
  trail: TrailEntry[];
  clientIdAvailable: { problem: string | null };
}

/** What a read of `Query` answers. */
export type ReadAnswer<Query extends ReadQuery> = ReadAnswers[Query["kind"]];

/**
 * One organization as everyone may know it: what the admin needs to call
 * its core and name it, never more.
 */
export interface DirectoryEntry {
  id: string;
  name: string;
  status: GridRow["status"];
  /** The generation its core runs, its admin call secret's. */
  generation: number;
}

/** An organization a change names, by its id. */
const organizationCommand = z.object({ clientId: z.string().min(1) });

/** An alert channel a change names. */
const alertCommand = z.object({ channel: z.enum(alertChannelIds) });

/**
 * What staff change in the deploy pipeline, by kind: each command as the
 * page sends it. Where a field is checked by the act rather than here, a
 * refusal of it comes back as its code.
 */
export const actCommandSchemas = {
  /** Adds an organization, and starts its provisioning when nothing keeps it. */
  createOrganization: provisionInputSchema,
  placeAndProvision: placeInputSchema,
  /** Resumes its provisioning at once, its automatic retries counting again. */
  retryProvisioning: organizationCommand,
  /** Unroutes a placed organization at once, deleting nothing. */
  offboard: organizationCommand,
  /** Deletes an offboarded organization's resources, once its retention is over. */
  deleteResources: organizationCommand.extend({ exportConfirmed: z.boolean() }),
  /** Discards an organization that was never placed and has nothing anywhere: its id is free. */
  discard: organizationCommand,
  /** Applies its settings now: a deploy of the release it runs, live at once. */
  applySettings: organizationCommand,
  setSignIn: signInInputSchema,
  /** Opens Grasp's staff window on it for 1 to 7 days, once applied. */
  openStaffWindow: staffWindowInputSchema,
  /** Closes Grasp's staff window on it, once applied. */
  closeStaffWindow: organizationCommand,
  /** Seals a secret of its own, replacing the one it had; nothing reads one back. */
  setSealedSecret: sealedSecretInputSchema,
  /** Sets its Teams bot, or takes it away with null, from its next deploy. */
  setTeamsBot: teamsBotInputSchema,
  /** Rotates its derived secrets; changed false while the last rotation isn't live, or went live too recently. */
  rotateSecrets: organizationCommand,
  promoteRelease: promoteSchema,
  resumeRollout: resumeSchema,
  retryClient: retryClientSchema,
  pinClient: pinSchema,
  setChannel: channelSchema,
  setWindow: windowSchema,
  deployOutsideWindow: outsideWindowSchema,
  switchAlertChannel: alertCommand.extend({ on: z.boolean() }),
  sendTestAlert: alertCommand,
} as const;

type ActSchemas = typeof actCommandSchemas;

/** What staff change in the deploy pipeline: a command of one kind. */
export type ActCommand = {
  [Kind in keyof ActSchemas]: { kind: Kind } & z.output<ActSchemas[Kind]>;
}[keyof ActSchemas];

/** What each kind of act answers: what it did, or why it was refused. */
export interface ActAnswers {
  createOrganization: CreateResult;
  placeAndProvision: PlaceResult;
  retryProvisioning: PlaceResult;
  offboard: OffboardResult;
  deleteResources: OffboardResult;
  discard: DiscardResult;
  applySettings: SettingsChange;
  setSignIn: SettingsChange;
  openStaffWindow: SettingsChange;
  closeStaffWindow: SettingsChange;
  setSealedSecret: SettingsChange;
  setTeamsBot: SettingsChange;
  rotateSecrets: SettingsChange;
  promoteRelease: RolloutChange;
  resumeRollout: RolloutChange;
  retryClient: RolloutChange;
  pinClient: RolloutChange;
  setChannel: RolloutChange;
  setWindow: RolloutChange;
  deployOutsideWindow: RolloutChange;
  switchAlertChannel: null;
  sendTestAlert: TestOutcome;
}

/** What an act of `Command` answers. */
export type ActAnswer<Command extends ActCommand> = ActAnswers[Command["kind"]];

/** A read or act the deployer refused: Access vouches for no staff member by its token. */
export interface TokenRefused {
  refused: "unverified_token";
}

/** The deployer, as the admin reaches it. */
export interface Deployer {
  /** What `query` asks, for the staff member Access token `token` names; refused for a token that doesn't verify. */
  read: <Query extends ReadQuery>(
    token: string,
    query: Query
  ) => Promise<{ answer: ReadAnswer<Query> } | TokenRefused>;
  /** Does `command`, as the staff member Access token `token` names; refused for a token that doesn't verify. */
  act: <Command extends ActCommand>(
    token: string,
    command: Command
  ) => Promise<{ answer: ActAnswer<Command> } | TokenRefused>;
  /** Every organization, as everyone may know it. */
  directory: () => Promise<DirectoryEntry[]>;
}
