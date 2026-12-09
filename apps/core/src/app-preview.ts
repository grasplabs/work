import { manifestText } from "@grasp-os/runtime/host";
import type { TestDataEmptied } from "@grasp-os/shared/app-review";
import { appErrors } from "@grasp-os/shared/apps";
import { readOnlyRevision } from "@grasp-os/shared/chat";
import type { PreviewProblem } from "@grasp-os/shared/chat";
import type { DraftCheckpoint } from "@grasp-os/shared/drafts";
import { draftErrors } from "@grasp-os/shared/drafts";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { isExpectedError } from "@grasp-os/shared/errors";
import { appIdSchema, storeIdSchema } from "@grasp-os/shared/ids";
import type { AppId } from "@grasp-os/shared/ids";
import { canonicalJson } from "@grasp-os/shared/json";
import { errorFields, log } from "@grasp-os/shared/log";
import type { GraspLock, PackageImports } from "@grasp-os/shared/packages";
import { pageErrors } from "@grasp-os/shared/pages";
import type { PageProblem, ServerLog } from "@grasp-os/shared/pages";
import { dataErrors, migrationErrors } from "@grasp-os/shared/stores";
import { z } from "zod";

import { wakeFor } from "./alarms.ts";
import { liveOf } from "./app-drafted.ts";
import { gate, GateStore, refusalOf } from "./app-gate.ts";
import type {
  GateAnswer,
  GateBuilds,
  GateFrame,
  GateRun,
  Staging,
} from "./app-gate.ts";
import { generatedSamples } from "./app-picture-samples.ts";
import type { SamplesAsked } from "./app-picture-samples.ts";
import type { Release } from "./app-releases.ts";
import { appKind } from "./apps.ts";
import { loneNotesPerDrain } from "./brain-hand-overs.ts";
import { withStages } from "./build-stages.ts";
import type { StageFields } from "./build-stages.ts";
import {
  emptyThrowawayStore,
  keepThrowawayStore,
  throwawayStore,
} from "./data-stores.ts";
import type { OpenStore } from "./data-stores.ts";
import { DraftFollowers } from "./draft-followers.ts";
import type { PreviewTold } from "./draft-followers.ts";
import { draftBuildRun, releaseOfRun, testSchemaOf } from "./draft-runs.ts";
import type { BuildRun } from "./draft-runs.ts";
import {
  DraftSeals,
  draftSealKey,
  holdSeal,
  keptRelease,
} from "./draft-seals.ts";
import type { DraftSeal } from "./draft-seals.ts";
import { DraftStore, draftErased, isDraftErasure } from "./draft-store.ts";
import type {
  DraftChange,
  DraftFile,
  DraftFiles,
  DraftMeta,
  DraftState,
  Live,
  Restored,
  Who,
  Writer,
} from "./draft-store.ts";
import { changesAnything } from "./drafts.ts";
import {
  CoreObject,
  inJurisdiction,
  withOwnObject,
} from "./durable-objects.ts";
import { kitChangesSince, kitEntries } from "./kit-changes.ts";
import { runMigrations } from "./migration-run.ts";
import { latestApproval } from "./packages/approvals.ts";
import {
  bundleHeld,
  checkedExplicitly,
  currentApproval,
  forgetManifests,
  newPackageWork,
  packageTypesKept,
  preparePackageTypes,
  preparedInBackground,
} from "./packages/build.ts";
import type { PackageWork } from "./packages/build.ts";
import type { PackageTarget } from "./packages/builder.ts";
import {
  deletePreviewBuilds,
  dropManifestListing,
  frameKey,
  deletePreviewModules,
  frameStaged,
} from "./page-frame.ts";
import type { GoneFile } from "./page-frame.ts";
import { withinBuildWait } from "./pages.ts";
import type { AppAnswer } from "./plain-data.ts";
import { buildFailed, refreshOf } from "./preview-build.ts";
import { PreviewReports } from "./preview-reports.ts";
import type { Reports } from "./preview-reports.ts";
import { PreviewResults } from "./preview-results.ts";
import type { PreviewResult } from "./preview-results.ts";
import { bundlesRevoked } from "./release-in-force.ts";
import type { SchemaIds } from "./schema-changes.ts";
import { watcherHandlers } from "./socket-watchers.ts";

// One App's preview of its draft (GRA-1665), named by the App's ID: one
// object per App, shared by everyone who builds it. The draft runs on the
// path every page calls on (draft-runs.ts, page-calls.ts), each call as
// its caller, with their own roles, on one store of test data the
// preview's builders share: only the data is shared. Core checks the
// caller builds the App before every call reaches this object
// (app-preview-rpc.ts, agent-builds.ts, draft-runs.ts); this object holds
// what the preview shares:
//
// - the seed its one test store is named by, and every store it named,
//   kept however long nobody uses them, brought to each new schema of the
//   draft as a publish brings the App's (`testStore`): "Reset test data"
//   empties each for good for everyone, at once, and names a new one
//   (`resetData`), as a change of the schema its records can't follow
//   does;
// - what its pages and calls ran into, for the next check of the draft by
//   any builder's agent (preview-reports.ts), and what its server code
//   logged, each call's lines as its isolate handed them back
//   (release-runner.ts);
// - the gate every change of the draft passes, built here when the draft
//   changes (app-gate.ts): what it kept of the draft's modules and lint,
//   and its verdict, which the write that made the change, the turn's
//   check and publishing look up (`checked`); and the last build of the
//   draft that passed, staged for its frames, so that opening it is a
//   lookup (preview-results.ts);
// - the one seal of each content of the draft (draft-seals.ts), made here
//   for every isolate that asks and kept in R2, so a seal is made once
//   and outlives whoever asked for it.
//
// - the App's draft itself (draft-store.ts), which core calls having
//   checked the caller (app-drafted.ts), and the pages that follow it
//   (draft-followers.ts), told of each change it lands and of each build
//   of it that settled, which an open preview takes without asking
//   (`#tellBuilt`).
//
// A restart loses its reports, which a page's next call makes again.
//
// The App's packages are built here, in its object, whoever asks: its
// gate and seals, and every call over core's Worker (a version opened,
// its data model, a release, a test), through this object's
// `packageModules` (packages/build.ts `bundleInObject`), so a build
// outlives a call that ends first; a call whose build is found in the
// build cache never wakes it. What this object keeps of them in memory
// (`#packageWork`, packages/build.ts `PackageWork`) is the builds and
// types under way, by key (graph, target, what is taken, the builder's
// version), so the same ask at once is one ask of the builder; and the
// builder's last "not now", held a minute for the whole App, whatever it
// asks, its builds and its types apart, and asked again once when the
// minute ends (`unlessHeld`). What the package builder answers is never
// kept with the gate's verdict (app-gate.ts `concluded`): a build's files
// and manifest are kept in the build cache under the builder's version,
// and so is a refusal for good, answered from there. A draft refused on
// its packages is told so in their own words (save-builds.ts), and its
// frames keep their last working build. An open, a reload, a page that
// follows or resumes, a restored page, a write's own check and the turn's
// check never ask the builder to build again. An explicit ask (the
// agent's check, `build.check`, or publishing: `checked`, asked) asks
// again every refusal for good kept before it (`checkedExplicitly`); a
// "not now" is answered until its minute ends. A change asks once: of
// what the draft imports, of the App's approved packages, or a new
// builder version, each a key whose cache holds nothing yet. A restart of
// this object holds nothing: its next build asks once, the cache's when
// it was final.

/** How often a check waiting for the preview reads its reports again. */
const pollMs = 100;

/**
 * The pauses before a pass builds again the draft whose build stopped at
 * a bound (`page.build_slow`) while a page follows it, one per try
 * (`#buildsAgain`): each build is a whole compile, so a few, each longer.
 * Past them, its pages are told it didn't build.
 */
const slowRetryMs = [1000, 2000, 4000] as const;

/** Where the newest version's card picture tries are kept (`pictureTry`). */
const triesKey = "pictureTries";

/** How many captures a version's card picture gets. */
const pictureTries = 3;

/** How many model calls one capture's samples take: its page's first reads, and those they lead to. */
const callsPerTry = 2;

/** The newest version's card picture captures, and the model calls their samples took. */
interface PictureTries {
  readonly version: number;
  readonly tries: number;
  readonly calls: number;
}

/** Where the test stores the preview named are kept, by ID. */
const storesKey = "stores";

/**
 * How long the App's removal waits for a build under way before it leaves
 * the rest to the clock's next try (draft-erasures.ts).
 */
const discardWaitMs = 5000;

/**
 * Where the seed of the preview's test store is kept, and the schema it
 * holds (`testStore`).
 */
const testStoreKey = "testStore";

/** Where it is kept that the test data was emptied, and of which tables. */
const emptiedKey = "testDataEmptied";

/** The seed the test store is named by, and the schema it holds, if any. */
interface TestStoreState {
  seed: string;
  schema: string | null;
  /**
   * The seed a change the store couldn't take retired (`testStore`): a
   * call that read it goes on, on the store of `seed`, as no builder asked
   * for its test data to go. A builder's reset retires it too.
   */
  replaces?: string;
  /**
   * The schema a move of the store to it began (`#bringTestStore`), until
   * it is known to be done: a move whose answer never came (the object
   * evicted, the answer lost) is made again by the next call, which
   * changes nothing when the store took it.
   */
  moving?: string;
}

/**
 * Where the stores named before one store per seed are kept until each is
 * emptied (`#testStoreNow`), and the key that named their seed.
 */
const oldStoresKey = "oldStores";
const oldSeedKey = "seed";

/** How a test store refuses a change its records can't follow (`testStore`). */
const testStoreRefusals: ReadonlySet<string> = new Set([
  "migration.required",
  "migration.failed",
  "migration.invalid",
  "version.migration_fixtures_failed",
]);

/**
 * Refuses, as the store refuses a change it can't carry
 * (`migration.required`, naming the tables), bringing `store` to
 * `release`'s schema while the draft declares a migration from a schema
 * the store doesn't hold: written from the published schema, it doesn't
 * run from one the test data moved to since, and the plain change would
 * carry records the migration makes otherwise at publish.
 */
