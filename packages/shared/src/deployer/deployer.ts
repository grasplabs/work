/**
 * The deployer as the admin reaches it: the one way the admin's screens
 * and chat read and change the deploy pipeline, the interface of the
 * deployer Worker's `Deployer` entrypoint, which the admin binds. Each
 * read and act takes the staff member's Access token, which the deployer
 * verifies itself, and acts as the staff member it names; `directory`
 * takes none and only reads, and `notify` takes none and only tells
 * staff's open pages a topic. Every answer is plain data, as a service
 * binding carries it: a read that finds nothing says so as null, and
 * anything refused says so as a value, never as an error.
 */
import { z } from "zod";

import { mailCapSchema } from "../mail-limits.ts";
import type { MailLimits } from "../mail-limits.ts";
import { releaseIdSchema } from "../release-id.ts";
import { changeSchema } from "./change.ts";
import type { Channel } from "./channel-ids.ts";
import { clientIdSchema, organizationSchema } from "./client-id.ts";
import type {
  ClientHostingView,
  CreateResult,
  DiscardResult,
  OffboardedClient,
  OffboardResult,
  PlaceResult,
  ProvisioningProgress,
  TakeBackResult,
} from "./hosting.ts";
import { monitoringPeriods } from "./monitoring.ts";
import type { MonitoringRead } from "./monitoring.ts";
import {
  provisionInputSchema,
  sealedSecretInputSchema,
  signInInputSchema,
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

/** Nothing but its kind. */
const noFields = z.object({});

/**
 * What staff read of the deploy pipeline, by kind: each query's fields'
 * schema, which the deployer reads a query by before it answers.
 */
export const readQuerySchemas = {
  /** Every organization's row, or the one `clientId` names. */
  grid: z.object({ clientId: clientIdSchema.optional() }),
  live: z.object({
    clientIds: z.array(clientIdSchema),
    /** How many clients at once, and how long one may take all told. */
    concurrency: z.int().positive(),
    rowDeadlineMs: z.int().positive(),
  }),
  setup: organizationSchema,
  hosting: organizationSchema,
  provisioning: organizationSchema,
  offboarded: noFields,
  teamsPackage: organizationSchema,
  releases: noFields,
  release: z.object({ id: releaseIdSchema }),
  channels: noFields,
  platform: noFields,
  changePreview: z.object({ change: changeSchema }),
  drift: organizationSchema,
  revocation: noFields,
  alertChannels: noFields,
  readiness: noFields,
  /** When staff added it, as the audit log recorded it. */
  added: organizationSchema,
  /** Its mail: its daily limit, whether it is stopped, and today's count. */
  mail: organizationSchema,
  /** Its resources on Cloudflare over a period, from Cloudflare's analytics. */
  monitoring: organizationSchema.extend({ period: z.enum(monitoringPeriods) }),
  /** Any id as staff typed it: its answer says what's wrong with it. */
  clientIdAvailable: z.object({ clientId: z.string().max(100) }),
} as const;

type ReadSchemas = typeof readQuerySchemas;

/** The fields `Schema` gives back: none for a kind that has none. */
type FieldsOf<Schema extends z.ZodObject> = keyof Schema["shape"] extends never
  ? object
  : z.output<Schema>;

/** What staff read of the deploy pipeline: a query of one kind. */
export type ReadQuery = {
  [Kind in keyof ReadSchemas]: { kind: Kind } & FieldsOf<ReadSchemas[Kind]>;
}[keyof ReadSchemas];

/** What each kind of read answers. */
export interface ReadAnswers {
  grid: GridRow[];
  /** By client id; a client whose reads failed or ran out of time, unknown throughout. */
  live: Record<string, DeployedLive>;
  setup: ClientSetup | null;
  /** Null for no such client. */
  mail: MailLimits | null;
  /** Null for no such client, or one with nothing deployed. */
  monitoring: MonitoringRead | null;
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
  /** Epoch milliseconds; null for an organization the audit log has no adding of. */
  added: number | null;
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
  /** Provisions it, on the release it should run, in its stage's destination. */
  placeAndProvision: organizationSchema,
  /** Resumes its provisioning at once, its automatic retries counting again. */
  retryProvisioning: organizationSchema,
  /** Stops a placed organization and unroutes it at once, deleting nothing. */
  offboard: organizationSchema,
  /** Takes an offboarded organization back, while its retention runs: its release runs again. */
  takeBack: organizationSchema,
  /** Deletes an offboarded organization's resources, once its retention is over. */
  deleteResources: organizationSchema.extend({ exportConfirmed: z.boolean() }),
  /** Discards an organization that was never placed and has nothing anywhere: its id is free. */
  discard: organizationSchema,
  /** Applies its settings now: a deploy of the release it runs, live at once. */
  applySettings: organizationSchema,
  setSignIn: signInInputSchema,
  /** Seals a secret of its own, replacing the one it had; nothing reads one back. */
  setSealedSecret: sealedSecretInputSchema,
  /** Sets its Teams bot, or takes it away with null, from its next deploy. */
  setTeamsBot: teamsBotInputSchema,
  /** Rotates its derived secrets; changed false while the last rotation isn't live, or went live too recently. */
  rotateSecrets: organizationSchema,
  /** Sets the most mail it sends in a day (UTC), at once. */
  setMailCap: organizationSchema.extend({ cap: mailCapSchema }),
  /** Stops its mail, or starts it again, at once. */
  setMailStopped: organizationSchema.extend({ stopped: z.boolean() }),
  promoteRelease: promoteSchema,
  resumeRollout: resumeSchema,
  /** Retries its failed deploy. */
  retryClient: organizationSchema,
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
  [Kind in keyof ActSchemas]: { kind: Kind } & FieldsOf<ActSchemas[Kind]>;
}[keyof ActSchemas];

/** What each kind of act answers: what it did, or why it was refused. */
export interface ActAnswers {
  createOrganization: CreateResult;
  placeAndProvision: PlaceResult;
  retryProvisioning: PlaceResult;
  offboard: OffboardResult;
  takeBack: TakeBackResult;
  deleteResources: OffboardResult;
  discard: DiscardResult;
  applySettings: SettingsChange;
  setSignIn: SettingsChange;
  setSealedSecret: SettingsChange;
  setTeamsBot: SettingsChange;
  rotateSecrets: SettingsChange;
  setMailCap: SettingsChange;
  setMailStopped: SettingsChange;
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

/**
 * A read the deployer refused: Access vouches for no staff member by its
 * token, or the query is of no kind it answers, or not as that kind's are.
 */
export interface ReadRefused {
  refused: "unverified_token" | "invalid_query";
}

/**
 * An act the deployer refused, doing nothing: Access vouches for no staff
 * member by its token, or the command is of no kind it does, or not as
 * that kind's are.
 */
export interface ActRefused {
  refused: "unverified_token" | "invalid_command";
}

/** The deployer, as the admin reaches it. */
export interface Deployer {
  /** What `query` asks, for the staff member Access token `token` names; refused for a token that doesn't verify, or a query it can't read. */
  read: <Query extends ReadQuery>(
    token: string,
    query: Query
  ) => Promise<{ answer: ReadAnswer<Query> } | ReadRefused>;
  /** Does `command`, as the staff member Access token `token` names; refused for a token that doesn't verify, or a command it can't read. */
  act: <Command extends ActCommand>(
    token: string,
    command: Command
  ) => Promise<{ answer: ActAnswer<Command> } | ActRefused>;
  /** Every organization, as everyone may know it. */
  directory: () => Promise<DirectoryEntry[]>;
  /**
   * Tells staff's open pages that organization `clientId` changed, or
   * with null the platform: for the admin's own writes.
   */
  notify: (clientId: string | null) => Promise<void>;
}
