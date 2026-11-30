import { appErrors } from "@grasp-os/shared/apps";
import { readOnlyRevision } from "@grasp-os/shared/chat";
import type { PreviewProblem } from "@grasp-os/shared/chat";
import type { DraftCheckpoint } from "@grasp-os/shared/drafts";
import { isExpectedError } from "@grasp-os/shared/errors";
import { appIdSchema, storeIdSchema } from "@grasp-os/shared/ids";
import type { AppId } from "@grasp-os/shared/ids";
import { errorFields, log } from "@grasp-os/shared/log";
import type { PageProblem, ServerLog } from "@grasp-os/shared/pages";
import { dataErrors } from "@grasp-os/shared/stores";
import { DurableObject } from "cloudflare:workers";

import { wakeFor } from "./alarms.ts";
import { liveOf } from "./app-drafted.ts";
import { appKind } from "./apps.ts";
import { loneNotesPerDrain } from "./brain-hand-overs.ts";
import { withStages } from "./build-stages.ts";
import type { StageFields } from "./build-stages.ts";
import { emptyThrowawayStore } from "./data-stores.ts";
import { DraftFollowers } from "./draft-followers.ts";
import { isPageModules } from "./draft-references.ts";
import type { PageModules } from "./draft-references.ts";
import { DraftSeals, sealedBy } from "./draft-seals.ts";
import type { DraftSeal } from "./draft-seals.ts";
import { DraftStore, isDraftErasure } from "./draft-store.ts";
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
import { inJurisdiction } from "./durable-objects.ts";
import { bundlesRevoked } from "./packages/approvals.ts";
import { deletePreviewModules, frameStaged } from "./page-frame.ts";
import { buildFailed, draftPreview, stageClock } from "./preview-build.ts";
import { PreviewBuilds } from "./preview-builds.ts";
import type { PreviewBuilt } from "./preview-builds.ts";
import { PreviewReports } from "./preview-reports.ts";
import type { Reports } from "./preview-reports.ts";
import { PreviewResults } from "./preview-results.ts";
import type { PreviewResult } from "./preview-results.ts";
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
// - the seed its test store is named by (draft-runs.ts, `draftStore`),
//   and every store it named, so "Reset test data" empties each for good
//   for everyone, at once, and names a new one (`resetData`);
// - what its pages and calls ran into, for the next check of the draft by
//   any builder's agent (preview-reports.ts), and what its server code
//   logged (server-logs.ts);
// - the last build of the draft that built, staged for its frames, and
//   built here when the draft changes, so that opening it is a lookup
//   (preview-results.ts), and the references its pages last built
//   against, for while the draft's server code doesn't build;
// - the one seal of each content of the draft (draft-seals.ts), made here
//   for every isolate that asks and kept in R2, so a seal is made once
//   and outlives whoever asked for it.
//
// - the App's draft itself (draft-store.ts), which core calls having
//   checked the caller (app-drafted.ts), and the pages that follow it
//   (draft-followers.ts), told of each change it lands.
//
// A restart loses its reports, which a page's next call makes again.

/** How often a check waiting for the preview reads its reports again. */
const pollMs = 100;

/** Where the seed of the preview's test store is kept. */
const seedKey = "seed";

/** Where the test stores the preview named are kept, by ID. */
const storesKey = "stores";

/** Where the references its pages last built against are kept. */
const referencesKey = "references";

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

/** A write's stages in core before it reached the App's object. */
export interface WrittenStages {
  fields: StageFields;
  /** When it began, in core's clock. */
  startedAt: number;
}