const requireMigrationsFrom = async (
  store: OpenStore,
  release: Release
): Promise<void> => {
  const declared = Object.values(release.app.migrations);
  if (declared.length === 0) {
    return;
  }
  const { schemaHash: held } = await store.beginMigration();
  if (held === null || held === release.manifest.schemaHash) {
    return;
  }
  const stranded = declared.filter(({ fromSchema }) => fromSchema !== held);
  if (stranded.length > 0) {
    throw migrationErrors.create("migration.required", {
      refused: stranded.map(({ table }) => ({ table })),
    });
  }
};

/** The ID of the test store App `app`'s preview names by `seed`. */
const testStoreIdOf = async (app: AppId, seed: string): Promise<string> =>
  `throwaway-${await sha256Hex(canonicalJson([app, seed]))}`;

/** What a refusal names of its tables, with something to say. */
const refusalTablesSchema = z.object({
  table: z.string().optional(),
  refused: z.array(z.object({ table: z.string() })).optional(),
  lacking: z.array(z.object({ table: z.string() })).optional(),
});

/**
 * The tables whose change `error`, a test store's refusal, names; all of
 * `tables` when it names none.
 */
const refusedTables = (error: unknown, tables: readonly string[]): string[] => {
  const details = refusalTablesSchema.safeParse(
    typeof error === "object" && error !== null
      ? Reflect.get(error, "details")
      : undefined
  );
  const named = details.success
    ? [
        ...(details.data.table === undefined ? [] : [details.data.table]),
        ...(details.data.refused ?? []).map(({ table }) => table),
        ...(details.data.lacking ?? []).map(({ table }) => table),
      ]
    : [];
  return [...new Set(named.length === 0 ? tables : named)];
};

/**
 * A build that was waited for and isn't there, nor why: the App was
 * removed under it, or its frame went as it was built.
 */
const unbuilt = (): Error =>
  new Error("The preview of the App's draft wasn't built.");

/**
 * What a frame of the preview opens on (`AppPreview.opened`): the build
 * to run, and whether it is the draft as it is now (`current`), an earlier
 * one while the draft's newer change still builds (`behind`), or the last
 * that built in place of one that doesn't (`fixing`); and whether the open
 * waited for its build, as none was kept (`waited`).
 */
export interface PreviewOpened {
  result: PreviewResult;
  state: "current" | "behind" | "fixing";
  waited: boolean;
}

/** A build of the draft (`prepare`): its line, and what its gate answered. */
interface Prepared {
  line: StageFields;
  answer: GateAnswer;
}

/** Whether the kept build `kept` serves the package file `sha256` (its refresh's names start with it). */
const namesPackageFile = (kept: PreviewResult, sha256: string): boolean =>
  Object.values(kept.refresh.packages).some(
    (name) => name.split("/").at(-1)?.split(".")[0] === sha256
  );

/** Every build as one that couldn't run, saying `why`: what a gate that threw answers. */
const unchecked = (why: string): GateBuilds => {
  const build = { status: "error" as const, diagnostics: [], error: why };
  return { pages: build, server: build, lint: build };
};

/** A write's stages in core before it reached the App's object. */
export interface WrittenStages {
  fields: StageFields;
  /** When it began, in core's clock. */
  startedAt: number;
}

export class AppPreview extends CoreObject {
  /**
   * The env of the object's own work: in it, this object is reached in
   * process, never through a stub (durable-objects.ts `withOwnObject`),
   * as its builds reach it for the App's packages (`packageModules`).
   */
  readonly #env = withOwnObject(this.env, this.ctx, this);
  /**
   * What the App's packages' builds and types left here
   * (`packageModules`, `prepareTypes`): what didn't come, held, and the
   * runs under way, so two that ask the same share one ask.
   */
  readonly #packageWork: PackageWork = newPackageWork();
  /**
   * Settles once every forgetting a recovery registered is done (`#recover`),
   * none while none runs: what a pass waits for before it begins (`#forgotten`).
   */
  #forgetting: Promise<null> | undefined;
  /** What the preview ran into (preview-reports.ts). */
  readonly #reports = new PreviewReports();
  /** What the draft's gate keeps (app-gate.ts). */
  readonly #gate = new GateStore(this.ctx);
  /**
   * The gate under way, of the draft at `revision`, begun at `generation`
   * (preview-results.ts `begin`): what it answers once done.
   */
  #building:
    | { revision: number; generation: number; answer: Promise<GateAnswer> }
    | undefined;
  /**
   * The pass under way, from its start, standing for the draft at
   * `revision`, until it begins that revision's gate (`#building`) or ends
   * without one: `decided` settles then. A check of that revision waits for
   * it, rather than ask another pass of the same draft (`#buildOf`).
   */
  #reading: { revision: number; decided: Promise<null> } | undefined;
  /** The draft's seals running here, and its recent failures (draft-seals.ts). */
  readonly #seals = new DraftSeals();

