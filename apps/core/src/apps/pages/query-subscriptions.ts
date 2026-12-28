import { appErrors } from "@grasp-os/shared/apps";
import { dependencyErrors } from "@grasp-os/shared/dependencies";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { isExpectedError } from "@grasp-os/shared/errors";
import { waitedCallWallMs } from "@grasp-os/shared/function-limits";
import type { FunctionResult } from "@grasp-os/shared/functions";
import { storeIdSchema } from "@grasp-os/shared/ids";
import type { AppId, StoreId } from "@grasp-os/shared/ids";
import { outOfForce } from "@grasp-os/shared/in-force";
import { canonicalJson, canonicalText, isRecord } from "@grasp-os/shared/json";
import type { Json } from "@grasp-os/shared/json";
import { errorFields, log } from "@grasp-os/shared/log";
import {
  jsonBytes,
  querySubscriptionLimits,
  pageErrors,
  pageLimits,
} from "@grasp-os/shared/pages";
import type { QuerySnapshotPush } from "@grasp-os/shared/pages";
import type { Identity } from "@grasp-os/shared/rpc";

import { storeToldSchema, storeWatchUrl } from "../../data-stores/watches.ts";
import { appObject, inJurisdiction } from "../../platform/durable-objects.ts";
import type { SessionCheck } from "../../rpc/session-check.ts";
import { Subscription } from "../../rpc/subscription.ts";
import { followObject } from "../../rpc/upstream.ts";
import { functionRoles } from "../access.ts";
import type { FunctionRoles } from "../access.ts";
import { usableApp } from "../apps.ts";
import { callDraftOn } from "../drafts/runs.ts";
import { appFollowUrl, appToldSchema } from "../followers.ts";
import type { AppTold } from "../followers.ts";
import { admittedFrom, readCall } from "../functions/call-admission.ts";
import type { AdmittedCall } from "../functions/call-admission.ts";
import {
  callsDecisionQuery,
  callsWorkflowQuery,
  evaluateAppQuery,
  refusalOf,
} from "../functions/functions.ts";
import type { Commit, EvaluatedQuery } from "../functions/functions.ts";
import { checkDelivery, runKey } from "./delivery.ts";
import type { FrameBuild, FrameRun } from "./delivery.ts";

// Live queries (spec 11): what one page's connection to core (one browser
// tab) follows of its Apps' public queries, kept fresh by core. A page
// asks to follow a query (`watchQuery`); core reads it as the person and
// pushes the result; the App's store tells core of every write that
// changed a table the query read (data-stores/watches.ts), and core reads it
// again and pushes the new result. The page never asks again, and no
// App code subscribes or broadcasts.
// A paginated list (`usePaginatedQuery`) follows each of its pages the
// same way, as a query of its own: a page's request carries its cursor
// and, once a page follows it, the cursor it ends at, so it keeps its
// bounds as records move in and out (data-stores/queries.ts, `readPage`), and
// a write re-reads and pushes only the pages whose answer changed.
//
// Who a connection reads for, and how, is its `LiveReads`: a page's are
// the person behind its session, the App's current release and its
// data store (`pageReads`); an App test principal's are the
// fixture's, on the test's own store (apps/versions/test-host.ts). Everything
// else here (ordering, gathering, watching, the gate before each push, the
// bounds and releasing) is the same for both: a test follows a query through
// exactly what a page follows it through.
//
// Delivery (spec 11.3): a query is read, then watched with the generation
// of each table it read, compared on the spot with the store's own, so a
// write between the read and the watch is never missed, and its result
// pushed while the watch opens; a change is read again at once, and the
// changes that come while that read runs are read once for all of them;
// each subscription's pushes are numbered, the page dropping any older
// than what it shows. Threat model, and how each is closed:
//
// - A snapshot reaches someone who lost access: every read runs as the
//   person behind the connection's session now (`check`), through the
//   App's role check and the release's own authorization, inside the
//   build's trust check (`evaluatePage`), and every push of data is made
//   only after the connection's access check (the person's role and the
//   build's trust, read again once a read is done, by a look begun after
//   it ended). A page's look at its access is what a call of the App is
//   admitted on, read in one round trip (apps/functions/call-admission.ts); a
//   read is admitted only on a look begun after it was asked for, never on one
//   begun before, which decides pushes only. One look serves every query
//   of an App that asked before it began (`#look`), so a write that a
//   page's queries all read again costs fewer looks than two a query: a
//   read let in by another query's look, a push by a look another query's
//   read took once it, too, was done. A refusal of either is pushed as the
//   subscription's last result, which carries no data and makes the
//   page drop what it holds, and the subscription ends: its readers are
//   let go of before anything is awaited, so nothing that waited to be
//   pushed goes out after the refusal.
// - A snapshot stays on screen after access is lost, because nothing
//   commits to what it read (spec 11.4): every write that can take a role
//   in an App away, or its data from code (its release revoked), tells
//   the App's object once it committed (permissions/access-revocations.ts), and
//   the object tells every connection of those people that follows the App
//   (`#follow`), on every tab and isolate. The connection reads the session
//   again now (`forget`), then passes each of the App's queries through the
//   gate: a refusal ends it as above, clearing the page; roles that changed
//   read it again. No periodic recheck. How each way this can fail is closed:
//   - An event that names someone else, arrives twice or late, or that
//     anyone forged closes nothing: it only makes the connection look,
//     and its own session and the database decide. Only core reaches an
//     App's object, and the person a connection follows for is its
//     session's, never the page's word.
//   - An event missed while the object restarted: its sockets close with
//     it, and each connection opens its socket again and looks once as
//     it opens, at every kind of event, so an event sent in between is
//     found by that look. A connection the object won't take stops its
//     queries of the App, as when its store can't be watched.
//   - A query followed just before the event lands, or right after it on
//     a session read before it: nothing of the App is read on a
//     connection until it follows the App's revocations, and then the
//     session is read again, so a read either sees the change or is
//     followed when the event arrives.
// - A snapshot stays on screen after the store's rules narrow (a release
//   that tightens a table's access mode or row rules is made current,
//   for a workflow store too, which other people may read): no record is
//   written, but applying the change moves the generation of every table
//   whose rules changed (data-stores/host.ts, `#applyIn`), so every query that
//   read one is read again, under the new rules, and drops the rows it no
//   longer may see.
// - A subscription outlives its session or the App's version: a session
//   that ended refuses the read (`check`) and ends it; every read is of
//   the App's current release, by the function's name
//   (apps/functions/functions.ts, `publicFunctionOf`), so a page open across a
//   publish reads the new code, and one whose function is gone is refused,
//   which ends it.
// - Results cross people or builds: a connection is one session's, and
//   one read is shared only by subscriptions of the same App, build,
//   person and canonical request on it; the build is the one the
//   subscribing frame's own mark names, never another frame's.
// - A push tells of a write the person can't see (a row their rules
//   hide): a read again whose result is the one shown, by the digest of
//   its canonical JSON, under the same roles, pushes nothing (`#publish`).
// - A snapshot can't be kept fresh: a query is watched over a socket to
//   its store that hibernates with it (data-stores/watches.ts), which core
//   opens again whenever it closes (a reset, a deploy: rpc/upstream.ts), from
//   what the query last read, so a write made meanwhile is told as it opens.
//   When the store won't take the watch (discarded, at its bound) nothing
//   more is pushed, and core lets go of the page's callbacks, which tells
//   the page to follow again, from a fresh read, later.
// - A page's save answered before the page shows it, so what was there
//   before shows once more after the page awaited it: core answers a
//   frame's mutation only once every query of the App that frame follows
//   that read a table its commit changed took a push of a read at or
//   past the commit, or read the same (`settled`), as Convex's client
//   resolves a mutation only once its query set is past the commit. The
//   page's taking is its callback's answer, which the page gives once its
//   frame holds the push. A query idle with a read older than the commit
//   is read again at once, whether or not the store told of it yet. Never
//   a wait of its own: a query closed, released, failed or deferred
//   (waiting for budget, after torn reads, behind the connection's
//   bound) holds nothing up, and its next push shows the change as any
//   other's does; a lost connection closes every query of it.
// - Ordering and staleness after a reconnect: a new subscription starts
//   from a fresh read; the page orders pushes by subscription and
//   revision, so an older connection's late push is dropped.
// - Fan-out cost: a connection follows at most `perConnection` queries
//   (`page.too_many_queries`), the pages of one paginated list counting
//   as one, and at most `perPerson` subscriptions in all, every page
//   counted; a person follows `perPerson` of one App's store, held by
//   the store. So one list holds up to about `perPerson` pages, each kept
//   near its size by splitting (data-stores/queries.ts, `readPage`). Reads a
//   write causes are charged to the person's `liveReads` budget of the App,
//   held by the App's object across tabs; past it a read waits and gathers every
//   change meanwhile; each page a paginated list follows is one live query,
//   charged as one. A connection runs `concurrentReads` reads at once, the rest
//   queued, each gathering its query's changes while it waits. A query is never
//   read twice at once.
// - Memory: what waits to be pushed is at most one replacement per
//   subscription and `unsentBytes` for the whole connection; past that,
//   results in between are dropped, and the subscription gets the latest
//   once the page takes what it has. A result is kept only until every
//   subscription has it: a later subscriber gets a fresh read.

/**
 * Most mutations whose answers wait for one connection's queries at once
 * (`settled`): as many as a person's pages of an App may ask in a burst
 * (`pageLimits.requests`). Past it an answer goes at once, so a page that
 * takes no pushes can't make core hold its answers without bound.
 */
const maxWaitingSaves = pageLimits.requests.burst;