export class AppPreview extends DurableObject<Env> {
  /** What the preview ran into (preview-reports.ts). */
  readonly #reports = new PreviewReports();
  /**
   * MIXED VERSIONS, FOR ONE RELEASE ONLY: what `build` shares for a
   * Worker of the release before (see `build`).
   */
  readonly #builds = new PreviewBuilds();
  /** The draft's seals running here, and its recent failures (draft-seals.ts). */
  readonly #seals = new DraftSeals();
  /** The draft's builds for its frames (preview-results.ts). */
  readonly #results = new PreviewResults(this.ctx.storage.kv);
  /** The App's draft (draft-store.ts): its files, checkpoints and base. */
  #draft: DraftStore | undefined;
  /** The pages that follow the draft (draft-followers.ts). */
  readonly #followers = new DraftFollowers(this.ctx);
  /**
   * Each write's stages in core, by the revision it landed at, for its
   * line (`#revised`): never another write's, a failed one's never kept.
   */
  readonly #written = new Map<number, WrittenStages>();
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
        this.env,
        { kind: "app", id: app },
        {
          files: async (version) =>
            await appKind.versionFiles(this.env, app, version),
          definition: async (version) =>
            await appKind.versionDefinition(this.env, app, version),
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
   * at once, and builds it (`prepare`), then logs the change's one line
   * (`build.gate`), unsampled, with the App's ID and revision and nothing
   * else of it: the write's own stages (its tidy, `tidyMs`, and `writeMs`,
   * from its start in core to the moment it landed), when its write noted
   * them (`write`); every
   * stage of the build that covered it (`preview.prepare`: reading the
   * draft, sealing its server code, compiling its pages, each type check,
   * staging; `buildMs`, its time here); and `ms`, from the landing until
   * both were done.
   */
  async #revised(revision: number): Promise<void> {
    const landed = Date.now();
    this.#followers.tell(revision);
    const built = await this.prepare();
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
    const live = await liveOf(this.env, this.#app);
    return live.version ?? live.madeWith ?? null;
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

  async activated(live: Live): Promise<void> {
    await this.#store().activated(live);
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
   * build the App (drafts-rpc.ts).
   */
  override fetch(request: Request): Response {
    return this.#followers.follow(request);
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
   * The seed the preview's test store is named by (draft-runs.ts), made on
   * first use: the same until its test data is reset (`resetData`), then
   * a new one, so no call ever finds a store emptied for good again.
   */
  #seed(): string {
    const kept = this.ctx.storage.kv.get<string>(seedKey);
    if (kept !== undefined) {
      return kept;
    }
    const seed = crypto.randomUUID();
    this.ctx.storage.kv.put(seedKey, seed);
    return seed;
  }

  /**
   * What a call of the preview runs on now (draft-runs.ts): what it shows
   * (`draft`), and the seed its test store is named by.
   */
  async run(): Promise<{ draft: DraftState; seed: string }> {
    const draft = await this.draft();
    return { draft, seed: this.#seed() };
  }

  /**
   * What the preview shows, which a viewer has open now: the draft, over
   * the version it began from; while the draft changes nothing (none
   * written yet, or published or discarded), the version it
   * is over (the live one), at the draft's revision, so the
   * preview always shows the App and the draft's next write comes into
   * the frame showing it. With `fallback`, that version whatever the
   * draft holds: what a preview shows while the draft's page doesn't
   * build, asked for by a Worker of the release before alone (MIXED
   * VERSIONS, see `build`). `app.not_running` only for an App with no
   * version and no changes, with nothing to show.
   */
  async draft({
    fallback = false,
  }: { fallback?: boolean } = {}): Promise<DraftState> {
    this.#reports.opened();
    return await this.#shown(fallback);
  }

  /** What the preview shows (`draft`), read without opening it. */
  async #shown(fallback: boolean): Promise<DraftState> {
    return await this.#shownOf(this.#stored(), fallback);
  }

  /** What the preview shows of `draft`, the App's draft as read (`draft`). */
  async #shownOf(draft: DraftState, fallback: boolean): Promise<DraftState> {
    if (!fallback && changesAnything(draft)) {
      return draft;
    }
    const base = await this.#base(draft);
    if (base === null) {
      throw appErrors.create("app.not_running");
    }
    return { base, changes: {}, definition: null, revision: draft.revision };
  }

  /**
   * Keeps that `storeId` is the preview's test store (draft-runs.ts), so
   * a reset of its test data or the App's removal empties it at once,
   * rather than a day after its last use. Only a run of the preview as it
   * is now: one that read its seed before a reset never makes that store
   * again (`app.preview_outdated`).
   */
  keepStore({ storeId, seed }: { storeId: string; seed: string }): void {
    if (this.ctx.storage.kv.get<string>(seedKey) !== seed) {
      throw appErrors.create("app.preview_outdated");
    }
    const stores = this.ctx.storage.kv.get<string[]>(storesKey) ?? [];
    if (!stores.includes(storeId)) {
      this.ctx.storage.kv.put(storesKey, [...stores, storeId]);
    }
  }

  /**
   * Clears the preview's test data for everyone: a new seed, so the next
   * call names a new, empty store, and every store it named emptied for
   * good (`DataStore.emptyThrowaway`), a call under way on one refused.
   * Core checks the caller builds the App, and audits it, first
   * (app-preview-rpc.ts).
   */
  async resetData(): Promise<void> {
    this.ctx.storage.kv.put(seedKey, crypto.randomUUID());
    await this.#emptyStores();
  }

  /** Empties every test store the preview named, forgetting each once it is. */
  async #emptyStores(): Promise<void> {
    for (const storeId of this.ctx.storage.kv.get<string[]>(storesKey) ?? []) {
      // oxlint-disable-next-line no-await-in-loop -- one store at a time
      await emptyThrowawayStore(this.env, storeIdSchema.parse(storeId));
      const left = (this.ctx.storage.kv.get<string[]>(storesKey) ?? []).filter(
        (kept) => kept !== storeId
      );
      this.ctx.storage.kv.put(storesKey, left);
    }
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
        await inJurisdiction(this.env, this.env.DATA_STORES)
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
   * sealed drafts, and its draft: its App was removed. A build under way is not
   * waited for: it keeps nothing once it ends, and deletes what it staged
   * (`#prepareNow`), as app-removal.ts deletes what was staged before.
   */
  async discard(): Promise<void> {
    // Its draft erased first and for good, marked so in the same
    // transaction, so a call under way writes nothing after (draft-store.ts
    // `erase`), however the rest goes; a failure of the rest leaves the
    // whole owed, for the clock (draft-erasures.ts).
    await this.#store().erase();
    this.#followers.end("The App is gone.");
    this.#results.discard();
    await this.#emptyStores();
    await this.#seals.forget(this.env, this.#app);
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
    return await this.#seals.seal(this.env, { ...draft, app: this.#app });
  }

  /**
   * Builds what the preview shows now for its frames, sealing it on the
   * way (`draftPreview`), unless it is built already: told by every change
   * of the App's draft and of its approved packages (drafts.ts
   * `preparePreview`), so that opening the preview, calling it or taking
   * its update reads what was built rather than builds it. Answers once
   * the draft as it is now is built, or failed (kept in memory: a draft's
   * own failure answers for its revision, anything else is tried again by
   * the next to ask). Shares the build running (preview-results.ts).
   * With `packages`, what changed is the App's approved packages, which
   * its builds bundle: built anew at the draft's revision.
   */
  async prepare({ packages }: { packages?: true } = {}): Promise<
    StageFields | undefined
  > {
    if (packages === true) {
      this.#results.drop();
    }
    return await this.#results.prepare(async () => {
      try {
        return await this.#prepareNow();
      } catch (error) {
        // The draft or its staging couldn't be read: the next to ask builds.
        log.warn("preview.unprepared", {
          appId: this.#app,
          ...errorFields(error),
        });
        return { appId: this.#app, outcome: "unread" };
      }
    });
  }