  /** The draft's builds for its frames (preview-results.ts). */
  readonly #results = new PreviewResults<Prepared>(
    this.ctx.storage.kv,
    async () => {
      await this.#deleteLetGo();
    }
  );
  /** The App's draft (draft-store.ts): its files, checkpoints and base. */
  #draft: DraftStore | undefined;
  /** The pages that follow the draft (draft-followers.ts). */
  readonly #followers = new DraftFollowers(this.ctx);
  /** Ends a pass's pause before building again (`#buildsAgain`): a write landed. */
  #landed: (() => void) | undefined;
  /**
   * Each write's stages in core, by the revision it landed at, for its
   * line (`#revised`): never another write's, a failed one's never kept.
   */
  readonly #written = new Map<number, WrittenStages>();
  /** Whether the stores named before one store per seed are being emptied. */
  #emptyingOld = false;
  /** The change of the test store under way, which the next waits for. */
  #testStoreTurn: Promise<null> = Promise.resolve(null);
  /** The App this object previews: the name it was made by. */
  get #app(): AppId {
    return appIdSchema.parse(this.ctx.id.name);
  }

  /** Sets the object's one alarm for the soonest of its duties: its draft's audit. */
  #wake(): void {
    wakeFor(this.ctx, [() => this.#draft?.nextWake() ?? null]);
  }

  /**
   * The App's draft, kept here (draft-store.ts): each change it lands is
   * told to the pages that follow it (draft-followers.ts) and built for
   * the preview.
   */
  #store(): DraftStore {
    if (this.#draft === undefined) {
      const app = this.#app;
      this.#draft = new DraftStore(
        this.ctx,
        this.#env,
        { kind: "app", id: app },
        {
          files: async (version) =>
            await appKind.versionFiles(this.#env, app, version),
          definition: async (version) =>
            await appKind.versionDefinition(this.#env, app, version),
        },
        (revision) => {
          this.ctx.waitUntil(this.#revised(revision));
        },
        () => {
          this.#wake();
        }
      );
      this.#wake();
    }
    return this.#draft;
  }

  /**
   * Tells the draft's followers it is at `revision` (draft-followers.ts),
   * at once, and builds it through the gate (`prepare`), then logs the
   * change's one line (`build.gate`), unsampled, with the App's ID and
   * revision and nothing else of it: the write's own stages (its tidy,
   * `tidyMs`, and `writeMs`, from its start in core to the moment it
   * landed), when its write noted them (`write`); every stage of the gate
   * that covered it (`preview.prepare`: its `outcome`, reading the draft,
   * sealing its server code, compiling its pages with the records read and
   * written, their type check, full, with its files, memory and whether
   * its isolate was cold, the server check, the lint and staging;
   * `buildMs`, its time here), and `builtRevision` when that gate was of
   * a later revision, which superseded this one; and `ms`, from the
   * landing until both were done.
   */
  async #revised(revision: number): Promise<void> {
    const landed = Date.now();
    this.#followers.tell(revision);
    this.#landed?.();
    const prepared = await this.prepare();
    const built = prepared?.line;
    // Its write's, kept as the write answered, by now; those of revisions
    // before it (a write answered again) go with it.
    const write = this.#written.get(revision);
    for (const kept of this.#written.keys()) {
      if (kept <= revision) {
        this.#written.delete(kept);
      }
    }
    const {
      appId: _app,
      revision: builtRevision,
      ms: buildMs,
      ...stages
    } = built ?? {};
    log.info("build.gate", {
      appId: this.#app,
      revision,
      // Of a later revision: the build folded this change into the next.
      ...(builtRevision === undefined || builtRevision === revision
        ? {}
        : { builtRevision }),
      ...(write === undefined
        ? {}
        : { ...write.fields, writeMs: landed - write.startedAt }),
      // Nothing built for it: built already, or the build failed first.
      ...(built === undefined ? { outcome: "none" } : { ...stages, buildMs }),
      ms: Date.now() - landed,
    });
  }

  /** The draft as stored here now (draft-store.ts `stored`). */
  #stored(): DraftState {
    return this.#store().stored();
  }

  /**
   * The version `draft`, as stored here, is over: its own base, or, never
   * written (revision 0), what it reads as now, the version live or,
   * while none is, the one the App was made with (draft-store.ts `Live`).
   */
  async #base(draft: DraftState): Promise<number | null> {
    if (draft.revision > 0) {
      return draft.base;
    }
    const live = await liveOf(this.#env, this.#app);
    return live.version ?? live.madeWith;
  }

  async draftMeta(live: Live): Promise<DraftMeta> {
    return await this.#store().draft(live);
  }

  async files(live: Live): Promise<DraftFiles> {
    return await this.#store().files(live);
  }

  async file(live: Live, path: string): Promise<DraftFile> {
    return await this.#store().file(live, path);
  }

  async state(live: Live): Promise<DraftState> {
    return await this.#store().state(live);
  }

  async checkpointState(live: Live, number: number): Promise<DraftState> {
    return await this.#store().checkpointState(live, number);
  }

  async write(
    live: Live,
    writer: Writer,
    change: DraftChange,
    /** The write's stages in core so far, for its line (`#revised`). */
    written?: WrittenStages
  ): Promise<DraftMeta> {
    const meta = await this.#store().write(live, writer, change);
    if (written !== undefined) {
      this.#written.set(meta.revision, written);
    }
    return meta;
  }

  async restore(
    live: Live,
    by: Who,
    restored: { from: Restored; over: number; key: string }
  ): Promise<DraftCheckpoint> {
    return await this.#store().restore(live, by, restored);
  }

  async discardDraft(
    live: Live,
    by: Who,
    discarded: { over: number; key: string }
  ): Promise<number> {
    return await this.#store().discard(live, by, discarded);
  }

  async checkpoints(live: Live, before?: number): Promise<DraftCheckpoint[]> {
    return await this.#store().checkpoints(live, before);
  }

  async keepMade(live: Live, writer: Writer, key: string): Promise<void> {
    await this.#store().keepMade(live, writer, key);
  }

  async chats(live: Live, workspaceId: string): Promise<string[]> {
    return await this.#store().chats(live, workspaceId);
  }

  /**
   * What is live changed (a publish that just landed): the draft follows
   * it (draft-store.ts), and, while a page follows it, is built for it,
   * so a preview showing the App's version it is over takes the new one
   * (`#tellBuilt`), a draft never written too, which moves on no revision.
   * With nobody following, the next page to follow or open builds it.
   */
  async activated(live: Live): Promise<void> {
    await this.#store().activated(live);
    if (this.#followers.followed()) {
      this.ctx.waitUntil(this.prepare());
    }
  }

  async claim(
    live: Live,
    by: Who,
    claimed: { over: number; key: string }
  ): Promise<boolean> {
    return await this.#store().claim(live, by, claimed);
  }

  /** Hands what the draft audited to the log, while any is left. */
  override async alarm(): Promise<void> {
    await this.#store().drainAudit(loneNotesPerDrain);
  }

  /**
   * A page of the person the request names follows the App's draft
   * (draft-followers.ts): core's Worker's socket, once core checked they
   * build the App (drafts-rpc.ts). What it hears is brought up to the
   * draft (`#resume`), unless a pass pauses to build it again
   * (`#buildsAgain`), which tells every page how it ended.
   */
  override fetch(request: Request): Response {
    const followed = this.#followers.follow(request);
    if (this.#landed === undefined) {
      this.ctx.waitUntil(this.#resume());
    }
    return followed;
  }

  /**
   * Brings what the draft's pages hear up to the draft as it is now, as a
   * page follows it: what was built while none followed (a version gone
   * live under a draft that changes nothing, whose build ran only while a
   * page followed, `activated`), and what an object restarted (a deploy,
   * an eviction, which closes the pages' sockets, so they follow again)
   * lost of a build under way, or of its pauses before it is built again
   * (`#buildsAgain`). The build kept, when it is the draft as it is now
   * and this release didn't refuse it, is told, which is nothing when it
   * is what the pages heard last; built again by nobody, a release's
   * build too (`opened`). Anything else is built.
   */
  async #resume(): Promise<void> {
    if (this.#results.discarded || draftErased(this.ctx.storage)) {
      return;
    }
    try {
      await this.#refusalRestored();
      const { revision } = this.#stored();
      const kept = await this.#kept();
      if (
        this.#results.failure(revision)?.own !== true &&
        kept !== undefined &&
        (await this.#builtFor(kept, revision))
      ) {
        await this.#tellBuilt();
        return;
      }
    } catch (error) {
      log.warn("preview.unresumed", {
        appId: this.#app,
        ...errorFields(error),
      });
      return;
    }
    await this.prepare();
  }

  // oxlint-disable-next-line class-methods-use-this -- the Hibernation API's handler
  override webSocketMessage(socket: WebSocket): void {
    watcherHandlers.message(socket);
  }

  // oxlint-disable-next-line class-methods-use-this -- the Hibernation API's handler
  override webSocketClose(socket: WebSocket, code: number): void {
    watcherHandlers.close(socket, code);
  }

  // oxlint-disable-next-line class-methods-use-this -- the Hibernation API's handler
  override webSocketError(socket: WebSocket): void {
    watcherHandlers.error(socket);
  }

  /**
   * The seed the preview's test store is named by (`testStore`), and what
   * it holds; made on first use, and then the stores named before this
   * one store per seed (by their schema, too) are emptied and forgotten,
   * their test data not carried.
   */
  #testStoreNow(): TestStoreState {
    const { kv } = this.ctx.storage;
    const kept = kv.get<TestStoreState>(testStoreKey);
    if (kept !== undefined) {
      return kept;
    }
    const made = { seed: crypto.randomUUID(), schema: null };
    kv.put(testStoreKey, made);
    kv.delete(oldSeedKey);
    kv.put(oldStoresKey, kv.get<string[]>(storesKey) ?? []);
    this.#emptyOld();
    return made;
  }

  /**
   * Empties the stores named before one store per seed (`#testStoreNow`),
   * in the background, one run at a time: what a failure leaves is
   * emptied by the next call's run, and stays named meanwhile, so erasure
   * reaches it.
   */
  #emptyOld(): void {
    const old = this.ctx.storage.kv.get<string[]>(oldStoresKey) ?? [];
    if (old.length === 0 || this.#emptyingOld) {
      return;
    }
    this.#emptyingOld = true;
    this.ctx.waitUntil(
      (async () => {
        try {
          await this.#emptyAfter(old);
        } finally {
          this.#emptyingOld = false;
        }
      })()
    );
  }

  /**
   * What a call of the preview runs on now (draft-runs.ts): the build it
   * shows now (its revision, whether it is the draft's own, and what its
   * calls run on), the one an open hands out (`opened`), and the seed its
   * test store is named by. With no build kept, and the draft's gate
   * passed with no page to show (an App of server code alone,
   * `#pagelessRun`): the draft itself.
   * A call never waits for a build: with none kept, or the one kept found
   * missing a file of its packages (`packageFilesGone`, `dropKeptFrame`),
   * it is refused at once, with why the draft's build failed, or else as
   * still being prepared
   * (`page.build_slow`) while the build it starts runs, for the frame's
   * update or the next open to hand out.
   */
  async run(): Promise<{
    shown: {
      revision: number;
      own: boolean;
      current: boolean;
      run: BuildRun | undefined;
    };
    seed: string;
  }> {
    this.#reports.opened();
    const stored = this.#stored();
    const { revision } = stored;
    const pageless = await this.#pagelessRun(revision);
    if (pageless !== undefined) {
      const { seed } = this.#testStoreNow();
      this.#emptyOld();
      return {
        shown: {
          revision,
          own: changesAnything(stored),
          current: true,
          run: pageless.run,
        },
        seed,
      };
    }
    // Not one whose package files a call or a frame found gone (`#recover`).
    const shown = this.#results.trusted();
    if (shown === undefined) {
      // The draft's own failure, the same at every try, ends the call's
      // retries; any other (a build that ended unchecked) is built again,
      // joining a build under way rather than starting a second one
      // (preview-results.ts `prepare`).
      const failed = this.#results.failure(revision);
      if (failed?.own === true) {
        throw failed.error;
      }
      this.ctx.waitUntil(this.prepare());
      throw pageErrors.create("page.build_slow");
    }
    const { seed } = this.#testStoreNow();
    this.#emptyOld();
    return {
      shown: {
        revision: shown.revision,
        own: shown.refresh.appVersion === undefined,
        current:
          this.#results.failure(revision)?.own !== true &&
          (await this.#builtFor(shown, revision)),
        run: shown.run,
      },
      seed,
    };
  }

  /** Whether the calls of the draft at `revision` run on its server code alone (`#pagelessRun`). */
  #pageless(revision: number): boolean {
    const failed = this.#results.failure(revision);
    return (
      this.#results.kept() === undefined &&
      this.#stored().revision === revision &&
      failed?.own === true &&
      isExpectedError(failed.error) &&
      failed.error.code === "page.not_found"
    );
  }

  /**
   * What the calls of the draft at `revision` run on while its gate passed
   * it with no page to show (`page.not_found`, `#gateNow`) and no build is
   * kept at all: its server code, sealed as the gate sealed it, read back
   * (`#keptSeal`; one swept since is sealed again in the background). An
   * App of server code alone is called all the same, by the agent and the
   * test data. Undefined otherwise: a build
   * kept is what the preview shows, and its calls run that, even after a
   * change that deleted every page; or once the draft moved past
   * `revision`.
   */
  async #pagelessRun(
    revision: number
  ): Promise<{ run: BuildRun | undefined } | undefined> {
    if (!this.#pageless(revision)) {
      return undefined;
    }
    const draft = this.#stored();
    const built = await draftBuildRun(
      this.#env,
      this.#app,
      await this.#shownOf(draft),
      this.#keptSeal
    );
    return { run: built?.run };
  }

  /**
   * The draft's seal as R2 keeps it, read and never made within a call:
   * one swept since is sealed again in the background, shared by every ask
   * while it runs (`DraftSeals`), and the call answered as still being
   * prepared (`page.build_slow`), which its caller sends again.
   */
  readonly #keptSeal = async (env: Env, seal: DraftSeal): Promise<string> => {
    const kept = await keptRelease(env, await draftSealKey(env, seal), seal);
    if (kept !== undefined) {
      return kept.text;
    }
    this.ctx.waitUntil(
      (async () => {
        try {
          await this.#sealer(env, seal);
        } catch (error) {
          log.warn("preview.unsealed", {
            appId: this.#app,
            ...errorFields(error),
          });
        }
      })()
    );
    throw pageErrors.create("page.build_slow");
  };

  /**
   * What the preview shows, which a viewer has open now: the draft, over
   * the version it began from; while the draft changes nothing (none
   * written yet, or published or discarded), the version it
   * is over (the live one), at the draft's revision, so the
   * preview always shows the App and the draft's next write comes into
   * the frame showing it. `app.not_running` only for an App with no
   * version and no changes, with nothing to show.
   */
  async draft(): Promise<DraftState> {
    this.#reports.opened();
    return await this.#shownOf(this.#stored());
  }

  /** What the preview shows of `draft`, the App's draft as read (`draft`). */
  async #shownOf(draft: DraftState): Promise<DraftState> {
    if (changesAnything(draft)) {
      return draft;
    }
    const base = await this.#base(draft);
    if (base === null) {
      throw appErrors.create("app.not_running");
    }
    return { base, changes: {}, definition: null, revision: draft.revision };
  }

  /** Runs `work` after every test-store change asked before it. */
  async #inTurn<T>(work: () => Promise<T>): Promise<T> {
    const before = this.#testStoreTurn;
    const { promise, resolve } = Promise.withResolvers<null>();
    this.#testStoreTurn = promise;
    try {
      await before;
      return await work();
    } finally {
      resolve(null);
    }
  }

  /**
   * The ID of the preview's test store for a call that read `seed` and
   * runs the build shown at `revision`, of schema `schema` (draft-runs.ts
   * `testSchemaOf`): one store per seed, kept so a reset or the App's
   * removal empties it. One change at a time, a reset among them, so:
   *
   * - a call that read a seed since a builder reset the test data is
   *   refused (`app.preview_outdated`): it never writes into the store
   *   after; one that read it before a change emptied it goes on, on the
   *   new store;
   * - only the build the preview shows (`run`) moves the store to another
   *   schema, by the path a publish takes (app-schema.ts): its migrations
   *   from the schema the store holds, then the schema applied, the
   *   records carried as the App's own would be, back too: what the
   *   build doesn't have goes from the test data. A call of another build
   *   is refused (`app.preview_outdated`);
   * - a change the store refuses (one that needs a migration the draft
   *   lacks, or whose migration fails) does what a reset does: a new seed,
   *   an empty store on the draft's schema, every store before emptied
   *   (a failure logged, what is left emptied by the next reset or the
   *   App's removal), and which tables' change it was kept for the
   *   builders (`testDataEmptied`) and the agent's next check.
   */
  async testStore({
    seed,
    revision,
    schema,
  }: {
    seed: string;
    revision: number;
    schema: string;
  }): Promise<string> {
    return await this.#inTurn(async () => {
      const now = this.#testStoreNow();
      if (seed !== now.seed && seed !== now.replaces) {
        throw appErrors.create("app.preview_outdated");
      }
      const storeId = await testStoreIdOf(this.#app, now.seed);
      if (now.schema === schema && now.moving === undefined) {
        return storeId;
      }
      const shown = this.#results.trusted();
      const pageless = await this.#pagelessRun(revision);
      const kept = shown?.revision === revision ? shown.run : undefined;
      const run = pageless === undefined ? kept : pageless.run;
      const release =
        run === undefined
          ? undefined
          : await releaseOfRun(this.#env, this.#app, run);
      if (
        run === undefined ||
        release === undefined ||
        (await testSchemaOf(release, run.ids)) !== schema
      ) {
        throw appErrors.create("app.preview_outdated");
      }
      return await this.#bringTestStore(
        storeId,
        { release, ids: run.ids },
        {
          seed: now.seed,
          schema,
          revision,
        }
      );
    });
  }

  /**
   * Brings test store `storeId`, of `seed`, to the schema of `drafted`
   * (`testStore`): none made for a schema without tables while there is
   * none yet.
   */
  async #bringTestStore(
    storeId: string,
    { release, ids }: { release: Release; ids: SchemaIds },
    {
      seed,
      schema,
      revision,
    }: TestStoreState & { schema: string; revision: number }
  ): Promise<string> {
    const { kv } = this.ctx.storage;
    const tables = Object.keys(release.app.schema.tables);
    if (tables.length === 0 && this.#testStoreNow().schema === null) {
      kv.put(testStoreKey, { ...this.#testStoreNow(), seed, schema });
      return storeId;
    }
    const change = {
      manifest: manifestText(release.app.schema),
      ids,
      answers: release.app.answers ?? [],
      actor: {
        type: "app" as const,
        appId: this.#app,
        part: "server" as const,
      },
    };
    const store = await this.#madeTestStore(storeId);
    const before = this.#testStoreNow();
    // Marked before the store is asked, cleared once it answered.
    kv.put(testStoreKey, { ...before, seed, moving: schema });
    try {
      await requireMigrationsFrom(store, release);
      const migration = await runMigrations(this.#env, store, release, ids);
      await store.applySchema({
        ...change,
        ...(migration === undefined ? {} : { migration }),
      });
      const { moving: _done, ...moved } = this.#testStoreNow();
      kv.put(testStoreKey, { ...moved, seed, schema });
      return storeId;
    } catch (error) {
      const code = isExpectedError(error) ? error.code : "";
      // A record written as it moved: the next call moves it again.
      if (code === "migration.busy") {
        throw appErrors.create("app.preview_outdated");
      }
      // One the store made empty for this seed holds nothing to keep: its
      // refusal is the draft's own, and no new seed is named for it.
      if (!testStoreRefusals.has(code) || before.schema === null) {
        throw error;
      }
      const emptied = refusedTables(error, tables);
      const next = crypto.randomUUID();
      kv.put(testStoreKey, { seed: next, schema: null, replaces: seed });
      this.ctx.waitUntil(this.#emptyAfter(kv.get<string[]>(storesKey) ?? []));
      const fresh = await testStoreIdOf(this.#app, next);
      const made = await this.#madeTestStore(fresh);
      await made.applySchema(change);
      kv.put(testStoreKey, { seed: next, schema, replaces: seed });
      kv.put(emptiedKey, { id: crypto.randomUUID(), tables: emptied });
      this.#reports.report(revision, {
        source: "server",
        at: emptied.join(", "),
        kind: "warning",
        message: `The test data was emptied: the change to ${emptied.join(", ")} couldn't keep its records.`,
      });
      return fresh;
    }
  }

  /**
   * Test store `storeId`, named by the preview before it is first touched
   * (so a reset or the App's removal empties it) and admitted as one
   * (`DataStore.keepThrowaway`, which refuses a listed store and one
   * emptied for good).
   */
  async #madeTestStore(storeId: string): Promise<OpenStore> {
    const id = storeIdSchema.parse(storeId);
    const { kv } = this.ctx.storage;
    const stores = kv.get<string[]>(storesKey) ?? [];
    if (!stores.includes(id)) {
      kv.put(storesKey, [...stores, id]);
    }
    await keepThrowawayStore(this.#env, id);
    return throwawayStore(this.#env, id);
  }

  /**
   * That the preview's test data was emptied as the draft's data model
   * changed, and of which tables (`testStore`): null since its last reset.
   */
  async testDataEmptied(): Promise<TestDataEmptied | null> {
    const { kv } = this.ctx.storage;
    const emptied = kv.get<TestDataEmptied>(emptiedKey);
    if (emptied === undefined) {
      return null;
    }
    // Test data added again since: nothing is empty any more.
    const { seed } = this.#testStoreNow();
    const id = storeIdSchema.parse(await testStoreIdOf(this.#app, seed));
    const facts = await throwawayStore(this.#env, id).tableFacts();
    if (Object.values(facts).some(({ records }) => records > 0)) {
      kv.delete(emptiedKey);
      return null;
    }
    return emptied;
  }

  /**
   * Clears the preview's test data for everyone, in turn with every
   * change of its test store (`testStore`): a new seed, so the next call
   * names a new, empty store, and every store it named emptied for good
   * (`DataStore.emptyThrowaway`), a call under way on one refused. Core
   * checks the caller builds the App, and audits it, first
   * (app-preview-rpc.ts).
   */
  async resetData(): Promise<void> {
    await this.#inTurn(async () => {
      const { kv } = this.ctx.storage;
      kv.put(testStoreKey, { seed: crypto.randomUUID(), schema: null });
      kv.delete(emptiedKey);
      await this.#emptyStores(kv.get<string[]>(storesKey) ?? []);
    });
  }

  /**
   * Empties `storeIds`, test stores the preview named, forgetting each
   * once it is.
   */
  async #emptyStores(storeIds: readonly string[]): Promise<void> {
    const { kv } = this.ctx.storage;
    for (const storeId of storeIds) {
      // oxlint-disable-next-line no-await-in-loop -- one store at a time
      await emptyThrowawayStore(this.#env, storeIdSchema.parse(storeId));
      for (const key of [storesKey, oldStoresKey]) {
        const left = (kv.get<string[]>(key) ?? []).filter(
          (kept) => kept !== storeId
        );
        kv.put(key, left);
      }
    }
  }

  /**
   * `#emptyStores` once the preview moved on from them (`testStore`): a
   * failure is logged, and what is left stays named, for the next reset
   * or the App's removal to empty.
   */
  async #emptyAfter(storeIds: readonly string[]): Promise<void> {
    try {
      await this.#emptyStores(storeIds);
    } catch (error) {
      log.warn("preview.test_stores_left", {
        appId: this.#app,
        ...errorFields(error),
      });
    }
  }

  /** Counts a capture of `version`'s card picture: false when none is left. */
  pictureTry(version: number): boolean {
    const kept = this.#pictureTries(version);
    if (kept.tries >= pictureTries) {
      return false;
    }
    this.ctx.storage.kv.put<PictureTries>(triesKey, {
      ...kept,
      tries: kept.tries + 1,
    });
    return true;
  }

  /**
   * The made-up records of the queries `asked.version`'s picture read
   * (app-picture-samples.ts): undefined when they couldn't be written, or
   * its captures have spent their {@link callsPerTry} calls each.
   */
  async pictureSamples(
    asked: SamplesAsked
  ): Promise<Record<string, AppAnswer> | undefined> {
    const kept = this.#pictureTries(asked.version);
    if (kept.calls >= kept.tries * callsPerTry) {
      return undefined;
    }
    this.ctx.storage.kv.put<PictureTries>(triesKey, {
      ...kept,
      calls: kept.calls + 1,
    });
    return await generatedSamples(this.#env, asked);
  }

  #pictureTries(version: number): PictureTries {
    const kept = this.ctx.storage.kv.get<PictureTries>(triesKey);
    return kept?.version === version ? kept : { version, tries: 0, calls: 0 };
  }

  /**
   * Forgets `personId` in every test store the preview named, as an App's
   * own store forgets them (`StoreHost.forgetPerson`): an admin erased
   * them (person-erasure.ts). A store emptied for good holds nothing.
   */
  async forgetPerson(personId: string): Promise<void> {
    for (const storeId of this.ctx.storage.kv.get<string[]>(storesKey) ?? []) {
      const id = storeIdSchema.parse(storeId);
      try {
        // oxlint-disable-next-line no-await-in-loop -- one store at a time
        await inJurisdiction(this.#env, this.#env.DATA_STORES)
          .getByName(id)
          .forgetPerson(id, personId);
      } catch (error) {
        if (dataErrors.codeOf(error) !== "data.fixture_discarded") {
          throw error;
        }
      }
    }
  }

  /**
   * Discards everything the preview holds, its test data first, the App's
   * sealed drafts, its builds and its draft: its App was removed. A build
   * under way keeps nothing, and is waited for a while, so what it staged
   * is deleted too.
   */
  async discard(): Promise<void> {
    // Its draft erased first and for good, marked so in the same
    // transaction, so a call under way writes nothing after (draft-store.ts
    // `erase`), however the rest goes; a failure of the rest leaves the
    // whole owed, for the clock (draft-erasures.ts).
    await this.#store().erase();
    this.#followers.end("The App is gone.");
    // Once the build under way ended, so nothing is staged after: every
    // frame it names, then every module of its preview's scope. Its
    // records go only after (below), so the clock's next try deletes what
    // a failure left, or what a build still running stages.
    if (!(await this.#results.discard(discardWaitMs))) {
      throw new Error("The App's preview is still building.");
    }
    await deletePreviewBuilds(this.#env, this.#app, {
      artifacts: this.#results.named(),
      modules: [],
    });
    await deletePreviewModules(this.#env, this.#app);
    this.#gate.erase();
    await this.#inTurn(async () => {
      await this.#emptyStores(
        this.ctx.storage.kv.get<string[]>(storesKey) ?? []
      );
    });
    await this.#seals.forget(this.#env, this.#app);
    this.#reports.drop();
    for (const [key] of this.ctx.storage.kv.list()) {
      if (!isDraftErasure(key)) {
        this.ctx.storage.kv.delete(key);
      }
    }
  }

  /**
   * The entry of the App's draft `draft` sealed (draft-seals.ts): kept in
   * R2, or sealed here once for everyone who asks for it meanwhile, and
   * kept. Its key is worked out here, from what is sealed; the caller
   * checks the asker builds the App, and loads what this answers
   * (draft-runs.ts). Throws as the seal does.
   */
  async seal(draft: Omit<DraftSeal, "app">): Promise<string> {
    return await this.#seals.seal(this.#env, { ...draft, app: this.#app });
  }

  /**
   * Forgets every verdict of the draft, and what was built of it: it is
   * built again. What decides them (the App's approved packages) may have
   * changed under the same revision: a build under way keeps nothing, and
   * the draft is built again after it; the build kept stays while it is
   * still approved (`#kept`).
   */
  #dropVerdicts(): void {
    this.#results.drop();
    this.#gate.dropVerdicts();
  }

  /**
   * Builds what the preview shows now through the gate (app-gate.ts),
   * unless it is built already: told by every change of the App's draft
   * and of its approved packages (drafts.ts `preparePreview`), so that
   * opening the preview, calling it, taking its update or looking up its
   * verdict reads what was built rather than builds it. Answers once the
   * draft as it is now is built, with its line and what its gate answered
   * (undefined when it was built already, or the App went). One build at
   * a time: changes while one runs fold into one build of the newest
   * revision (preview-results.ts). With `packages`, what changed is the
   * App's approved packages, which its builds bundle: built anew at the
   * draft's revision, every verdict before forgotten.
   */
  /**
   * Builds the draft anew once its App's packages were approved (graph
   * `graphHash`), as their change asks, and, where their types weren't
   * kept as it began, makes them ready (packages/build.ts
   * `preparePackageTypes`) and builds it again with them: the draft's
   * check converges to the typed verdict within moments of the approval,
   * with no edit. Run in the background, never on the approving person's
   * way; a preparation that fails is logged, and the next check starts it
   * again.
   */
  async packagesApproved(graphHash: string): Promise<void> {
    const kept = await packageTypesKept(this.#env, this.#app, graphHash);
    await this.prepare({ packages: true });
    if (kept) {
      return;
    }
    try {
      await preparePackageTypes(
        this.#env,
        this.#packageWork,
        this.#app,
        graphHash
      );
    } catch (error) {
      log.warn("packages.types_not_ready", {
        appId: this.#app,
        graphHash,
        ...errorFields(error),
      });
      return;
    }
    // Their verdicts again, with the types: what the builder answered of
    // the builds a moment ago stays, a final refusal kept, its "not now"
    // held.
    await this.prepare({ types: true });
  }

  /**
   * Builds what the preview shows again once a file its server code loads
   * was found gone from where core keeps the builder's (packages/files.ts),
   * as the seal's reader reports it (draft-seals.ts): the manifests that
   * named it (`manifests`), as its builds read them (`#recover`). The same
   * fact as a frame's file found gone (`dropKeptFrame`): what calls run on
   * (`run`), the build kept or, with none, the draft's server code alone
   * (`#pageless`), can't be used, and is handed out no more. Decided
   * before anything is awaited: with nothing handed out (a recovery took
   * it already), it changes nothing, and answers once the forgetting under
   * way, if any, is done, so every call that finds a file gone at once
   * makes one recovery, and a call after it waits for its build.
   */
  async packageFilesGone(manifests: readonly (string | null)[]): Promise<void> {
    if (
      this.#results.trusted() === undefined &&
      !this.#pageless(this.#stored().revision)
    ) {
      await this.#forgotten();
      return;
    }
    await this.#recover(manifests);
  }

  /**
   * Builds what the preview shows again once a file of its packages was
   * found gone: that cache swept it. The manifests that named it, as its
   * builds read them (`manifests`), are forgotten (packages/build.ts
   * `forgetManifests`), so the build after asks the builder again, which
   * puts the files again, and it seals again; then, for a file of the
   * build kept's frame, that frame (`frame`) is deleted. Before anything
   * is awaited, a build under way is made to keep nothing
   * (preview-results.ts `drop`, which also takes the draft's server code
   * alone from calls, `#pageless`), and the build kept is handed out no
   * more (`distrustKept`): so every other report of a file of it, a
   * frame's or a call's, finds nothing to recover, and no build begins
   * before the forgetting is done (`#forgetting`, `#readThenBuild`). A
   * report of nothing to forget joins the forgetting under way. Once
   * forgotten, the draft's verdicts are dropped and it is built again, an
   * ask like any other: the builder's "not now" held under a minute
   * answers again (packages/build.ts `unlessHeld`). A manifest that
   * couldn't be forgotten changes nothing: the frame, the verdicts and the
   * build kept, handed out again, stay as they were, and the next report
   * tries again. Answers once its forgetting is done.
   */
  async #recover(
    manifests: readonly (string | null)[],
    frame?: string
  ): Promise<void> {
    const named = manifests.filter((key): key is string => key !== null);
    if (named.length === 0 && frame === undefined) {
      await this.#forgotten();
      return;
    }
    this.#results.drop();
    const trustAgain = this.#results.distrustKept();
    const forgetting = (async () => {
      // The manifests first: an object that restarts between the two
      // leaves the frame, whose next ask for the file recovers again,
      // never a frame gone whose next build reads them still.
      if (!(await forgetManifests(this.#env, named))) {
        // As if never told: the build kept is handed out as it was, and
        // the next 404 of a file of it tries again.
        trustAgain();
        return false;
      }
      if (frame !== undefined) {
        try {
          await this.#env.FILES.delete(frameKey(frame));
        } catch (error) {
          // Built again all the same: the build kept is handed out no
          // more, and the build after stages its own frame.
          log.warn("preview.frame_not_let_go", {
            appId: this.#app,
            ...errorFields(error),
          });
        }
      }
      this.#gate.dropVerdicts();
      return true;
    })();
    const before = this.#forgetting;
    const settled = Promise.withResolvers<null>();
    this.#forgetting = settled.promise;
    this.ctx.waitUntil(
      (async () => {
        await Promise.all([before, forgetting]);
        if (this.#forgetting === settled.promise) {
          this.#forgetting = undefined;
        }
        settled.resolve(null);
      })()
    );
    this.ctx.waitUntil(
      (async () => {
        try {
          if (await forgetting) {
            await this.prepare();
          }
        } catch (error) {
          log.warn("preview.not_built_again", {
            appId: this.#app,
            ...errorFields(error),
          });
        }
      })()
    );
    await this.#forgotten();
  }

  /** Once every forgetting a recovery registered is done (`#recover`), the newest registered while this waited included. */
  async #forgotten(): Promise<void> {
    while (this.#forgetting !== undefined) {
      // oxlint-disable-next-line no-await-in-loop -- until none registered while it waited
      await this.#forgetting;
    }
  }

  /**
   * Whether the types of the App's approved packages are kept, once made
   * here (packages/build.ts `preparedInBackground`): the making under way
   * waited for, else one started, the builder's "not now" held under a
   * minute answered as held, never asking it. False where it has none, or they
   * can't be had or read now (logged).
   */
  async #typesMade(): Promise<boolean> {
    try {
      const graphHash = await latestApproval(this.#env, {
        type: "app",
        id: this.#app,
      });
      if (graphHash === undefined) {
        return false;
      }
      await preparedInBackground(
        this.#env,
        this.#packageWork,
        this.#app,
        graphHash
      );
      return await packageTypesKept(this.#env, this.#app, graphHash);
    } catch (error) {
      log.warn("packages.types_unread", {
        appId: this.#app,
        ...errorFields(error),
      });
      return false;
    }
  }

  /**
   * The App's approved graph `graphHash` (`lock`) built for `target` down
   * to what is taken of it (`imports`), here, whoever asks
   * (packages/build.ts `bundleHeld`) by builder version `version`, the
   * same build asked at once shared (`#packageWork`).
   */
  async packageModules(
    version: string,
    graphHash: string,
    lock: GraspLock,
    target: PackageTarget,
    imports: PackageImports
  ): Promise<string> {
    return await bundleHeld(
      this.#env,
      this.#packageWork,
      version,
      graphHash,
      lock,
      target,
      imports
    );
  }

  /** Makes graph `graphHash`'s package types ready here (packages/build.ts `preparedInBackground`), whoever asks. */
  async prepareTypes(graphHash: string): Promise<void> {
    await preparedInBackground(
      this.#env,
      this.#packageWork,
      this.#app,
      graphHash
    );
  }

  async prepare({
    packages,
    types,
  }: { packages?: true; types?: true } = {}): Promise<Prepared | undefined> {
    if (packages === true || types === true) {
      this.#dropVerdicts();
    }
    return await this.#results.prepare(async () => {
      let prepared = await this.#buildNow();
      for (const pause of slowRetryMs) {
        // oxlint-disable-next-line no-await-in-loop -- one pause, then one build, at a time
        if (!(await this.#buildsAgain(pause))) {
          break;
        }
        // oxlint-disable-next-line no-await-in-loop -- see above
        prepared = await this.#buildNow();
      }
      await this.#tellBuilt();
      return prepared;
    });
  }

  /** A pass's build (`#prepareNow`), never throwing: one whose draft or staging couldn't be read says so. */
  async #buildNow(): Promise<Prepared | undefined> {
    try {
      return await this.#prepareNow();
    } catch (error) {
      // The draft or its staging couldn't be read: the next to ask builds.
      log.warn("preview.unprepared", {
        appId: this.#app,
        ...errorFields(error),
      });
      const { revision } = this.#stored();
      return {
        line: { appId: this.#app, revision, outcome: "unread" },
        answer: {
          revision,
          outcome: "unchecked",
          builds: unchecked("The draft couldn't be read now: check again."),
        },
      };
    }
  }

  /**
   * Whether the pass builds the draft again, after `pause`: its build
   * stopped at a bound (`page.build_slow`, not its code's own failure)
   * while a page follows, and no write landed in the pause, which ends it
   * at once and is built by the pass after.
   */
  async #buildsAgain(pause: number): Promise<boolean> {
    const { revision } = this.#stored();
    const failed = this.#results.failure(revision);
    if (failed === undefined || failed.own || !this.#followers.followed()) {
      return false;
    }
    const landed = Promise.withResolvers<null>();
    this.#landed = () => {
      landed.resolve(null);
    };
    try {
      await Promise.race([scheduler.wait(pause), landed.promise]);
    } finally {
      this.#landed = undefined;
    }
    return this.#stored().revision === revision;
  }

  /**
   * Tells the pages that follow the draft what its preview settled of the
   * draft's revision now, once a pass ended (draft-followers.ts), so an
   * open frame takes it without asking: the build kept, once it is the
   * draft as it is now (`#builtFor`); or why the draft's own code doesn't
   * build, its frames keeping the last build that did; nothing while it
   * builds. A build that stopped at a bound (`page.build_slow`) is told
   * once the pass built it again a few times (`#buildsAgain`). The same as
   * the latest telling is told nobody (draft-followers.ts), so a pass that
   * settled nothing new tells nothing, after a restart too. What a write
   * landed while it looked is that write's pass's to tell. Never throws: a
   * telling lost is told by the next pass, or read as the page follows
   * again.
   */
  async #tellBuilt(): Promise<void> {
    if (this.#results.discarded || draftErased(this.ctx.storage)) {
      return;
    }
    try {
      const { revision } = this.#stored();
      const failed = this.#results.failure(revision);
      const kept = await this.#kept();
      let told: PreviewTold | undefined;
      if (
        failed?.own !== true &&
        kept !== undefined &&
        (await this.#builtFor(kept, revision))
      ) {
        told = { refresh: kept.refresh };
      } else if (failed !== undefined) {
        told = {
          failed: isExpectedError(failed.error) ? failed.error.code : "error",
        };
      }
      // A newer write landed as it looked: never told over that one's.
      if (told === undefined || this.#stored().revision !== revision) {
        return;
      }
      this.#followers.tell(revision, told);
    } catch (error) {
      log.warn("preview.untold", { appId: this.#app, ...errorFields(error) });
    }
  }

  /**
   * Deletes what of the builds let go of no other build names, once they
   * may go (preview-results.ts `due`). Their notes go only once deleted,
   * so the next pass tries again what failed. Run after each pass's
   * answers, before the next pass (preview-results.ts `prepare`), so it
   * delays no answer and deletes nothing a pass stages. Never throws.
   * First, the build kept holds its sealed server code (`holdSeal`); one
   * whose seal the sweep took before it is let go of, so the next open
   * builds again.
   */
  async #deleteLetGo(): Promise<void> {
    try {
      const kept = this.#results.kept();
      if (
        !this.#results.discarded &&
        kept?.run !== undefined &&
        !(await holdSeal(this.#env, kept.run.seal))
      ) {
        this.#results.letGoKept();
      }
      const due = this.#results.discarded
        ? undefined
        : this.#results.due(Date.now());
      if (due !== undefined) {
        await deletePreviewBuilds(this.#env, this.#app, due);
        this.#results.deleted(due.gone);
      }
    } catch (error) {
      log.warn("preview.let_go_undeleted", {
        appId: this.#app,
        ...errorFields(error),
      });
    }
  }

  /**
   * Lets go of the frame of the build kept when it lists `gone`, one of
   * its App modules or package files, gone or not as core staged it
   * (page-frame.ts `dropManifestOf`), so the next open builds the draft as
   * it is again and stages it, the draft unchanged. An App module's: its
   * manifest goes when it lists the module (`dropManifestListing`). A
   * package file's is decided from what this object holds, before
   * anything is awaited: when the build kept, still handed out, serves the
   * file, a recovery hands it out no more, forgets the manifest of the
   * packages that build read, deletes its frame, and builds it again
   * (`#recover`), so the builder puts the file again. Anything else (a
   * file of the build kept a recovery already took, of a build since
   * replaced, or with none kept) changes nothing, and answers once the
   * forgetting under way, if any, is done (`#forgotten`): every frame
   * asking for files of the build kept at once makes one recovery.
   */
  async dropKeptFrame(gone: GoneFile): Promise<void> {
    if ("module" in gone) {
      const kept = this.#results.kept();
      if (kept !== undefined) {
        await dropManifestListing(this.#env, frameKey(kept.artifact), gone);
      }
      return;
    }
    const kept = this.#results.trusted();
    if (kept !== undefined && namesPackageFile(kept, gone.packageFile)) {
      await this.#recover([kept.packagesManifest], kept.artifact);
      return;
    }
    await this.#forgotten();
  }

  /**
   * What a build begun at `generation` stages (app-gate.ts `Staging`):
   * its frame noted before it is staged, to delete once the pass ended
   * unless kept (`#deleteLetGo`), and staged only while what decides that
   * build is unchanged since (preview-results.ts `holds`): one that
   * changed keeps nothing. A note that can't be stored, or a build that no
   * longer stands, throws: nothing of it is staged, and the pass ends
   * unchecked.
   */
  #staging(generation: number): Staging {
    const stands = () => this.#results.holds(generation);
    return {
      noted: (artifact, modules) => {
        if (!stands()) {
          throw new Error(
            "The build no longer stands: nothing of it was staged."
          );
        }
        this.#results.letGo(artifact, modules, Date.now());
      },
      stands,
    };
  }

  /**
   * The gate of the draft as it is now, unless it is built (`prepare`):
   * its line and its answer, or undefined when there was nothing to
   * build. Its verdict is kept unless it couldn't reach one; its frame,
   * once it passed (or shows the App's version, which is live whatever
   * it finds). A refused change, or one that leaves the draft no page,
   * leaves the last good build standing, "fixing", whichever release
   * built it; with none, its frames are told why it doesn't build.
   */
  async #prepareNow(): Promise<Prepared | undefined> {
    if (this.#results.discarded || draftErased(this.ctx.storage)) {
      return undefined;
    }
    // From its start the pass stands for the draft's revision now: a check
    // of it waits for this pass (`#buildOf`), its first read included.
    let reading = this.#readingFor(this.#stored().revision);
    try {
      // The App's approved packages as the pass begins: what its verdict is
      // looked up by, and kept by, so one built against approvals since
      // changed is never used, whether or not their change reached here.
      const approval = await currentApproval(this.#env, this.#app);
      const draft = this.#stored();
      // A write landed meanwhile: the pass stands for that one now.
      if (draft.revision !== reading.revision) {
        reading.settle();
        reading = this.#readingFor(draft.revision);
      }
      return await this.#readThenBuild(draft, approval, reading.settle);
    } finally {
      reading.settle();
    }
  }

  /**
   * Marks the pass under way as standing for the draft at `revision`
   * (`#reading`), until `settle`: once it begins that revision's gate, or
   * ends without one.
   */
  #readingFor(revision: number): { revision: number; settle: () => void } {
    const decided = Promise.withResolvers<null>();
    this.#reading = { revision, decided: decided.promise };
    return {
      revision,
      settle: () => {
        if (this.#reading?.decided === decided.promise) {
          this.#reading = undefined;
        }
        decided.resolve(null);
      },
    };
  }

  /**
   * What a pass over `draft`, against the approvals `approval`, reads
   * before it begins (`#readThenBuild`): the version it is over (`base`),
   * the gate's verdict of it, and the build kept; null once that is the
   * draft built already.
   */
  async #readBuilt(
    draft: DraftState,
    approval: Awaited<ReturnType<typeof currentApproval>>
  ) {
    const { revision } = draft;
    const base = await this.#base(draft);
    // Read as the pass begins: a change of what decides the build while
    // it looks at its frame below makes the pass answer nobody (`drop`).
    const verdict = this.#gate.verdict(revision, approval, base);
    // The build kept, still staged, of whichever release: the draft's last
    // that passed, or the App's version built for it. What stands in for
    // the draft.
    const kept = await this.#kept();
    if (
      verdict !== undefined &&
      kept !== undefined &&
      // Built already: a change refused is "fixing" on an earlier build,
      // whichever release built this one (below).
      ((kept.revision === revision &&
        (verdict.outcome === "passed" || !changesAnything(draft)) &&
        (await this.#builtFor(kept, revision))) ||
        this.#results.failure(revision)?.own === true)
    ) {
      return null;
    }
    return { base, verdict, kept };
  }

  /** `#prepareNow` past its read of `draft`: `settle` once it begins the gate or finds none to run. */
  async #readThenBuild(
    draft: DraftState,
    approval: Awaited<ReturnType<typeof currentApproval>>,
    settle: () => void
  ): Promise<Prepared | undefined> {
    const { revision } = draft;
    // Never read while a forgetting is under way (`#recover`): its verdict,
    // dropped only once that is done, would find the draft built. Waited
    // for first, and checked again as the build begins, with nothing
    // awaited between: one registered as it read has it read again.
    let read;
    do {
      // oxlint-disable-next-line no-await-in-loop -- read only past a forgetting
      await this.#forgotten();
      if (this.#results.discarded || draftErased(this.ctx.storage)) {
        return undefined;
      }
      // oxlint-disable-next-line no-await-in-loop -- see above
      read = await this.#readBuilt(draft, approval);
    } while (this.#forgetting !== undefined);
    if (read === null) {
      return undefined;
    }
    const { base, verdict, kept } = read;
    // What decides the build as it starts, before it reads the App's
    // approved packages: a change of them while it runs makes it a build
    // of what is no longer so.
    const generation = this.#results.begin();
    // A refused draft, as a restart found it: "fixing" on its last good
    // build again, or, with none, on the App's version (`#keepVersion`), or
    // why it doesn't build; the draft built nothing again. A draft that
    // changes nothing with no build kept is built: a refused version whose
    // pages compile keeps its own frame (`#gateNow`).
    if (
      verdict?.outcome === "refused" &&
      (kept !== undefined || changesAnything(draft))
    ) {
      await this.#keepVersion(draft, base, generation, {
        appId: this.#app,
        revision,
      });
      this.#results.fail(revision, refusalOf(verdict.builds), true, generation);
      return undefined;
    }
    // One line per build, whatever its outcome: how long each stage took,
    // so a slow change can be told from the logs. Nothing of the person's.
    const started = Date.now();
    const line: StageFields = { appId: this.#app, revision };
    const building = Promise.withResolvers<GateAnswer>();
    this.#building = { revision, generation, answer: building.promise };
    settle();
    let answer: GateAnswer;
    try {
      answer = await withStages(
        line,
        async () =>
          await this.#gateNow(draft, base, { approval, generation, line })
      );
    } catch (error) {
      // Nothing to show yet, or the draft unread: tried again by the next
      // to ask, never a verdict.
      this.#results.fail(revision, error, buildFailed(error), generation);
      Object.assign(line, {
        outcome: "failed",
        code: isExpectedError(error) ? error.code : "error",
      });
      log.warn("preview.unprepared", {
        appId: this.#app,
        ...errorFields(error),
      });
      answer = {
        revision,
        outcome: "unchecked",
        builds: unchecked("The draft couldn't be built now: check again."),
      };
    }
    building.resolve(answer);
    this.#building = undefined;
    line.ms = Date.now() - started;
    log.info("preview.prepare", line);
    return { line, answer };
  }

  /**
   * The gate of `draft`, over `base` (`#prepareNow`), its verdict and its
   * frame kept as they stand for it, by a build begun at `generation`
   * (preview-results.ts) against the approvals `approval`: what it
   * answers of the draft's revision. Its verdict is kept only when every
   * build in it reached a conclusion (app-gate.ts `concluded`).
   */
  async #gateNow(
    draft: DraftState,
    base: number | null,
    {
      approval,
      generation,
      line,
    }: { approval: string | null; generation: number; line: StageFields }
  ): Promise<GateAnswer> {
    const { revision } = draft;
    const shown = await this.#shownOf(draft);
    const run = await this.#gateOf(shown, generation);
    const { outcome, builds, frame } = run;
    Object.assign(line, { outcome });
    if (
      outcome !== "unchecked" &&
      run.lasting &&
      this.#results.holds(generation)
    ) {
      this.#gate.keepVerdict(revision, base, approval, outcome, builds);
    }
    if (
      frame !== undefined &&
      (outcome === "passed" || !changesAnything(draft))
    ) {
      this.#keepFrame(frame, shown, revision, generation, line, outcome);
    } else if (outcome === "unchecked") {
      this.#results.fail(
        revision,
        pageErrors.create("page.build_slow"),
        false,
        generation
      );
    } else {
      // Its last good build stands, "fixing", or, with none, the App's
      // version (`#keepVersion`); with no version either, its frames are
      // told why: no page left, or what the gate found.
      await this.#keepVersion(draft, base, generation, line);
      this.#results.fail(
        revision,
        outcome === "passed"
          ? pageErrors.create("page.not_found")
          : refusalOf(builds),
        true,
        generation
      );
    }
    return { revision, outcome, builds };
  }

  /**
   * With no build kept that a frame may open on, keeps what stands for a
   * refused change: the last good build, staged again from the draft it
   * was built from (preview-results.ts `keptFrom`), at its own revision,
   * once its frame is no longer staged: trusted to load the files of its
   * packages only so long (page-frame.ts `frameStaged`), and let go of
   * once one of them was found gone (`dropKeptFrame`); with none, the
   * App's version that `draft` is over (`base`, none for an App with no
   * version), built as a draft that changes nothing is (`#gateNow`).
   * Either whatever its gate finds, as it is, files and definition, never
   * the draft's now, and no verdict of it: the gate's answer stays the
   * draft's, whatever building it throws (logged). Its time is on `line`
   * (`versionMs`), its stages on a line of their own.
   */
  async #keepVersion(
    draft: DraftState,
    base: number | null,
    generation: number,
    line: StageFields
  ): Promise<void> {
    const started = Date.now();
    try {
      if (
        !this.#results.holds(generation) ||
        (await this.#kept()) !== undefined
      ) {
        return;
      }
      const lastGood = this.#results.keptFrom();
      const shown =
        lastGood ??
        (base === null || !changesAnything(draft)
          ? undefined
          : await this.#shownOf({ ...draft, changes: {}, definition: null }));
      if (shown === undefined) {
        return;
      }
      const { frame, outcome } = await withStages(
        { appId: this.#app, revision: draft.revision },
        async () => await this.#gateOf(shown, generation)
      );
      if (frame !== undefined) {
        this.#keepFrame(
          frame,
          shown,
          lastGood?.revision ?? draft.revision,
          generation,
          line,
          outcome
        );
      }
    } catch (error) {
      // Never the draft's outcome: that stands, said to its frames.
      log.warn("preview.version_unbuilt", {
        appId: this.#app,
        ...errorFields(error),
      });
    } finally {
      line.versionMs = Date.now() - started;
    }
  }

  /** The gate of `shown`, what the preview shows (app-gate.ts), by a build begun at `generation`. */
  async #gateOf(shown: DraftState, generation: number): Promise<GateRun> {
    return await gate(
      this.#env,
      this.#app,
      shown,
      this.#gate,
      this.#sealer,
      this.#staging(generation)
    );
  }

  /** The draft's own seals: never a call of this object back into itself. */
  readonly #sealer = async (env: Env, seal: DraftSeal): Promise<string> =>
    await this.#seals.seal(env, seal);

  /**
   * Keeps `frame`, the pages of `shown` that stand for the draft at
   * `revision`, whose gate found `outcome`, as the build its frames open
   * on, unless what decides it changed since generation `generation`
   * began (preview-results.ts).
   */
  #keepFrame(
    frame: GateFrame,
    shown: DraftState,
    revision: number,
    generation: number,
    line: StageFields,
    outcome: GateRun["outcome"]
  ): void {
    const shows =
      shown.base !== null && !changesAnything(shown) ? shown.base : undefined;
    // What it was built from, while its frame loads the builder's files,
    // which it is trusted to only so long (`#keepVersion`).
    const from = Object.keys(frame.packages).length > 0 ? shown : undefined;
    this.#results.keep(
      {
        revision,
        artifact: frame.artifact,
        refresh: refreshOf(revision, frame.page, shows, frame.packages),
        packagesManifest: frame.page.packagesManifest,
        graphs: [
          ...new Set(
            [frame.page.code.packageGraph, frame.serverGraph].filter(
              (graph) => graph !== undefined
            )
          ),
        ],
        ...(frame.run === undefined ? {} : { run: frame.run }),
        // The changelog as the last build that passed saw it: a refused
        // build kept in its place (the App's version, or a draft that
        // changes nothing) carries that forward, so the refusal still
        // names what a release changed since; none known, every entry.
        kitEntries:
          outcome === "passed"
            ? kitEntries
            : (this.#results.kept()?.kitEntries ?? 0),
      },
      generation,
      from
    );
    Object.assign(line, { staging: frame.staged ? "staged" : "kept" });
  }

  /**
   * The gate's answer of the draft at `revision` (app-gate.ts), for the
   * write that made it, the turn's check and publishing: its verdict, kept
   * since it built, or built now, waiting for a build under way; a gate
   * that couldn't reach one answers it couldn't (`unchecked`), and the next
   * to ask builds again. `superseded`, by whom and at which revision, once
   * a newer one was written before it built, never with that one's
   * findings; `pending` once the build wait passed (pages.ts
   * `buildWaitMs`): the build runs on, and the next to ask finds its
   * verdict. `draft.conflict` for a revision the draft never reached. A
   * refusal names what changed in the kit since the last good build was
   * built (`kitChanges`), when a release changed it since: what the agent
   * fixing it reads beside the findings.
   *
   * `asked`: an explicit ask, the agent's check (`build.check`) or
   * publishing, never a write's own check or the turn's: a final refusal
   * of the App's packages kept before it is asked again
   * (packages/build.ts `checkedExplicitly`), and a verdict checked without the
   * App's package types is checked again once they are made, as making
   * them is waited for, within the build wait (`#typesMade`).
   */
  async checked(revision: number, asked?: true): Promise<GateAnswer> {
    if (asked === true) {
      checkedExplicitly(this.#packageWork);
    }
    const answered = await withinBuildWait(this.#env, async () => {
      const first = await this.#checked(revision);
      // Checked without the App's package types, which weren't made yet
      // (just approved, say): asked explicitly, they are made first, and
      // the draft checked again with them, where they are kept now.
      if (
        asked !== true ||
        !this.#gate.typesLater(revision) ||
        !(await this.#typesMade())
      ) {
        return first;
      }
      this.#dropVerdicts();
      return await this.#checked(revision);
    });
    if (answered === "late") {
      return { revision, outcome: "pending" };
    }
    const kept = this.#results.kept();
    if (
      !("builds" in answered) ||
      answered.outcome !== "refused" ||
      kept === undefined
    ) {
      return answered;
    }
    const kitChanges = kitChangesSince(kept.kitEntries);
    return kitChanges === undefined ? answered : { ...answered, kitChanges };
  }

  /**
   * What the gate of the draft at `revision` under way answers, unless
   * what decides it changed as it ran (the App's approved packages,
   * `prepare`), which makes its answer one of what no longer holds; or
   * else the next build's, which that change asked for; unchecked at once
   * while its pass pauses to build it again.
   */
  async #buildOf(revision: number): Promise<GateAnswer | undefined> {
    // The pass under way stands for this revision and hasn't begun its gate
    // yet: it decides for this check too. Superseded meanwhile, the check
    // answers so at once (`#checked`); a pass that ran no gate (it failed,
    // or found what it read changed under it) leaves the check to ask for
    // the next pass below, as any check with no gate to wait for.
    const reading = this.#reading;
    if (reading?.revision === revision && this.#building === undefined) {
      await reading.decided;
      if (this.#building === undefined && this.#stored().revision > revision) {
        return undefined;
      }
    }
    const building = this.#building;
    if (building?.revision === revision) {
      const answer = await building.answer;
      if (this.#results.holds(building.generation)) {
        return answer;
      }
    }
    // Its build stopped at a bound, and its pass pauses to build it again
    // (`#buildsAgain`): answered at once, never held through the pauses.
    if (
      this.#landed !== undefined &&
      this.#results.failure(revision)?.own === false
    ) {
      return {
        revision,
        outcome: "unchecked",
        builds: unchecked("The draft couldn't be built now: check again."),
      };
    }
    const prepared = await this.prepare();
    return prepared?.answer;
  }

  /** See `checked`, with no wait. */
  async #checked(revision: number): Promise<GateAnswer> {
    for (let waited = false; ; waited = true) {
      // Not the verdict a forgetting under way drops once done (`#recover`).
      // oxlint-disable-next-line no-await-in-loop -- read again after the build it waited for
      await this.#forgotten();
      // oxlint-disable-next-line no-await-in-loop -- read again after the build it waited for
      const approval = await currentApproval(this.#env, this.#app);
      const draft = this.#stored();
      const verdict = this.#gate.verdict(
        revision,
        approval,
        // oxlint-disable-next-line no-await-in-loop -- see above
        draft.revision === revision ? await this.#base(draft) : undefined
      );
      if (verdict !== undefined) {
        return verdict;
      }
      // Passed over before it built; one still building answers for itself.
      if (
        draft.revision > revision &&
        (waited || this.#building?.revision !== revision)
      ) {
        const { revision: newer, updatedBy } = this.#store().storedMeta();
        return {
          revision,
          outcome: "superseded",
          by: { revision: newer, personId: updatedBy },
        };
      }
      if (draft.revision < revision) {
        throw draftErrors.create("draft.conflict");
      }
      if (waited) {
        throw unbuilt();
      }
      // The gate of that revision under way, or the next build's.
      // oxlint-disable-next-line no-await-in-loop -- once: the build of that revision
      const built = await this.#buildOf(revision);
      // Its own, whatever it found: one that couldn't reach a verdict too.
      if (built?.revision === revision) {
        return built;
      }
    }
  }

  /**
   * Whether `kept` is the build of the draft at `revision` as it is now:
   * of that revision or later, whichever release built it (the next change
   * builds with this one's), and, when it shows the App's version, of a
   * draft that changes nothing, over the version live now, which a roll
   * back may change without a write: a version kept for a refused change
   * stands in for it, never is it (`#keepVersion`).
   */
  async #builtFor(kept: PreviewResult, revision: number): Promise<boolean> {
    const shows = kept.refresh.appVersion;
    const draft = this.#stored();
    return (
      kept.revision >= revision &&
      (shows === undefined ||
        (!changesAnything(draft) && shows === (await this.#base(draft))))
    );
  }

  /**
   * Notes again a refusal of this release's of the draft as it is that a
   * restart forgot (a build a release before kept of it otherwise counts
   * as built, `#builtFor`), by a pass that builds nothing for it
   * (`#prepareNow`), before an open or an update reads the draft's state.
   */
  async #refusalRestored(): Promise<void> {
    const draft = this.#stored();
    if (
      changesAnything(draft) &&
      this.#results.failure(draft.revision) === undefined &&
      this.#gate.refused(draft.revision)
    ) {
      await this.prepare();
    }
  }

  /**
   * The build kept for the frames, while it may be handed out: its frame
   * still staged (`frameStaged`: at any age, but one loading the
   * builder's files of its packages, only while they are far from the
   * sweep; past that a refused draft stages it again, `#keepVersion`),
   * and every package graph it bundles still approved, as its frame's
   * document checks (`bundlesRevoked`). Every way a kept build reaches a
   * frame reads it here. One that bundles a graph no longer approved
   * (revoked, or replaced by a newer approval) is let go of, so the draft
   * is built again, and none of it reaches a frame meanwhile. What a call
   * runs on (`run`, `testStore`) is the kept build still trusted, as it
   * is: a graph its server code bundles that was revoked since refuses
   * the call in draft-runs.ts (`requireApprovedPackages`, at every call),
   * and its pages' packages don't run in a call.
   */
  async #kept(): Promise<PreviewResult | undefined> {
    const kept = this.#results.trusted();
    if (
      kept === undefined ||
      !(await frameStaged(this.#env, kept.artifact, { held: true }))
    ) {
      return undefined;
    }
    if (await bundlesRevoked(this.#env, kept.graphs)) {
      this.#results.letGoKept();
      this.#dropVerdicts();
      return undefined;
    }
    // A recovery may have taken it as this read (`#recover`).
    return this.#results.trusted()?.artifact === kept.artifact
      ? kept
      : undefined;
  }

  /**
   * What a frame of the preview opens on now (`PreviewOpened`): the build
   * of the draft as it is now, kept since it changed; while a newer change
   * still builds, or doesn't build, the last build that did, at once, the
   * newer one pushed to the frame once built (`#tellBuilt`). A
   * release builds nothing again: what was built opens as it is, and the
   * draft's next change builds with this release. Only with no build kept
   * at all (none made yet, or one whose frame went) does the open wait,
   * for the same `prepare` a change runs: then it answers that build or
   * why it failed. Nothing is built here otherwise; a newer change nobody
   * is building (the object restarted under it) is built meanwhile.
   */
  async opened(): Promise<PreviewOpened> {
    this.#reports.opened();
    await this.#refusalRestored();
    const { revision } = this.#stored();
    for (let waited = false; ; waited = true) {
      // oxlint-disable-next-line no-await-in-loop -- again only after the build it waited for
      const kept = await this.#kept();
      const failed = this.#results.failure(revision);
      // At the revision read, or past it: a change landed since, built.
      if (
        kept !== undefined &&
        failed?.own !== true &&
        // oxlint-disable-next-line no-await-in-loop -- see above
        (await this.#builtFor(kept, revision))
      ) {
        return { result: kept, state: "current", waited };
      }
      if (kept !== undefined) {
        if (failed?.own !== true) {
          this.ctx.waitUntil(this.prepare());
        }
        return {
          result: kept,
          state: failed?.own === true ? "fixing" : "behind",
          waited,
        };
      }
      if (waited) {
        throw failed?.error ?? unbuilt();
      }
      // oxlint-disable-next-line no-await-in-loop -- once: the build of the draft now
      await this.prepare();
    }
  }

  /**
   * Keeps what a call of the draft at `revision` failed with (`problem`),
   * for the next check of the draft (preview-reports.ts), and that the
   * preview ran at all: only of the draft's own revision now, as an
   * earlier page's calls decide nothing of the draft now.
   */
  called(revision: number, problem: PreviewProblem | null): void {
    const { revision: now } = this.#stored();
    if (now !== revision) {
      return;
    }
    if (problem !== null) {
      this.#reports.report(revision, problem);
    }
    this.#reports.saw(revision);
  }

  /**
   * Keeps `problem`, what the preview of the draft at `at` reported on
   * `path`, for the next check (preview-reports.ts): only of the draft's
   * own revision, which a frame names for what that revision's page ran
   * into, an update of it the frame tried and rolled back too. Dropped
   * for any other: an earlier page's problems decide nothing of the draft
   * now. Never kept for a frame showing a version of the App, or an undo
   * point opened read-only: nothing it reports is its draft's.
   */
  report(at: unknown, path: string, problem: PageProblem): void {
    if (typeof at !== "number" || at === readOnlyRevision) {
      return;
    }
    const { revision } = this.#stored();
    if (at !== revision) {
      return;
    }
    this.#reports.report(revision, { source: "page", at: path, ...problem });
  }

  /**
   * What the preview of the draft at `revision` ran into, and what its
   * server code logged, for the agent's checks of the draft
   * (agent-builds.ts): while someone has it open, waiting up to `waitMs`
   * for it to report on that revision at all, as a check may come right
   * after the write. `seen` is false when it didn't: nobody has it open
   * (answered at once), or its pages neither called the server nor
   * failed.
   */
  async reports(revision: number, waitMs: number): Promise<Reports> {
    const until = Date.now() + waitMs;
    let now = this.#reports.read(revision);
    while (!now.seen && Date.now() < until && this.#reports.isOpen()) {
      // oxlint-disable-next-line no-await-in-loop -- polls until it reported, or the wait ends
      await scheduler.wait(pollMs);
      now = this.#reports.read(revision);
    }
    return now;
  }

  /**
   * Keeps what the draft's server code at `revision` wrote with `console`
   * in the preview: for the draft's runs alone (draft-runs.ts), each
   * call's lines as its isolate handed them back (release-runner.ts).
   */
  logs(revision: number, logs: ServerLog[]): void {
    this.#reports.log(revision, logs);
  }
}