/**
 * How long one look at the person's role and the build's trust clears
 * pushes of an App's data on a connection (`#gate`).
 */
const accessCacheMs = 1000;

/**
 * One look at the person's access to an App's build on a connection
 * (`#look`), kept as the latest for `accessCacheMs`.
 */
interface AccessLook<By> {
  /** The reading of the session it was taken for. */
  readonly by: By;
  readonly until: number;
  /**
   * Where it stands among the connection's looks, counted as each begins
   * (`QuerySubscriptions.#looksBegun`): it answers for whatever asked
   * while fewer had begun.
   */
  readonly begun: number;
  readonly access: Promise<Access>;
}

/**
 * How many reads of a live query in a row may find their reads torn by
 * writes landing while they read (`query.concurrent_change`) before core
 * lets go of it. Each is read again after a wait that doubles with every
 * torn read (`tornReadWaitMs`), so a writer making one write after
 * another, each landing while the last read was under way, is waited out
 * rather than dropped; only writes that keep landing past that let go of
 * the query, which the page then follows again.
 */
export const maxTornReads = 5;

/**
 * How long core waits for a page to take a subscription's last result (a
 * refusal) before it lets go of the page's callback anyway.
 */
const finalPushMs = 10_000;

/**
 * Refusals that end a subscription: the person, the session or the build
 * lost access, or the reference no longer names the App's current
 * version. Pushed as the last result; reading again would only repeat
 * them.
 */
const endsSubscription = (code: string): boolean =>
  code.startsWith("auth.") ||
  code.startsWith("version.") ||
  outOfForce(code) ||
  code === "role.forbidden" ||
  code === "app.not_found" ||
  code === "app.unreadable" ||
  code === "app.not_running" ||
  code === "page.unreviewed";

/** A result as a push carries it: `{ ok, value }` or `{ ok, error }`. */
type Result = FunctionResult;

/** A push made, and its size. */
interface Snapshot {
  readonly push: QuerySnapshotPush;
  readonly bytes: number;
  /** The roles it was read under (`rolesOf`): it goes out under those only. */
  readonly roles: string;
  /**
   * Where it stands among its evaluation's pushes (`Evaluation.revision`):
   * what each subscription is sent by, whatever revision the push names.
   */
  readonly seq: number;
}

/**
 * What a push showed, without the result itself, which a connection
 * needn't hold once every subscription has it: what a read again is
 * compared with, and numbered as when it found the same.
 */
interface Shown {
  readonly roles: string;
  readonly seq: number;
  /** The SHA-256 of the result read's canonical JSON (`digestOf`). */
  readonly digest: string;
}

/**
 * The roles someone reads an App's tables with (`functionRoles`), and the
 * teams a table's row rules read, as a key: what decides which records a
 * read sees, so a result read under one is never pushed under another.
 */
const rolesKey = ({ appMember, appBuilder, teams }: FunctionRoles): string =>
  canonicalJson({ appMember, appBuilder, teams: teams.toSorted() });

/** `rolesKey` of what `by` reads App `app`'s tables with, read now. */
const rolesOf = async (
  env: Env,
  by: Identity,
  app: AppId
): Promise<string | undefined> => {
  try {
    return rolesKey(await functionRoles(env, by, app));
  } catch (error) {
    // No answer (the database away for a moment): thrown, so the gate
    // refuses as one to try again, never as though the role were gone.
    if (!isExpectedError(error)) {
      throw error;
    }
    // No role in the App any more: no roles to push under.
    return undefined;
  }
};

/**
 * Where a subscription's pushes go: a page's callback, or an App test's
 * (apps/versions/test-host.ts). Each `dup` is a hold of its own; disposing
 * the last tells the subscriber core let go of it, so it follows again.
 */
export interface SnapshotCallback {
  (push: QuerySnapshotPush): unknown;
  dup: () => SnapshotCallback;
  [Symbol.dispose]: () => void;
}

/** One page's subscription to a query. */
interface Listener {
  readonly toPage: SnapshotCallback;
  /** The list it counts toward (`listKeyOf`). */
  readonly list: string;
  /** The latest of its evaluation's pushes sent to it (`Snapshot.seq`). */
  sent: number;
  /**
   * The latest of them the page took: its callback answered, which the
   * page does once its frame holds the push (apps/web page-host.ts).
   */
  taken: number;
  inFlight: boolean;
  /** The one result waiting while one is in flight. */
  pending: Snapshot | undefined;
  /** Dropped results past the connection's bound: owed the latest. */
  behind: boolean;
  /**
   * The size of the result dropped for it past the bound: it is read
   * again only once that much fits.
   */
  behindBytes: number;
  released: boolean;
  /** Told once it is let go of, however that happens. */
  readonly ended: (() => void) | undefined;
  /**
   * The frame that follows it (frame-rpc.ts), whose own mutations wait
   * for it (`settled`).
   */
  readonly holder: object | undefined;
}

/** One query read for the subscriptions that share it. */
interface Evaluation {
  readonly key: string;
  readonly app: AppId;
  readonly build: FrameRun | undefined;
  readonly request: string;
  readonly listeners: Set<Listener>;
  /** How many pushes it made: each push's `Snapshot.seq` and revision. */
  revision: number;
  /**
   * What its latest push showed: a read again that finds the same result
   * under the same roles only offers it again, to subscriptions that
   * haven't had it yet, never pushing it twice.
   */
  shown: Shown | undefined;
  /** The latest result, while a subscription still needs it. */
  latest: Snapshot | undefined;
  /** Its watch in the store, once made (`#keepWatched`). */
  watch: StoreWatch | undefined;
  /** Its wait after torn reads (`#changed`), or for budget. */
  timer: ReturnType<typeof setTimeout> | undefined;
  /**
   * How many looks at access the connection had begun when its latest
   * read was asked for (`#enqueue`): it is admitted only on a later one.
   */
  asked: number;
  /** Waiting in the connection's queue, or being read. */
  queued: boolean;
  running: boolean;
  /** Changed again while it was queued or read. */
  dirty: boolean;
  /**
   * The generation of each table its latest read saw, once it has read,
   * kept once it ended (`#missedWhatWasTold`, `#storeTold`, `#holdsUp`).
   */
  seen: Readonly<Record<string, number>> | undefined;
  /**
   * What the store told of while it was read: the newest generation of
   * each table, `Infinity` for one it named none of.
   */
  readonly toldMeanwhile: Map<string, number>;
  /** Its next read is one a write caused, charged to the person's budget. */
  charged: boolean;
  /**
   * Whether it is a workflow reference's query, read again when the
   * person's runs of the App change (`#runsChanged`): it reads no store.
   */
  readonly followsRuns: boolean;
  /**
   * Whether it is a workflow reference's decision query, read again when
   * a decision of the App's runs changes (`#decisionsChanged`).
   */
  readonly followsDecisions: boolean;
  /** How long it waited for budget last, to wait longer next time. */
  budgetWaitMs: number;
  /** Reads in a row that writes tore (`maxTornReads`). */
  torn: number;
  /**
   * The refused uses its reads kept as evidence (apps/functions/functions.ts,
   * `refusalsKept`): each once however often a write reads it again, and
   * one a read meets for the first time (a flag a write set, a role the
   * person lost) as it does.
   */
  readonly refusalsKept: Set<string>;
  closed: boolean;
  /** The roles its latest result was read under (`rolesOf`). */
  roles?: string;
  /** Whether its latest read offered its result (`#publish`). */
  published: boolean;
}

/**
 * A page's mutation whose answer waits for the connection's queries
 * (`QuerySubscriptions.settled`): its App, what its commit moved, and,
 * for each query that read a table it changed, the push
 * (`Snapshot.seq`) that first showed a read of it at or past the commit.
 */
interface Settling {
  readonly app: AppId;
  readonly commit: Commit;
  /** The frame that made the mutation (`Listener.holder`). */
  readonly holder: object;
  readonly included: Map<Evaluation, number>;
  readonly settle: () => void;
}

/**
 * A query's watch in its store: a socket to the store's object
 * (data-stores/watches.ts), held by `following` once open, which a socket
 * opened again opens from `readSet`, what the query last read.
 */
interface StoreWatch {
  readonly storeId: StoreId;
  /** The tables `readSet` names, as a key: another set opens another socket. */
  readonly tables: string;
  readSet: Record<string, number>;
  following: Disposable | undefined;
}

/**
 * The most a query's watch holds of the store's tellings waiting to be
 * taken, in UTF-16 code units: each names at most `storeMaxTables` tables,
 * a few kilobytes; past it the socket opens again and is told once.
 */
const maxQueuedTellings = 64 * 1024;

/**
 * This connection's following of an App's object (apps/followers.ts): its
 * socket, once open, and the wait for it to be open, or to fail to,
 * which every read of the App waits for first: a socket closed and opening
 * again waits anew.
 */
interface Following {
  socket: Disposable | undefined;
  ready: Promise<unknown>;
  /** Whether its socket is open now: a read of the App starts only then. */
  open: boolean;
  /** Its wait for the socket to open (`appFollowWaitMs`), while it waits. */
  waiting: ReturnType<typeof setTimeout> | undefined;
}

/**
 * How long a connection waits for its socket to an App's object to open
 * (again) before it gives up and lets go of the App's queries and
 * callbacks, which their pages follow again later: as long as the longest
 * pause between two tries to open it (rpc/upstream.ts), so an object that is
 * away for good never leaves a page waiting on it.
 */
export const appFollowWaitMs = 15_000;

/**
 * The most a connection holds of an App's object's tellings waiting to be
 * taken, in UTF-16 code units: each a few dozen.
 */
const maxQueuedAppTellings = 16 * 1024;