  /**
   * The build of the draft as it is now, unless it is built (`prepare`):
   * its line, or undefined when there was nothing to build.
   */
  async #prepareNow(): Promise<StageFields | undefined> {
    if (this.#results.discarded) {
      return undefined;
    }
    const draft = this.#stored();
    const { revision } = draft;
    // The last build that built, still staged: what stands in for the draft.
    const kept = await this.#kept();
    if (
      kept !== undefined &&
      ((kept.revision === revision && (await this.#builtFor(kept, revision))) ||
        this.#results.failure(revision)?.own === true)
    ) {
      return undefined;
    }
    // One line per build, whatever its outcome: how long each stage took,
    // so a slow change can be told from the logs. Nothing of the person's.
    const { took, timed } = stageClock();
    const started = Date.now();
    // What decides the build as it starts, before it reads the App's
    // approved packages: a change of them while it runs makes it a build
    // of what is no longer so.
    const generation = this.#results.begin();
    const line: StageFields = { appId: this.#app, revision };
    try {
      // Its compiler's and type checker's stages, noted as they run.
      const built = await withStages(
        line,
        async () =>
          await draftPreview(
            this.env,
            this.#app,
            {
              shown: async (fallback) => await this.#shownOf(draft, fallback),
              keepReferences: (references) => {
                if (!this.#results.discarded) {
                  this.keepReferences(references);
                }
              },
              referencesKept: () => this.referencesKept(),
              // Its own seals: never a call of this object back into itself.
              sealer: async (env, seal) => await this.#seals.seal(env, seal),
              // Only a build of the toolchain now stands in for pages that
              // don't build (`PreviewResults.fail`).
              keepsLast: kept?.toolchain === sealedBy,
            },
            timed
          )
      );
      const { staged, failed, ...result } = built;
      this.#results.keep(result, generation);
      // The App's version in place of pages that don't build: an open
      // frame on the draft's changes keeps what it shows and hears why.
      if (failed !== undefined) {
        this.#results.fail(revision, failed, true, generation);
      }
      Object.assign(line, {
        outcome: "built",
        shows: built.fallback === true ? "fallback" : "draft",
        staging: staged ? "staged" : "kept",
      });
    } catch (error) {
      // Its code's own failure, the same at every try of that revision:
      // anything else (nothing to show yet, the sandbox away) is tried again.
      const own = buildFailed(error);
      this.#results.fail(revision, error, own, generation);
      Object.assign(line, {
        outcome: "failed",
        code: isExpectedError(error) ? error.code : "error",
      });
      if (!own) {
        log.warn("preview.unprepared", {
          appId: this.#app,
          ...errorFields(error),
        });
      }
    }
    const { draftMs = 0, sealMs = 0, buildMs = 0, ...rest } = took;
    Object.assign(line, {
      draftMs,
      sealMs,
      // The build waits on the seal for the references it imports.
      pageBuildMs: buildMs - sealMs,
      ...rest,
      ms: Date.now() - started,
    });
    log.info("preview.prepare", line);
    // The App was removed as it built: what it staged goes too, after what
    // the removal deleted (app-removal.ts).
    if (this.#results.discarded) {
      await deletePreviewModules(this.env, this.#app);
    }
    return line;
  }

  /**
   * Whether `kept` is the build of the draft at `revision` as it is now:
   * of that revision or later, by the toolchain now (`sealedBy`), and,
   * when it shows the App's version, of the version live now, which a roll
   * back may change without a write.
   */
  async #builtFor(kept: PreviewResult, revision: number): Promise<boolean> {
    const shows = kept.refresh.appVersion;
    return (
      kept.revision >= revision &&
      kept.toolchain === sealedBy &&
      (shows === undefined || shows === (await this.#base(this.#stored())))
    );
  }

  /**
   * The build kept for the frames, while it may be handed out: its frame
   * still staged (`frameStaged`), and every package graph it bundles still
   * approved, as its frame's document checks (`bundlesRevoked`). Every
   * way a kept build leaves this object reads it here. One that bundles a
   * graph revoked since, though no revocation reached this object (a
   * prepare lost, or a rescan of the release before), is dropped, so the
   * draft is built again, and nothing of it is handed out meanwhile.
   */
  async #kept(): Promise<PreviewResult | undefined> {
    const kept = this.#results.kept();
    if (kept === undefined || !(await frameStaged(this.env, kept.artifact))) {
      return undefined;
    }
    if (await bundlesRevoked(this.env, kept.graphs)) {
      this.#results.drop();
      return undefined;
    }
    return kept;
  }

  /**
   * What a frame of the preview opens on now (`PreviewOpened`): the build
   * of the draft as it is now, kept since it changed; while a newer change
   * still builds, or doesn't build, the last build that did, at once, the
   * newer one reaching the frame as an update once built (`prepared`).
   * A build of another toolchain (a release that changed the compiler or
   * the kit) is answered the same way, the draft built again meanwhile.
   * Only with no build kept at all (none made yet, or one the sweep took)
   * does the open wait, for the same `prepare` a change runs: then it
   * answers that build or why it failed. Nothing is built here otherwise;
   * a newer change nobody is building (the object restarted under it) is
   * built meanwhile.
   */
  async opened(): Promise<PreviewOpened> {
    this.#reports.opened();
    const { revision } = this.#stored();
    for (let waited = false; ; waited = true) {
      // oxlint-disable-next-line no-await-in-loop -- again only after the build it waited for
      const kept = await this.#kept();
      const failed = this.#results.failure(revision);
      // At the revision read, or past it: a change landed since, built.
      // oxlint-disable-next-line no-await-in-loop -- see above
      if (kept !== undefined && (await this.#builtFor(kept, revision))) {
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
   * The build of the draft at `revision`, for an open frame to take in
   * place: once built, waiting for the build under way (`prepare`); why it
   * didn't build, as its build failed; `app.preview_outdated` once the
   * draft moved past `revision`, as the frame then hears of a newer one.
   */
  async prepared(revision: number): Promise<PreviewResult> {
    // A frame asking for its update: someone has the preview open.
    this.#reports.opened();
    for (let waited = false; ; waited = true) {
      const draft = this.#stored();
      if (draft.revision !== revision) {
        throw appErrors.create("app.preview_outdated");
      }
      const failed = this.#results.failure(revision);
      if (failed !== undefined && (failed.own || waited)) {
        throw failed.error;
      }
      // oxlint-disable-next-line no-await-in-loop -- see above
      const kept = await this.#kept();
      if (
        kept?.revision === revision &&
        // oxlint-disable-next-line no-await-in-loop -- see above
        (await this.#builtFor(kept, revision))
      ) {
        return kept;
      }
      if (waited) {
        throw unbuilt();
      }
      // oxlint-disable-next-line no-await-in-loop -- once: the build of that revision
      await this.prepare();
    }
  }

  /**
   * MIXED VERSIONS, FOR ONE RELEASE ONLY: delete this method, its
   * `#builds` and preview-builds.ts, and `draft`'s `fallback`, in the
   * release after the one that added `opened` and `prepared`, once that
   * runs on every organisation. For the 15 minutes a deploy takes to reach
   * every Worker, one of the release before opens and updates the preview
   * through this, building in the Worker as it did.
   *
   * What `build` answers, a build of `what` (the kind of ask and its
   * page) of `viewer`'s preview, at `revision` (the draft's now when not
   * named): one build per viewer and revision, shared by every ask of
   * theirs for it while it runs (preview-builds.ts); `app.preview_outdated`
   * for a revision the draft moved past. The caller builds; this only
   * shares what it answers.
   */
  async build(
    viewer: string,
    what: string,
    revision: number | undefined,
    build: () => Promise<PreviewBuilt>
  ): Promise<PreviewBuilt> {
    const { revision: now } = this.#stored();
    return await this.#builds.build(
      `${viewer}:${what}`,
      revision ?? now,
      now,
      build
    );
  }

  /**
   * Keeps `references`, the page modules (draft-references.ts) the
   * draft's server code last generated, for its pages to build against
   * while it doesn't (app-preview-rpc.ts).
   */
  keepReferences(references: PageModules | null): void {
    this.ctx.storage.kv.put(referencesKey, references);
  }

  /** The references `keepReferences` kept last, if any. */
  referencesKept(): PageModules | null | undefined {
    const kept = this.ctx.storage.kv.get(referencesKey);
    // Anything but page modules is as good as none.
    return kept === null || isPageModules(kept) ? kept : undefined;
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
   * in the preview: for the preview's tail alone (server-logs.ts).
   */
  logs(revision: number, logs: ServerLog[]): void {
    this.#reports.log(revision, logs);
  }
}
