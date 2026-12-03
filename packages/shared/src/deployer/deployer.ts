/**
 * The deployer as the admin reaches it: the one way the admin's screens
 * and chat read the deploy pipeline, the shape it will have as its own
 * Worker's interface. Each read takes the staff member's Access token,
 * which the deployer verifies itself; `directory` takes none and only
 * reads. Every answer is plain data: a read that finds nothing says so as
 * null, and one refused says so as a value, never as an error.
 */
import type { TrailEntry } from "../admin/trail.ts";
import type { Change } from "./change.ts";
import type { Channel } from "./channel-ids.ts";
import type {
  ClientHostingView,
  OffboardedClient,
  ProvisioningProgress,
} from "./hosting.ts";
import type {
  ClientSetup,
  GridRow,
  TeamsPackageDownload,
} from "./organizations.ts";
import type { AlertChannelState, PlatformData, Readiness } from "./platform.ts";
import type { ImportFailure, ReleaseSummary, ReleaseView } from "./releases.ts";
import type {
  ChangePreview,
  ChannelProgress,
  ClientDrift,
  ClientDriftState,
  PromotionEvent,
  RevocationCheck,
  RevocationRefusal,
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

/** A read the deployer refused: Access vouches for no staff member by its token. */
export interface ReadRefused {
  refused: "unverified_token";
}

/** The deployer, as the admin reaches it. */
export interface Deployer {
  /** What `query` asks, for the staff member Access token `token` names; refused for a token that doesn't verify. */
  read: <Query extends ReadQuery>(
    token: string,
    query: Query
  ) => Promise<{ answer: ReadAnswer<Query> } | ReadRefused>;
  /** Every organization, as everyone may know it. */
  directory: () => Promise<DirectoryEntry[]>;
}