/**
 * What the connection's look at someone's access to an App says, before
 * each push of data: open, no role in the App (for a draft's, none that
 * builds it), or the build refused (`revoked`, `blocked`, `unreviewed`:
 * delivery.ts `deliveryOf`); the roles
 * they read its tables with (`rolesKey`), none once they have none; and,
 * for a page's release, the call the look admitted
 * (apps/functions/call-admission.ts), which a read the look lets in runs as.
 */
export interface Access {
  readonly access: "open" | "role" | "revoked" | "blocked" | "unreviewed";
  readonly roles: string | undefined;
  readonly admitted?: AdmittedCall;
}

/** Whoever a connection's live queries are read for, by `userId`. */
export interface Reader {
  readonly userId: string;
}

/** What one read of a live query answered, and the store state it read. */
export interface LiveRead {
  readonly result: Result;
  readonly reads: EvaluatedQuery["reads"];
}

/**
 * Who one connection's live queries are read for, and how they are read
 * (see the header).
 */
export interface LiveReads<By extends Reader> {
  /**
   * Who reads, now: throws once nobody may (the session ended). The same
   * object for as long as one reading holds, which the gate's cache is
   * keyed by.
   */
  check: () => Promise<By>;
  /**
   * The look at `by`'s access to App `app` before each push of data, in
   * one round trip: a failure nobody expected (the database away for a
   * moment) is thrown, never answered as a lost role.
   */
  access: (by: By, app: AppId, build: FrameRun | undefined) => Promise<Access>;
  /**
   * Whether a read a write caused may run now, within `by`'s budget of
   * live reads.
   */
  admit: (by: By, app: AppId) => Promise<boolean>;
  /**
   * Whether the connection follows each App's revocations (`#follow`):
   * a page's do, for the person behind its session; a test's fixtures
   * hold no role a write could take away.
   */
  readonly revocable: boolean;
  /** Drops the latest reading of who reads, so `check` reads now. */
  forget: () => void;
  /**
   * Whether `by`'s access is read again before every push, by a look
   * begun after the push was asked for, never one kept for
   * `accessCacheMs`: a guest's (organization/guest-access.ts), whose App closes
   * to them the moment it gains a source (apps/access.ts). None: kept.
   */
  readonly uncached?: (by: By) => boolean;
  /**
   * Reads the query `request` names as `by`, as `build`, by
   * `deadline`; a throw is a refusal that ends the subscription.
   * `refusalsKept` holds the refused uses the subscription kept already,
   * each kept once a subscription (apps/functions/functions.ts,
   * `refusalsKept`). `looked` is the gate's look that let it in, begun after
   * the read was asked for: what the read is admitted on.
   */
  evaluate: (
    by: By,
    app: AppId,
    build: FrameRun | undefined,
    request: string,
    deadline: number,
    refusalsKept: Set<string>,
    looked: Access
  ) => Promise<LiveRead>;
}

/**
 * Whether `by` has a role in `app` now, for a live query's gate before
 * each push of a draft's preview, and the Apps a person may open
 * (rpc.ts): false when refused, while a failure nobody expected (the
 * database away for a moment) is thrown, so the gate refuses as one to
 * try again, never as a lost role, which would sign the page out of the
 * App. `by` is the gate's own reading of the session, and the gate keeps
 * the answer for a second.
 */
export const hasRoleNow = async (
  env: Env,
  by: Identity,
  app: AppId,
  role: "user" | "builder"
): Promise<boolean> => {
  try {
    await usableApp(env, by, app, role);
    return true;
  } catch (error) {
    if (isExpectedError(error)) {
      return false;
    }
    throw error;
  }
};

/**
 * A page's look at `by`'s access to the current release of App `app`, as
 * `build`, in one round trip: what a call of it is admitted on
 * (apps/functions/call-admission.ts `readCall`), decided as the gate always
 * did: their role in the App first (`admittedFrom`'s refusals: no role), then
 * the build's delivery, a refusal recorded as the push's (`checkDelivery`).
 */
const releaseAccess = async (
  env: Env,
  by: Identity,
  app: AppId,
  build: FrameBuild | undefined
): Promise<Access> => {
  let admitted: AdmittedCall;
  try {
    admitted = await admittedFrom(
      env,
      by,
      await readCall(env, by.userId, app, build)
    );
  } catch (error) {
    if (!isExpectedError(error)) {
      throw error;
    }
    return { access: "role", roles: undefined };
  }
  const access = await checkDelivery(
    env,
    by,
    app,
    build,
    { operation: "watchQuery", stage: "push" },
    Promise.resolve(admitted.standing)
  );
  return { access, roles: rolesKey(admitted.roles), admitted };
};

/**
 * A page's look at `by`'s access to the draft of App `app` its preview
 * shows: a draft's preview is its builder's alone, and reaches none of
 * the App's data, so nothing else is read for it.
 */
const draftAccess = async (
  env: Env,
  by: Identity,
  app: AppId
): Promise<Access> => {
  const [builds, roles] = await Promise.all([
    hasRoleNow(env, by, app, "builder"),
    rolesOf(env, by, app),
  ]);
  return { access: builds ? "open" : "role", roles };
};

/**
 * What a page's live query reads, as its frame runs it (delivery.ts):
 * the App's draft on its preview's test store (apps/drafts/runs.ts), or the
 * App's current release, admitted on the gate's look that let the read in
 * (`looked`), whose role check and build's trust check it passed; the
 * gate decides the push on a look begun once the read is done.
 */
const evaluatePage = async (
  env: Env,
  by: Identity,
  app: AppId,
  run: FrameRun | undefined,
  request: string,
  deadline: number,
  refusalsKept: Set<string>,
  looked: Access
): Promise<EvaluatedQuery> => {
  if (run?.kind === "draft") {
    let reads: EvaluatedQuery["reads"];
    const answer = await callDraftOn(env, by, app, request, {
      deadline,
      kind: "query",
      origin: "page",
      observeReads: (storeId, readSet) => {
        reads = { storeId: storeIdSchema.parse(storeId), readSet };
      },
    });
    return { answer, reads };
  }
  const { admitted } = looked;
  if (admitted === undefined) {
    throw new Error("A read of a release was let in without its admission");
  }
  return await evaluateAppQuery(
    env,
    by,
    { admitted },
    request,
    deadline,
    refusalsKept
  );
};

/**
 * A page's live reads: as the person behind the connection's session
 * (`check`), their access looked at before each push (`releaseAccess`,
 * `draftAccess`), read from what the frame runs on
 * (`evaluatePage`), and charged to the person's live reads of the App.
 */
export const pageReads = (
  env: Env,
  check: SessionCheck
): LiveReads<Identity> => ({
  check,
  access: async (by, app, run) =>
    run?.kind === "draft"
      ? await draftAccess(env, by, app)
      : await releaseAccess(env, by, app, run?.build),
  // A guest's access is read before every push (GRA-2235).
  uncached: (by) => by.guest === true,
  admit: async (by, app) => await appObject(env, app).admitLiveRead(by.userId),
  revocable: true,
  forget: () => {
    check.forget?.();
  },
  evaluate: async (by, app, build, request, deadline, refusalsKept, looked) => {
    const { answer, reads } = await evaluatePage(
      env,
      by,
      app,
      build,
      request,
      deadline,
      refusalsKept,
      looked
    );
    return { result: answer.result, reads };
  },
});

/** A store's object, for its watches. */
const storeOf = (env: Env, storeId: StoreId) =>
  inJurisdiction(env, env.DATA_STORES).getByName(storeId);

/**
 * The key two subscriptions share a read by: the App, the build, the
 * person and the canonical call. A request that isn't JSON is keyed by
 * its text; its read refuses it.
 */
const keyOf = (
  app: AppId,
  build: FrameRun | undefined,
  userId: string,
  request: string
): string => {
  let call = request;
  try {
    // SAFETY: what `JSON.parse` answers is JSON.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    call = canonicalJson(JSON.parse(request) as Json);
  } catch {
    // Keyed by its text.
  }
  return canonicalJson([app, runKey(build), userId, call]);
};

/**
 * What a subscription counts toward the queries a connection follows:
 * its key (`keyOf`) without its arguments' `pagination`, so the pages of
 * one paginated list are one query.
 */
const listKeyOf = (
  app: AppId,
  build: FrameRun | undefined,
  userId: string,
  request: string
): string => {
  let call: unknown = request;
  try {
    const parsed: unknown = JSON.parse(request);
    if (isRecord(parsed) && isRecord(parsed.args)) {
      const { pagination: _pagination, ...args } = parsed.args;
      call = { ...parsed, args };
    }
  } catch {
    // Keyed by its text, as `keyOf` keys it.
  }
  return keyOf(app, build, userId, JSON.stringify(call));
};

/** A refusal as a push carries it. */
const refusalResult = (error: unknown): Result => ({
  ok: false,
  error: refusalOf(error, crypto.randomUUID()),
});

/**
 * The push of `result` named `revision`, and its size: a refusal in its
 * place past the answer bound.
 */
const pushOf = (
  result: Result,
  revision: number
): { readonly push: QuerySnapshotPush; readonly bytes: number } => {
  const push: QuerySnapshotPush = { revision, result };
  const bytes = jsonBytes(push, pageLimits.answerBytes + 1);
  if (bytes <= pageLimits.answerBytes) {
    return { push, bytes };
  }
  const refusal: QuerySnapshotPush = {
    revision,
    result: refusalResult(pageErrors.create("page.answer_too_large")),
  };
  return { push: refusal, bytes: jsonBytes(refusal, pageLimits.answerBytes) };
};

/**
 * What a result is compared by with the one pushed last: equal results
 * have equal canonical JSON, so equal digests. An error's `requestId` is
 * left out: each read has one of its own, so with it no two were equal.
 */
const digestOf = async (result: Result): Promise<string> =>
  await sha256Hex(
    canonicalText(
      result.ok
        ? result
        : { ok: false, error: { ...result.error, requestId: "" } }
    )
  );

/** Whether every subscription of `evaluation` has its latest result. */
const allHaveLatest = (evaluation: Evaluation): boolean =>
  [...evaluation.listeners].every(
    (listener) =>
      // One behind the connection's bound reads afresh once the page has
      // room (`#catchUp`), so nothing is kept for it meanwhile.
      listener.behind ||
      (listener.pending === undefined &&
        listener.sent >= (evaluation.latest?.seq ?? 0))
  );

/**
 * A callback of an App's that isn't a live query, as the connection looks
 * at it again (`QuerySubscriptions.follow`): `look` checks its access now,
 * `lose` lets go of it, when the App's revocations can't be followed;
 * `versioned`, if given, is told another version of the App was made
 * current.
 */
interface Look {
  readonly look: () => Promise<void>;
  readonly lose: () => void;
  readonly versioned?: () => Promise<void>;
}

/** One connection's live queries. */
export class QuerySubscriptions<By extends Reader = Identity> {
  readonly #env: Env;
  readonly #reads: LiveReads<By>;
  readonly #evaluations = new Map<string, Evaluation>();
  /** Reads waiting their turn, oldest first. */
  readonly #queue: Evaluation[] = [];
  /** Reads under way. */
  #running = 0;
  /** Subscriptions not released. */
  #count = 0;
  /** How many subscriptions each list it follows holds (`listKeyOf`). */
  readonly #lists = new Map<string, number>();
  /** Bytes of snapshots handed to the page and not yet taken. */
  #unsent = 0;
  /** Page mutations whose answer waits for these queries (`settled`). */
  readonly #settling = new Set<Settling>();
  /** The latest look at access, per App and build (`#look`). */
  readonly #cleared = new Map<string, AccessLook<By>>();
  /** How many looks at access the connection began (`AccessLook.begun`). */
  #looksBegun = 0;

  /**
   * The roles the gate last saw the person read each followed App's
   * tables with (`#recheck`).
   */
  readonly #rolesSeen = new Map<AppId, string>();

  /** The Apps whose revocations this connection follows (`#follow`). */
  readonly #following = new Map<AppId, Following>();

  /**
   * The looks of the connection's other callbacks of each App (a server
   * call's, a run subscription's: `follow`), called whenever the person's
   * access to it may have dropped.
   */
  readonly #looks = new Map<AppId, Set<Look>>();

  /**
   * How many times the person's access to each App may have dropped
   * (`#revoked`): a read or push of the App that one landed during is
   * read again rather than pushed. Per App, so events for one App never
   * hold back another's.
   */
  readonly #revocations = new Map<AppId, number>();

  constructor(env: Env, reads: LiveReads<By>) {
    this.#env = env;
    this.#reads = reads;
  }

  /**
   * Follows the query `request` names of `app` for `by`, its results
   * pushed to `onSnapshot`, as the build `build` the subscribing
   * frame runs (see the header). The caller admitted the
   * request and checked the build's trust.
   */
  subscribe(
    by: By,
    app: AppId,
    build: FrameRun | undefined,
    request: string,
    onSnapshot: SnapshotCallback,
    /**
     * Told once the subscription ends, released or ended by core (a
     * refusal, a store that can't be watched): what holds it for a frame
     * forgets it then (frame-rpc.ts).
     */
    ended?: () => void,
    /** The frame that follows it, whose mutations wait for it (`settled`). */
    holder?: object
  ): Subscription {
    // A paginated list's pages count as one query (`listKeyOf`), so a
    // long list isn't cut off by the queries a connection follows; every
    // page still counts toward the connection's subscriptions, as each
    // holds a watch of the person's in the store (`perPerson`).
    const list = listKeyOf(app, build, by.userId, request);
    if (
      this.#count >= querySubscriptionLimits.perPerson ||
      (!this.#lists.has(list) &&
        this.#lists.size >= querySubscriptionLimits.perConnection)
    ) {
      throw pageErrors.create("page.too_many_queries");
    }
    this.#lists.set(list, (this.#lists.get(list) ?? 0) + 1);
    const key = keyOf(app, build, by.userId, request);
    const evaluation =
      this.#evaluations.get(key) ?? this.#start(key, app, build, request);
    const listener: Listener = {
      toPage: onSnapshot.dup(),
      list,
      sent: 0,
      taken: 0,
      inFlight: false,
      pending: undefined,
      behind: false,
      behindBytes: 0,
      released: false,
      ended,
      holder,
    };
    evaluation.listeners.add(listener);
    this.#count += 1;
    if (this.#reads.revocable && !this.#following.has(app)) {
      this.#follow(by.userId, app);
    }
    // Only a result read for another subscription that hasn't taken it
    // yet: never the value last shown, which may have aged since (a run's
    // output past its retention, say), so a subscription that has had
    // nothing is answered by a read of its own.
    const kept = evaluation.latest;
    if (kept !== undefined) {
      // A result kept for another subscription that hasn't taken it yet
      // goes to this one too; otherwise a read on its way answers it, or a
      // fresh one, admitted as the person's request, so not charged.
      this.#offer(evaluation, listener, kept);
    } else if (
      !(evaluation.running || evaluation.queued) &&
      evaluation.timer === undefined
    ) {
      this.#enqueue(evaluation, false);
    }
    return new Subscription(async () => {
      this.#release(evaluation, listener);
      await Promise.resolve();
    });
  }

  /**
   * Resolves once frame `holder` shows `commit`, a mutation of App `app`
   * it made, in every query it follows that read a table the commit
   * changed: what core waits for before it answers the frame's call
   * (frame-rpc.ts), so a page that awaits a mutation shows its change
   * when it resumes (see the header). Each such query either took a
   * push of a read at or past the commit, or read the same, or stops
   * holding the answer up: closed, released, failed, or deferred (waiting
   * for budget, or after torn reads, or behind the connection's bound),
   * and then the change shows with its next push, as any other's does.
   * One idle with a read older than the commit is read again now, never
   * waiting for the store to tell of it. Another frame's queries never
   * hold it up, nor does this frame's taking of anything else. Past
   * `maxWaitingSaves` waiting on the connection, it resolves at once.
   */
  async settled(app: AppId, commit: Commit, holder: object): Promise<void> {
    if (
      Object.keys(commit.generations).length === 0 ||
      this.#settling.size >= maxWaitingSaves
    ) {
      return;
    }
    const { promise, resolve } = Promise.withResolvers<null>();
    this.#settling.add({
      app,
      commit,
      holder,
      included: new Map(),
      settle: () => {
        resolve(null);
      },
    });
    this.#review();
    await promise;
  }

  /** Answers every waiting mutation no query holds up any more (`settled`). */
  #review(): void {
    // A settling deleted as it goes is one a `Set` iterates past.
    for (const settling of this.#settling) {
      let waits = false;
      for (const evaluation of this.#evaluations.values()) {
        // Each is looked at, so every query behind the commit is read now.
        waits = this.#holdsUp(settling, evaluation) || waits;
      }
      if (!waits) {
        this.#settling.delete(settling);
        settling.settle();
      }
    }
  }

  /**
   * Whether `evaluation` still holds up `settling`'s answer (`settled`),
   * reading it again when it is idle with a read older than the commit.
   */
  #holdsUp(settling: Settling, evaluation: Evaluation): boolean {
    const followers = [...evaluation.listeners].filter(
      (listener) => listener.holder === settling.holder
    );
    if (
      followers.length === 0 ||
      evaluation.closed ||
      evaluation.app !== settling.app ||
      evaluation.timer !== undefined
    ) {
      return false;
    }
    const { generations, storeId } = settling.commit;
    let included = settling.included.get(evaluation);
    if (included === undefined) {
      const { watch, seen } = evaluation;
      if (watch === undefined) {
        // Its first read, under way: whether it read the commit's tables
        // is known once it has. Any other read nothing a write moves.
        return (
          evaluation.shown === undefined &&
          (evaluation.running || evaluation.queued)
        );
      }
      const changed = Object.keys(generations).filter((table) =>
        Object.hasOwn(watch.readSet, table)
      );
      if (watch.storeId !== storeId || changed.length === 0) {
        return false;
      }
      if (evaluation.running || evaluation.queued) {
        return true;
      }
      const behind =
        !evaluation.published ||
        seen === undefined ||
        changed.some(
          (table) => (seen[table] ?? -1) < (generations[table] ?? 0)
        );
      if (behind) {
        this.#changed(evaluation);
        return !evaluation.closed && evaluation.timer === undefined;
      }
      included = evaluation.shown?.seq ?? 0;
      settling.included.set(evaluation, included);
    }
    const seq = included;
    return followers.some(
      (listener) =>
        !(listener.released || listener.behind) && listener.taken < seq
    );
  }

  #start(
    key: string,
    app: AppId,
    build: FrameRun | undefined,
    request: string
  ): Evaluation {
    const evaluation: Evaluation = {
      key,
      app,
      build,
      request,
      listeners: new Set(),
      revision: 0,
      shown: undefined,
      latest: undefined,
      watch: undefined,
      timer: undefined,
      asked: 0,
      queued: false,
      running: false,
      dirty: false,
      seen: undefined,
      toldMeanwhile: new Map(),
      charged: false,
      followsRuns: callsWorkflowQuery(request),
      followsDecisions: callsDecisionQuery(request),
      budgetWaitMs: 0,
      torn: 0,
      refusalsKept: new Set(),
      closed: false,
      published: false,
    };
    this.#evaluations.set(key, evaluation);
    return evaluation;
  }

  /**
   * Something it read changed: read it again at once. Changes that come
   * while a read of it runs or waits its turn, or while it waits for
   * budget, are gathered into the one read after it, so a burst of writes
   * costs one read more, not one each. Only after reads that writes tore
   * does it wait first, longer with each in a row, so writes still landing
   * one after another are over by the time it reads again.
   */
  #changed(evaluation: Evaluation): void {
    if (evaluation.closed) {
      return;
    }
    if (evaluation.running || evaluation.queued) {
      evaluation.dirty = true;
      return;
    }
    if (evaluation.timer !== undefined) {
      return;
    }
    if (evaluation.torn === 0) {
      this.#enqueue(evaluation, true);
      return;
    }
    evaluation.timer = setTimeout(
      () => {
        evaluation.timer = undefined;
        this.#enqueue(evaluation, true);
      },
      querySubscriptionLimits.tornReadWaitMs * 2 ** (evaluation.torn - 1)
    );
  }

  /**
   * The store told of writes to tables `evaluation` read: read it again
   * (`#changed`), unless its latest read saw them already (read again
   * for a page's mutation before the store told, `#holdsUp`), or, while
   * it is read, kept for when that read ends (`#missedWhatWasTold`).
   */
  #storeTold(
    evaluation: Evaluation,
    told: {
      tables: string[];
      generations: Record<string, number>;
    }
  ): void {
    if (!evaluation.running) {
      const { seen } = evaluation;
      const missed =
        seen === undefined ||
        told.tables.some(
          (table) =>
            (seen[table] ?? -1) <
            (told.generations[table] ?? Number.POSITIVE_INFINITY)
        );
      if (missed) {
        this.#changed(evaluation);
      }
      return;
    }
    for (const table of told.tables) {
      evaluation.toldMeanwhile.set(
        table,
        Math.max(
          evaluation.toldMeanwhile.get(table) ?? 0,
          told.generations[table] ?? Number.POSITIVE_INFINITY
        )
      );
    }
  }

  /**
   * Whether the read of `evaluation` that just ended missed a write the
   * store told of while it ran: one it never read the tables of, or one
   * whose generation is past what it read. A write that landed after the
   * read began but before it reached the store (most of a burst: a read
   * spends most of its time on its checks) was seen, and isn't read again.
   */
  static #missedWhatWasTold(evaluation: Evaluation): boolean {
    const { seen } = evaluation;
    return [...evaluation.toldMeanwhile].some(
      ([table, generation]) =>
        seen === undefined || (seen[table] ?? -1) < generation
    );
  }

  /**
   * Queues a read of `evaluation`, charged when a write caused it, asked
   * for now, or, queued again as it waited, when it was first (`asked`).
   */
  #enqueue(
    evaluation: Evaluation,
    charged: boolean,
    asked = this.#looksBegun
  ): void {
    if (evaluation.closed || evaluation.queued || evaluation.running) {
      return;
    }
    evaluation.queued = true;
    evaluation.charged = charged;
    evaluation.asked = asked;
    this.#queue.push(evaluation);
    this.#pump();
  }

  /** Starts queued reads while fewer than `concurrentReads` run. */
  #pump(): void {
    while (
      this.#running < querySubscriptionLimits.concurrentReads &&
      this.#queue.length > 0
    ) {
      const next = this.#queue.shift();
      if (next !== undefined) {
        next.queued = false;
        if (next.closed) {
          continue;
        }
        if (this.#following.get(next.app)?.open === false) {
          // Waits for the App's object outside the reads under way, so one
          // App's wait never holds up another's.
          this.#whenFollowed(next);
          continue;
        }
        void this.#evaluate(next);
      }
    }
  }

  /**
   * Queues `evaluation` again once the connection follows its App, or
   * can't (its queries then let go of, which closes it): the same read,
   * asked for when it was first. Every look it may be admitted on was
   * begun once the App was followed, as the look then (`#revoked`) lets
   * go of every one kept from before.
   */
  #whenFollowed(evaluation: Evaluation): void {
    evaluation.queued = true;
    void (async () => {
      await this.#followed(evaluation.app);
      evaluation.queued = false;
      this.#enqueue(evaluation, evaluation.charged, evaluation.asked);
    })();
  }

  /** Reads `evaluation`'s query, keeps it watched and pushes the result. */
  async #evaluate(evaluation: Evaluation): Promise<void> {
    evaluation.running = true;
    evaluation.dirty = false;
    evaluation.seen = undefined;
    evaluation.published = false;
    this.#running += 1;
    try {
      await this.#readAndPush(evaluation);
    } catch (error) {
      log.error("query.evaluation_failed", errorFields(error));
      this.#lose(evaluation);
    } finally {
      evaluation.running = false;
      this.#running -= 1;
      if (QuerySubscriptions.#missedWhatWasTold(evaluation)) {
        evaluation.dirty = true;
      }
      evaluation.toldMeanwhile.clear();
      QuerySubscriptions.#forgetDelivered(evaluation);
      // Before it is read again: what this read offered may be what a
      // mutation's answer waits for (`#holdsUp`).
      this.#review();
      if (evaluation.dirty && !evaluation.closed) {
        this.#changed(evaluation);
      }
      this.#pump();
    }
  }

  async #readAndPush(evaluation: Evaluation): Promise<void> {
    const { app, build, request } = evaluation;
    // Nothing of the App is read before the connection follows its
    // revocations (see the header).
    await this.#followed(app);
    if (evaluation.closed) {
      return;
    }
    let by: By;
    try {
      by = await this.#reads.check();
    } catch (error) {
      this.#end(evaluation, refusalResult(error));
      return;
    }
    if (evaluation.charged && !(await this.#reads.admit(by, app))) {
      this.#waitForBudget(evaluation);
      return;
    }
    // The roles it is read under, looked at first, by a look begun since
    // it was asked for: the read sees records by roles at least as new,
    // and a result whose roles changed since is read again rather than
    // pushed (`#send`).
    const revocations = this.#revocations.get(app);
    const before = await this.#gate(evaluation, evaluation.asked);
    if ("refusal" in before) {
      this.#end(evaluation, before.refusal);
      return;
    }
    let evaluated: LiveRead;
    try {
      // As the very reading the gate looked at, so the roles a result goes
      // out under are those of the person it was read for: a newer reading
      // (after a revocation, `#revoked`) is never paired with an older read.
      evaluated = await this.#reads.evaluate(
        before.by,
        app,
        build,
        request,
        Date.now() + waitedCallWallMs,
        evaluation.refusalsKept,
        before.looked
      );
    } catch (error) {
      this.#end(evaluation, refusalResult(error));
      return;
    }
    // The gate after the read decides on a look begun once it was done.
    const done = this.#looksBegun;
    if (evaluation.closed) {
      return;
    }
    const { result } = evaluated;
    if (!result.ok && endsSubscription(result.error.code)) {
      await this.#endAfter(evaluation, result, done);
      return;
    }
    if (QuerySubscriptions.#tornAgain(evaluation, result)) {
      return;
    }
    // A failure the host would answer differently later (the sandbox
    // busy or away, writes that kept tearing it) is not pushed as though
    // it were final, nor watched: what it read, if anything, isn't what an
    // answer would read. The page keeps what it shows and follows again.
    if (!result.ok && result.error.retryable) {
      this.#lose(evaluation);
      return;
    }
    // Watched from what this read saw, its result pushed while the watch
    // opens: the store compares the read's generations with its own as it
    // takes the watch (data-stores/watches.ts), so a write that lands in
    // between is told as it takes it, and the query read again (`#changed`).
    const { reads } = evaluated;
    evaluation.seen = reads?.readSet;
    let watching = Promise.resolve(true);
    if (reads === undefined) {
      // Nothing read that could be watched.
      QuerySubscriptions.#unwatch(evaluation);
    } else {
      watching = this.#keepWatched(evaluation, before.by, reads);
    }
    // The person and the build, checked again before any data goes out
    // (and again before each push of it, `#send`), on a look begun once the
    // read was done.
    const gated = await this.#gate(evaluation, done);
    if ("refusal" in gated) {
      this.#end(evaluation, gated.refusal);
    } else if (
      gated.roles !== before.roles ||
      this.#revocations.get(app) !== revocations
    ) {
      evaluation.dirty = true;
    } else {
      // Waited for the budget no more once a read went through.
      evaluation.budgetWaitMs = 0;
      this.#publish(evaluation, result, await digestOf(result), before.roles);
    }
    // A store that won't take the watch now lets go of the query, which
    // the page follows again, from a fresh read, later. The result pushed
    // meanwhile may reach the page first, or not: one whose send is still
    // at its gate is dropped (`#send`).
    if (!(await watching)) {
      this.#lose(evaluation);
    }
  }

  /**
   * Whether `evaluation` is read again for a read writes tore. Writes
   * landed while it read, each run of it (data-stores/reader.ts): one writer's
   * writes one after another do that as surely as concurrent ones. Its
   * watch, if any, and what it pushed stay; it is read again once a
   * longer wait has passed (`#changed`), and let go of only once
   * `maxTornReads` reads in a row were torn. A read writes didn't tear
   * (or tore once too often, and is let go of) makes the next torn read
   * the first in a row again.
   */
  static #tornAgain(evaluation: Evaluation, result: Result): boolean {
    if (
      !result.ok &&
      result.error.code === "query.concurrent_change" &&
      evaluation.torn + 1 < maxTornReads
    ) {
      evaluation.torn += 1;
      evaluation.dirty = true;
      return true;
    }
    evaluation.torn = 0;
    return false;
  }

  /**
   * Past the person's live-read budget: `evaluation` is read later,
   * gathering every change meanwhile, waiting longer each time it is
   * still spent. Its watch and what it pushed stay.
   */
  #waitForBudget(evaluation: Evaluation): void {
    evaluation.budgetWaitMs = Math.min(
      querySubscriptionLimits.liveReadWaitMs,
      Math.max(500, evaluation.budgetWaitMs * 2)
    );
    evaluation.timer = setTimeout(() => {
      evaluation.timer = undefined;
      this.#enqueue(evaluation, true);
    }, evaluation.budgetWaitMs);
  }

  /**
   * The look at `by`'s access `#gate` decides on, kept as the latest under
   * `key`: the kept one, if it was taken for this reading of the session,
   * within `accessCacheMs`, and, when the gate needs one begun after a
   * moment (`since`, a count of the looks begun then), begun after it;
   * else one begun now. So every look answers only for what asked before
   * it began, and the queries of an App that ask together share it.
   */
  #look(
    evaluation: Evaluation,
    key: string,
    by: By,
    since: number | undefined
  ): AccessLook<By> {
    const kept = this.#cleared.get(key);
    if (
      kept !== undefined &&
      kept.by === by &&
      kept.until > Date.now() &&
      (since === undefined || kept.begun > since)
    ) {
      return kept;
    }
    return this.#begin(evaluation, key, by);
  }

  /** Begins a look at `by`'s access, kept as the latest under `key`. */
  #begin(evaluation: Evaluation, key: string, by: By): AccessLook<By> {
    const { app, build } = evaluation;
    this.#looksBegun += 1;
    const look: AccessLook<By> = {
      by,
      until: Date.now() + accessCacheMs,
      begun: this.#looksBegun,
      access: this.#reads.access(by, app, build),
    };
    this.#cleared.set(key, look);
    return look;
  }

  /**
   * Ends `evaluation` with `result`, a refusal its read answered, or with
   * the gate's refusal in its place, should a look begun once the read was
   * done (`done`, a count of the looks begun then) find the person or the
   * build refused.
   */
  async #endAfter(
    evaluation: Evaluation,
    result: Result,
    done: number
  ): Promise<void> {
    const gated = await this.#gate(evaluation, done);
    this.#end(evaluation, "refusal" in gated ? gated.refusal : result);
  }

  /**
   * The gate every read and push of data passes, just before it: the
   * connection's session read now (`check`), then one look at the
   * person's access (`LiveReads.access`, `#look`): their role in the App
   * and the build's trust, as a refusal to end with; while all three
   * hold, the roles the person reads the App's tables with now (member,
   * builder), which a result read under other roles must not go out with
   * (`#send`), and the look itself (`looked`), which a read is admitted
   * on. A read's gate and the one after it pass `since`: a look begun
   * after the read was asked for, and after it was done. A push's gate
   * takes the look kept for `accessCacheMs` per App and build, and only
   * for the same reading of the session (a new reading, after the
   * session's recheck interval, asks again), so a burst of pushes costs
   * one look, and a change is seen within that second at most; for whom
   * nothing is kept (`uncached`), one begun after the push was asked for.
   * A query closed meanwhile is refused as one nobody may read (`#end`
   * pushes nothing for it), at the start and before the gate is passed
   * again: its subscriptions were let go of (`#close`), so nothing more is
   * read for it.
   */
  async #gate(
    evaluation: Evaluation,
    since?: number
  ): Promise<{ refusal: Result } | { roles: string; by: By; looked: Access }> {
    if (evaluation.closed) {
      return { refusal: refusalResult(appErrors.create("app.not_found")) };
    }
    const asked = this.#looksBegun;
    const { app, build } = evaluation;
    let by: By;
    try {
      by = await this.#reads.check();
    } catch (error) {
      return { refusal: refusalResult(error) };
    }
    const key = canonicalJson([app, runKey(build)]);
    let looked: Access;
    try {
      const look = this.#look(
        evaluation,
        key,
        by,
        since ?? (this.#reads.uncached?.(by) === true ? asked : undefined)
      );
      looked = await look.access;
    } catch (error) {
      this.#cleared.delete(key);
      // No answer (the database away for a moment): refused as a failure
      // to try again, which clears what the page shows and has it follow
      // again, never as a lost role, which would sign the page out of the
      // App for someone who still has it.
      return {
        refusal: refusalResult(
          isExpectedError(error) ? appErrors.create("app.not_found") : error
        ),
      };
    }
    const { access, roles } = looked;
    if (access === "open" && roles !== undefined) {
      // The reads above may have outlasted the session reading this began
      // on: read it again if so, so nothing goes out on a reading older
      // than `sessionRecheckMs`, a telling of the session's end lost or
      // not (free while it is fresh, as every check shares it). A newer
      // reading may hold narrower rights: the gate is passed again under
      // it, never under the older one.
      let fresh: By;
      try {
        fresh = await this.#reads.check();
      } catch (error) {
        this.#cleared.delete(key);
        return { refusal: refusalResult(error) };
      }
      if (fresh !== by) {
        // Refused at its start if the query closed meanwhile.
        return await this.#gate(evaluation, since);
      }
      this.#rolesSeen.set(app, roles);
      return { roles, by, looked };
    }
    this.#cleared.delete(key);
    // A build refused is refused as such; anyone else (no role, or none
    // read by the time the access was) as a read refuses them: nothing of
    // the App disclosed.
    if (roles !== undefined && access === "blocked") {
      return {
        refusal: refusalResult(dependencyErrors.create("dependency.revoked")),
      };
    }
    if (
      roles !== undefined &&
      (access === "revoked" || access === "unreviewed")
    ) {
      return {
        refusal: refusalResult(pageErrors.create(`page.${access}`)),
      };
    }
    return {
      refusal: refusalResult(appErrors.create("app.not_found")),
    };
  }

  /**
   * Watches what `evaluation` read in its store (data-stores/watches.ts): keeps
   * its socket when it read the same tables of the same store, from this
   * read should it open again, and opens one anew otherwise. A telling
   * reads the query again; a watch the store ends for good (discarded, or
   * refusing it as it opens again past a bound) lets go of the query,
   * which the page follows again. False when the store won't take it now
   * (at the person's bound or its own: core tries again later, and lets go
   * of none of the person's other queries); a store that can't be reached
   * now is opened later, from this read, and tells then what changed
   * meanwhile.
   */
  async #keepWatched(
    evaluation: Evaluation,
    by: By,
    reads: {
      readonly storeId: StoreId;
      readonly readSet: Record<string, number>;
    }
  ): Promise<boolean> {
    const { storeId, readSet } = reads;
    const tables = canonicalJson(Object.keys(readSet).toSorted());
    const { watch } = evaluation;
    if (
      watch !== undefined &&
      watch.storeId === storeId &&
      watch.tables === tables
    ) {
      // The socket stays: the store moves what it holds as read on with
      // each telling (data-stores/watches.ts), and a socket opened again opens
      // from this read.
      watch.readSet = readSet;
      return true;
    }
    QuerySubscriptions.#unwatch(evaluation);
    const made: StoreWatch = { storeId, tables, readSet, following: undefined };
    evaluation.watch = made;
    const current = (): boolean =>
      !evaluation.closed && evaluation.watch === made;
    try {
      const following = await followObject({
        open: async () =>
          await storeOf(this.#env, storeId).fetch(
            storeWatchUrl(storeId, by.userId, made.readSet),
            { headers: { Upgrade: "websocket" } }
          ),
        parse: (frame) => storeToldSchema.parse(frame),
        deliver: (told) => {
          if (current()) {
            this.#storeTold(evaluation, told);
          }
        },
        maxQueued: maxQueuedTellings,
        ended: () => {
          if (current()) {
            evaluation.watch = undefined;
            this.#lose(evaluation);
          }
        },
        logged: { purpose: "live_query" },
      });
      if (current()) {
        made.following = following;
      } else {
        following[Symbol.dispose]();
      }
      return true;
    } catch (error) {
      log.warn("query.watch_failed", errorFields(error));
      if (current()) {
        evaluation.watch = undefined;
      }
      return false;
    }
  }

  /** Closes `evaluation`'s watch, if it has one. */
  static #unwatch(evaluation: Evaluation): void {
    const { watch } = evaluation;
    evaluation.watch = undefined;
    watch?.following?.[Symbol.dispose]();
  }

  /**
   * Numbers `result` and offers it to every subscription of `evaluation`,
   * unless it shows that already.
   */
  #publish(
    evaluation: Evaluation,
    result: Result,
    /** `result`'s digest (`digestOf`). */
    digest: string,
    /** The roles it was read under (`rolesOf`). */
    roles: string
  ): void {
    if (evaluation.closed) {
      return;
    }
    evaluation.published = true;
    const { shown } = evaluation;
    // Only one read under the same roles: one read under others is never
    // pushed under these (`#send`). The same by its content, so a write
    // that changed nothing the person reads (a row their rules hide, say)
    // pushes nothing, and so never tells them the table was written.
    const same =
      shown !== undefined && shown.roles === roles && shown.digest === digest;
    if (same) {
      // Nothing new, but whoever hasn't had it yet gets it: as the push
      // still held for one, or else as this read, numbered as shown.
      const held = evaluation.latest;
      const again: Snapshot =
        held?.seq === shown.seq
          ? held
          : {
              ...pushOf(result, shown.seq),
              roles,
              seq: shown.seq,
            };
      evaluation.latest = again;
      for (const listener of evaluation.listeners) {
        this.#offer(evaluation, listener, again);
      }
      QuerySubscriptions.#forgetDelivered(evaluation);
      return;
    }
    evaluation.revision += 1;
    const { push, bytes } = pushOf(result, evaluation.revision);
    const snapshot: Snapshot = {
      push,
      bytes,
      roles,
      seq: evaluation.revision,
    };
    evaluation.latest = snapshot;
    evaluation.shown = { roles, seq: snapshot.seq, digest };
    evaluation.roles = roles;
    for (const listener of evaluation.listeners) {
      this.#offer(evaluation, listener, snapshot);
    }
    QuerySubscriptions.#forgetDelivered(evaluation);
  }

  /**
   * Drops `evaluation`'s latest result once every subscription has it,
   * but not while it is read: a subscription made then, which no read
   * will answer, is offered the result that read pushed (`subscribe`,
   * `#catchUp`), and it is dropped once the read ends (`#evaluate`).
   */
  static #forgetDelivered(evaluation: Evaluation): void {
    if (
      !evaluation.running &&
      evaluation.latest !== undefined &&
      allHaveLatest(evaluation)
    ) {
      evaluation.latest = undefined;
    }
  }

  /**
   * Hands `snapshot` to `listener`: now, or as its one replacement while
   * one is in flight, or not at all past the connection's bound, which
   * leaves it owed the latest.
   */
  #offer(evaluation: Evaluation, listener: Listener, snapshot: Snapshot): void {
    if (listener.released || snapshot.seq <= listener.sent) {
      return;
    }
    if (listener.pending !== undefined) {
      this.#unsent -= listener.pending.bytes;
      listener.pending = undefined;
    }
    // One result alone always goes, however large: the bound is on what
    // piles up behind it.
    const nothingWaits = this.#unsent === 0;
    if (
      !nothingWaits &&
      this.#unsent + snapshot.bytes > querySubscriptionLimits.unsentBytes
    ) {
      listener.behind = true;
      listener.behindBytes = snapshot.bytes;
      QuerySubscriptions.#forgetDelivered(evaluation);
      return;
    }
    listener.behind = false;
    listener.behindBytes = 0;
    if (listener.inFlight) {
      listener.pending = snapshot;
      this.#unsent += snapshot.bytes;
      return;
    }
    void this.#send(evaluation, listener, snapshot);
  }

  async #send(
    evaluation: Evaluation,
    listener: Listener,
    snapshot: Snapshot
  ): Promise<void> {
    listener.inFlight = true;
    const sentBefore = listener.sent;
    listener.sent = snapshot.seq;
    this.#unsent += snapshot.bytes;
    try {
      // Every push of data passes the gate first, however long it waited.
      const revocations = this.#revocations.get(evaluation.app);
      const gate = await this.#gate(evaluation);
      if ("refusal" in gate) {
        this.#end(evaluation, gate.refusal);
      } else if (
        gate.roles !== snapshot.roles ||
        this.#revocations.get(evaluation.app) !== revocations
      ) {
        // Read under roles the person no longer has, or passed by a gate
        // that looked before a revocation landed (`#revoked`): dropped,
        // and read again as they are now.
        if (evaluation.latest === snapshot) {
          evaluation.latest = undefined;
        }
        if (evaluation.shown?.seq === snapshot.seq) {
          evaluation.shown = undefined;
        }
        // Not sent: the read again may find the same result, and still
        // goes to it. A page's mutation that waited for this push waits
        // for that read's instead (`#holdsUp`).
        listener.sent = sentBefore;
        for (const settling of this.#settling) {
          settling.included.delete(evaluation);
        }
        this.#changed(evaluation);
      } else if (!listener.released) {
        await listener.toPage(snapshot.push);
        listener.taken = snapshot.seq;
      }
    } catch {
      // The page is gone, or stopped following.
      this.#release(evaluation, listener);
    } finally {
      this.#unsent -= snapshot.bytes;
      listener.inFlight = false;
    }
    // Released meanwhile (a refusal ended it): nothing more goes out to
    // it, but the room it took is free for the others.
    if (listener.released) {
      this.#catchUp();
      this.#review();
      return;
    }
    const next = listener.pending;
    if (next !== undefined) {
      listener.pending = undefined;
      this.#unsent -= next.bytes;
      this.#offer(evaluation, listener, next);
    }
    this.#catchUp();
    QuerySubscriptions.#forgetDelivered(evaluation);
    this.#review();
  }

  /**
   * Gives every subscription behind the connection's bound its latest
   * result, now the page took something: the one kept, if another
   * subscription still waits for it, or a fresh read, once a result as
   * large as the one dropped would fit: a read whose answer would only be
   * dropped again isn't worth the person's live reads.
   */
  #catchUp(): void {
    for (const evaluation of this.#evaluations.values()) {
      for (const listener of evaluation.listeners) {
        if (!listener.behind || listener.inFlight) {
          continue;
        }
        if (evaluation.latest === undefined) {
          const fits =
            this.#unsent === 0 ||
            this.#unsent + listener.behindBytes <=
              querySubscriptionLimits.unsentBytes;
          if (fits) {
            this.#enqueue(evaluation, true);
          }
        } else {
          this.#offer(evaluation, listener, evaluation.latest);
        }
      }
    }
  }

  /**
   * Closes `evaluation` and lets go of its subscriptions at once, before
   * anything is awaited: nothing queued for them goes out after this.
   * Answers the subscriptions' callbacks, still to be disposed of.
   */
  #close(evaluation: Evaluation): SnapshotCallback[] {
    evaluation.closed = true;
    evaluation.latest = undefined;
    if (this.#evaluations.get(evaluation.key) === evaluation) {
      this.#evaluations.delete(evaluation.key);
    }
    clearTimeout(evaluation.timer);
    const callbacks: SnapshotCallback[] = [];
    for (const listener of evaluation.listeners) {
      callbacks.push(this.#detach(listener));
    }
    evaluation.listeners.clear();
    if (!this.#follows(evaluation.app)) {
      this.#unfollow(evaluation.app);
    }
    this.#review();
    return callbacks;
  }

  /**
   * Once the connection follows `app`'s revocations, or can't: waits until
   * its socket to the object is open, again if it closed meanwhile, so a
   * read never runs while a revocation could go untold.
   */
  async #followed(app: AppId): Promise<void> {
    for (;;) {
      const following = this.#following.get(app);
      if (following === undefined) {
        return;
      }
      const { ready } = following;
      // oxlint-disable-next-line no-await-in-loop -- until the current one is open
      await ready;
      if (this.#following.get(app) === following && following.ready === ready) {
        return;
      }
    }
  }

  /**
   * Whether the connection still follows a query of `app`, or holds
   * another callback of it (`follow`).
   */
  #follows(app: AppId): boolean {
    return (
      (this.#looks.get(app)?.size ?? 0) > 0 ||
      [...this.#evaluations.values()].some(
        (evaluation) => evaluation.app === app
      )
    );
  }

  /**
   * Has `look` called whenever `by`'s access to `app` may have dropped (a
   * role taken away, a build's trust taken back:
   * permissions/access-revocations.ts), as the connection's live queries of it
   * are looked at again, until the returned handle is let go of: for a callback
   * of the App's that isn't a live query (a server call's, a run
   * subscription's), which checks its own access in `look` and lets itself go
   * when refused, so what it last pushed doesn't stay on screen until its next
   * push. When the App's revocations can't be followed, `lose` lets go of it,
   * as the App's queries are then (`#lose`); its own check before each push
   * stays. `versioned`, if given, is called each time the App's object says
   * another of its versions was made current (`versionChanged`): a page
   * following the App's version (rpc.ts, `watchVersion`). An event missed
   * while the object restarted is made up for as the connection's socket to
   * it opens again (`#follow`).
   */
  follow(
    by: By,
    app: AppId,
    look: () => Promise<void>,
    lose: () => void,
    versioned?: () => Promise<void>
  ): Disposable {
    let looks = this.#looks.get(app);
    if (looks === undefined) {
      looks = new Set();
      this.#looks.set(app, looks);
    }
    const entry: Look = {
      look,
      lose,
      ...(versioned === undefined ? {} : { versioned }),
    };
    looks.add(entry);
    if (this.#reads.revocable && !this.#following.has(app)) {
      this.#follow(by.userId, app);
    }
    let held = true;
    return {
      [Symbol.dispose]: (): void => {
        if (!held) {
          return;
        }
        held = false;
        const current = this.#looks.get(app);
        current?.delete(entry);
        if (current?.size === 0) {
          this.#looks.delete(app);
        }
        if (!this.#follows(app)) {
          this.#unfollow(app);
        }
      },
    };
  }

  /**
   * Has `app`'s object tell this connection, over a socket that hibernates
   * with the object (apps/followers.ts), when `userId`'s role in it may have
   * dropped, another of its versions was made current, or its runs or
   * their decisions changed, until the connection follows no query of it
   * (`#unfollow`). As the socket first opens it looks at the person's
   * access once, so whatever changed before it followed is seen; as it
   * closes (the object reset) it looks again at once, for a revocation whose
   * telling the reset lost, and reads nothing more of the App until it
   * opens again, when it looks at every kind of change once. When the object
   * won't take it (past the person's bound), ends it, or it hasn't opened
   * within `appFollowWaitMs`, the App's queries stop, as when a store
   * can't be watched, and the pages follow again later.
   */
  #follow(userId: string, app: AppId): void {
    let opened = Promise.withResolvers<null>();
    const following: Following = {
      socket: undefined,
      ready: opened.promise,
      open: false,
      waiting: undefined,
    };
    this.#following.set(app, following);
    const current = (): boolean => this.#following.get(app) === following;
    /** It can't follow: the App's callbacks and queries are let go of. */
    const cannot = (): void => {
      clearTimeout(following.waiting);
      opened.resolve(null);
      following.socket?.[Symbol.dispose]();
      if (!current()) {
        return;
      }
      this.#following.delete(app);
      // A Set iterates safely as each lets go of its own entry.
      for (const { lose } of this.#looks.get(app) ?? []) {
        lose();
      }
      for (const evaluation of this.#evaluations.values()) {
        if (evaluation.app === app) {
          this.#lose(evaluation);
        }
      }
    };
    /** Gives up if the socket hasn't opened within `appFollowWaitMs`. */
    const wait = (): void => {
      clearTimeout(following.waiting);
      following.waiting = setTimeout(() => {
        if (current() && !following.open) {
          log.warn("query.follow_access_failed", { reason: "unopened" });
          cannot();
        }
      }, appFollowWaitMs);
    };
    wait();
    let first = true;
    void (async () => {
      try {
        const socket = await followObject({
          open: async () =>
            await appObject(this.#env, app).fetch(appFollowUrl(userId), {
              headers: { Upgrade: "websocket" },
            }),
          parse: (frame) => appToldSchema.parse(frame),
          deliver: (told) => {
            if (current()) {
              this.#told(app, told);
            }
          },
          maxQueued: maxQueuedAppTellings,
          opened: () => {
            if (!current()) {
              return;
            }
            clearTimeout(following.waiting);
            following.open = true;
            // Whatever changed before it first followed is seen by one
            // look at the person's access; a telling of any kind missed
            // while a socket was down is made up for as it opens again.
            this.#told(
              app,
              first
                ? { revoked: true }
                : {
                    revoked: true,
                    runsChanged: true,
                    versionChanged: true,
                    decisionsChanged: true,
                  }
            );
            first = false;
            opened.resolve(null);
          },
          closed: () => {
            if (!current()) {
              return;
            }
            // Nothing more of the App is read until it follows again, and
            // a revocation whose telling the object's reset lost is looked
            // for now.
            following.open = false;
            opened = Promise.withResolvers<null>();
            following.ready = opened.promise;
            wait();
            this.#revoked(app);
          },
          ended: cannot,
          logged: { purpose: "app_follow" },
        });
        if (current()) {
          following.socket = socket;
        } else {
          socket[Symbol.dispose]();
        }
      } catch (error) {
        log.warn("query.follow_access_failed", errorFields(error));
        cannot();
      }
    })();
  }

  /** Looks again at what the App's object told the connection of. */
  #told(app: AppId, told: AppTold): void {
    if (told.revoked === true) {
      this.#revoked(app);
    }
    if (told.runsChanged === true) {
      this.#runsChanged(app);
    }
    if (told.versionChanged === true) {
      this.#versionChanged(app);
    }
    if (told.decisionsChanged === true) {
      this.#decisionsChanged(app);
    }
  }

  /** Stops following `app`'s revocations: no query of it is followed. */
  #unfollow(app: AppId): void {
    const following = this.#following.get(app);
    this.#following.delete(app);
    // No read or push of the App is left to compare against it: a later
    // follow starts afresh, so a connection keeps nothing per App it left.
    this.#revocations.delete(app);
    this.#rolesSeen.delete(app);
    clearTimeout(following?.waiting);
    // Not open yet, `#follow` closes it once it is.
    following?.socket?.[Symbol.dispose]();
  }

  /**
   * The person's role in `app` may have dropped: reads the session again
   * now, and passes each of the App's queries through the gate, ending
   * those it refuses (which clears their pages) and reading again those
   * whose roles changed. Changes nothing for someone whose access holds.
   */
  #revoked(app: AppId): void {
    this.#revocations.set(app, (this.#revocations.get(app) ?? 0) + 1);
    // Before any look below moves it on.
    const seen = this.#rolesSeen.get(app);
    this.#reads.forget();
    this.#cleared.clear();
    for (const evaluation of this.#evaluations.values()) {
      if (evaluation.app === app) {
        void this.#recheck(evaluation, seen);
      }
    }
    for (const { look } of this.#looks.get(app) ?? []) {
      void QuerySubscriptions.#lookAgain(look);
    }
  }

  /**
   * Another version of `app` was made current: each callback of it that
   * follows its version is told. Its live queries are left as they are:
   * each reads under its own reference, which decides
   * (apps/functions/functions.ts).
   */
  #versionChanged(app: AppId): void {
    for (const { versioned } of this.#looks.get(app) ?? []) {
      if (versioned !== undefined) {
        void QuerySubscriptions.#lookAgain(versioned);
      }
    }
  }

  /** Calls `look`: a failure of it changes nothing for the others. */
  static async #lookAgain(look: () => Promise<void>): Promise<void> {
    try {
      await look();
    } catch (error) {
      log.warn("query.callback_look_failed", errorFields(error));
    }
  }

  /**
   * The person's independent runs `app` started changed (run-changes.ts):
   * each of the App's workflow queries followed here is read again, as a
   * write to a table it read would read it, gathered and charged alike.
   */
  #runsChanged(app: AppId): void {
    for (const evaluation of this.#evaluations.values()) {
      if (evaluation.app === app && evaluation.followsRuns) {
        this.#changed(evaluation);
      }
    }
  }

  /**
   * A decision of a run `app` started changed (run-changes.ts): each of
   * the App's decision queries followed here is read again, gathered and
   * charged as `#runsChanged`'s are.
   */
  #decisionsChanged(app: AppId): void {
    for (const evaluation of this.#evaluations.values()) {
      if (evaluation.app === app && evaluation.followsDecisions) {
        this.#changed(evaluation);
      }
    }
  }

  async #recheck(
    evaluation: Evaluation,
    seen: string | undefined
  ): Promise<void> {
    // The roles what it shows was read under, or for one that showed
    // nothing yet, those the connection last saw: the client may keep
    // results of the App read under them, which this tells it to drop.
    const before = evaluation.roles ?? seen;
    const gate = await this.#gate(evaluation);
    if ("refusal" in gate) {
      this.#end(evaluation, gate.refusal);
    } else if (before !== undefined && gate.roles !== before) {
      // What its pages show was read under roles the person no longer
      // has: ended with a result that carries nothing, pushed as the last
      // however much waited (`#end`), so it clears the page whatever a
      // later read answers. It is no refusal of the person: the page
      // keeps following and follows again, from a read under their roles.
      this.#end(
        evaluation,
        refusalResult(pageErrors.create("page.access_changed"))
      );
    } else if (evaluation.followsDecisions) {
      // Who answers a decision is also by team, which an access notice
      // may be about with the App role unchanged (leaving a decision's
      // team, say): its decision queries are read again, so a decision
      // the person may no longer answer goes from their inbox at once.
      this.#changed(evaluation);
    }
  }

  /** Marks `listener` released, dropping what waited for it. */
  #detach(listener: Listener): SnapshotCallback {
    listener.released = true;
    listener.behind = false;
    if (listener.pending !== undefined) {
      this.#unsent -= listener.pending.bytes;
      listener.pending = undefined;
    }
    this.#count -= 1;
    const pages = (this.#lists.get(listener.list) ?? 1) - 1;
    if (pages > 0) {
      this.#lists.set(listener.list, pages);
    } else {
      this.#lists.delete(listener.list);
    }
    listener.ended?.();
    return listener.toPage;
  }

  /**
   * Ends `evaluation` with `result`, a refusal: pushed to every
   * subscription as its last, then each let go of.
   */
  #end(evaluation: Evaluation, result: Result): void {
    if (evaluation.closed) {
      return;
    }
    const callbacks = this.#close(evaluation);
    evaluation.revision += 1;
    const push: QuerySnapshotPush = { revision: evaluation.revision, result };
    // Not awaited: a page that never takes it holds no read's turn, and
    // its callback is let go of after `finalPushMs` anyway.
    for (const toPage of callbacks) {
      void QuerySubscriptions.#pushLast(toPage, push);
    }
    QuerySubscriptions.#unwatch(evaluation);
  }

  /** Pushes `push` to `toPage`, then lets go of it, waiting `finalPushMs` at most. */
  static async #pushLast(
    toPage: SnapshotCallback,
    push: QuerySnapshotPush
  ): Promise<void> {
    const { promise, resolve } = Promise.withResolvers<null>();
    const timer = setTimeout(() => {
      resolve(null);
    }, finalPushMs);
    const pushing = async (): Promise<void> => {
      try {
        await toPage(push);
      } catch {
        // Gone already.
      }
      resolve(null);
    };
    void pushing();
    try {
      await promise;
    } finally {
      clearTimeout(timer);
      toPage[Symbol.dispose]();
    }
  }

  /**
   * Stops `evaluation` without a word: it can't be kept fresh now. Its
   * subscriptions are let go of, which tells each page to follow again.
   */
  #lose(evaluation: Evaluation): void {
    if (evaluation.closed) {
      return;
    }
    for (const toPage of this.#close(evaluation)) {
      toPage[Symbol.dispose]();
    }
    QuerySubscriptions.#unwatch(evaluation);
  }

  /** Releases `listener`; the read goes once nobody follows it. */
  #release(evaluation: Evaluation, listener: Listener): void {
    if (listener.released) {
      return;
    }
    evaluation.listeners.delete(listener);
    this.#detach(listener)[Symbol.dispose]();
    if (evaluation.listeners.size === 0 && !evaluation.closed) {
      this.#close(evaluation);
      QuerySubscriptions.#unwatch(evaluation);
    } else {
      QuerySubscriptions.#forgetDelivered(evaluation);
    }
    // What waited for it is dropped: room for those behind.
    this.#catchUp();
    this.#review();
  }
}
