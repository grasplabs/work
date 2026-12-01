import { graphsOfModules } from "@grasp-os/compiler";
import { appErrors } from "@grasp-os/shared/apps";
import { readOnlyRevision } from "@grasp-os/shared/chat";
import type { PreviewProblem } from "@grasp-os/shared/chat";
import type { DraftCheckpoint } from "@grasp-os/shared/drafts";
import { draftErrors } from "@grasp-os/shared/drafts";
import { isExpectedError } from "@grasp-os/shared/errors";
import { appIdSchema, storeIdSchema } from "@grasp-os/shared/ids";
import type { AppId } from "@grasp-os/shared/ids";
import { errorFields, log } from "@grasp-os/shared/log";
import { pageErrors } from "@grasp-os/shared/pages";
import type { PageProblem, ServerLog } from "@grasp-os/shared/pages";
import { dataErrors } from "@grasp-os/shared/stores";
import { DurableObject } from "cloudflare:workers";

import { wakeFor } from "./alarms.ts";
import { liveOf } from "./app-drafted.ts";
import { currentApproval, gate, GateStore, refusalOf } from "./app-gate.ts";
import type { GateAnswer, GateBuilds, GateFrame, GateRun } from "./app-gate.ts";
import { appKind } from "./apps.ts";
import { loneNotesPerDrain } from "./brain-hand-overs.ts";
import { timedStage, withStages } from "./build-stages.ts";
import type { StageFields } from "./build-stages.ts";
import { emptyThrowawayStore } from "./data-stores.ts";
import { DraftFollowers } from "./draft-followers.ts";
import { draftReferences } from "./draft-runs.ts";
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
import { changesAnything, filesOf } from "./drafts.ts";
import { inJurisdiction } from "./durable-objects.ts";
import { bundlesRevoked } from "./packages/approvals.ts";
import { deletePreviewModules, frameKept, frameLookMs } from "./page-frame.ts";
import { withinBuildWait } from "./pages.ts";
import {
  buildFailed,
  previewBuild,
  refreshOf,
  stagedPreview,
} from "./preview-build.ts";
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
//   (draft-followers.ts), told of each change it lands.
//
// A restart loses its reports, which a page's next call makes again.

/** How often a check waiting for the preview reads its reports again. */
const pollMs = 100;

/**
 * The pauses before a look after the build kept that failed is tried
 * again (`#lookAfterKept`), doubling, as the audit outbox's do.
 */
const lookRetryMs = { first: 5000, most: 15 * 60 * 1000 };

/** Where the seed of the preview's test store is kept. */
const seedKey = "seed";

/** Where the test stores the preview named are kept, by ID. */
const storesKey = "stores";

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

export class AppPreview extends DurableObject<Env> {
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
  /** The draft's seals running here, and its recent failures (draft-seals.ts). */
  readonly #seals = new DraftSeals();
  /** The draft's builds for its frames (preview-results.ts). */
  readonly #results = new PreviewResults<Prepared>(this.ctx.storage.kv);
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

  /** The pause before a failed look after the build kept is tried again. */
  #lookRetryMs = lookRetryMs.first;

  /**
   * Sets the object's one alarm for the soonest of its duties: its draft's
   * audit, and looking after the build it keeps while that stands in for a
   * draft refused (`#lookAfterKept`).
   */
  #wake(): void {
    wakeFor(this.ctx, [
      () => this.#draft?.nextWake() ?? null,
      () => this.#results.lookAt() ?? null,
    ]);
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
   * at once, and builds it through the gate (`prepare`), then logs the
   * change's one line (`build.gate`), unsampled, with the App's ID and
   * revision and nothing else of it: the write's own stages (its tidy,
   * `tidyMs`, and `writeMs`, from its start in core to the moment it
   * landed), when its write noted them (`write`); every stage of the gate
   * that covered it (`preview.prepare`: its `outcome`, reading the draft,
   * sealing its server code, compiling its pages with the records read and
   * written, their type check, full, with its files, memory and whether
   * its isolate was cold, the server check, the lint, staging, and the
   * App's version built in the draft's place (`standInMs`); `buildMs`,
   * its time here), and `builtRevision` when that gate was of a later
   * revision, which superseded this one; and `ms`, from the landing until
   * both were done.
   */
  async #revised(revision: number): Promise<void> {
    const landed = Date.now();
    this.#followers.tell(revision);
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
    const live = await liveOf(this.env, this.#app);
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

  /**
   * Hands what the draft audited to the log, while any is left, and looks
   * after the build kept once that is due: each whatever the other does.
   * A drain that throws is thrown, as before, for the alarm to be run
   * again.
   */
  override async alarm(): Promise<void> {
    const [drained] = await Promise.allSettled([
      this.#store().drainAudit(loneNotesPerDrain),
      this.#lookAfterKept(),
    ]);
    if (drained.status === "rejected") {
      throw drained.reason;
    }
  }

  /**
   * Looks after the frame of the build kept, once due (`lookAt`), as every
   * read of it does (`#kept`): staged for as long as it stands in for a
   * draft refused, however long ago and by whichever release it was built
   * (page-frame.ts `frameKept`), every `frameLookMs`, so a draft nobody
   * opens keeps it too. Once another build is kept (the draft built again,
   * published or discarded), or none (the App removed, a package of it
   * revoked, its frame gone), it is looked after no more, and goes with
   * the sweep. A look that fails (R2 or the approvals out of reach) is
   * tried again, later each time, never dropped.
   */
  async #lookAfterKept(): Promise<void> {
    const due = this.#results.lookAt();
    if (due === undefined || due > Date.now()) {
      return;
    }
    try {
      await this.#kept();
      this.#lookRetryMs = lookRetryMs.first;
      this.#results.lookAgainAt(Date.now() + frameLookMs);
    } catch (error) {
      log.warn("preview.look_failed", {
        appId: this.#app,
        ...errorFields(error),
      });
      this.#results.lookAgainAt(Date.now() + this.#lookRetryMs);
      this.#lookRetryMs = Math.min(this.#lookRetryMs * 2, lookRetryMs.most);
    }
    this.#wake();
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
   * the frame showing it. `app.not_running` only for an App with no
   * version and no changes, with nothing to show.
   */
  async draft(): Promise<DraftState> {
    this.#reports.opened();
    return await this.#shownOf(this.#stored(), false);
  }

  /**
   * What the preview shows of `draft`, the App's draft as read (`draft`);
   * with `fallback`, the version it is over whatever it holds: what stands
   * in for a draft whose pages don't pass while no build of it did.
   */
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
    this.#gate.erase();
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
   * Forgets every build and verdict of the draft: what decides them (the
   * App's approved packages) changed under the same revision. A build
   * under way keeps nothing, and the draft is built again after it.
   */
  #dropBuilt(): void {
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
  async prepare({ packages }: { packages?: true } = {}): Promise<
    Prepared | undefined
  > {
    if (packages === true) {
      this.#dropBuilt();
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
        const { revision } = this.#stored();
        return {
          line: { appId: this.#app, revision, outcome: "unread" },
          answer: {
            revision,
            outcome: "unchecked",
            builds: unchecked("The draft couldn't be read now: check again."),
          },
        };
      } finally {
        // What it kept or failed may start or end looking after the build
        // kept (preview-results.ts `lookAt`), never at a time past.
        this.#wake();
      }
    });
  }

  /**
   * The gate of the draft as it is now, unless it is built (`prepare`):
   * its line and its answer, or undefined when there was nothing to
   * build. Its verdict is kept unless it couldn't reach one; its frame,
   * once it passed (or shows the App's version, which is live whatever
   * it finds). A refused change leaves the last good build standing,
   * "fixing", whichever release built it: the verdict is this release's
   * alone, and a build of another is never handed out as the draft's now
   * (`#builtFor`). With none staged, the version the draft is over stands
   * in (`fallback`), as it does for a draft whose changes leave it no page.
   */
  async #prepareNow(): Promise<Prepared | undefined> {
    if (this.#results.discarded) {
      return undefined;
    }
    // The App's approved packages as the pass begins: what its verdict is
    // looked up by, and kept by, so one built against approvals since
    // changed is never used, whether or not their change reached here.
    const approval = await currentApproval(this.env, this.#app);
    const draft = this.#stored();
    const { revision } = draft;
    const base = await this.#base(draft);
    // Read as the pass begins: a change of what decides the build while
    // it looks at its frame below makes the pass answer nobody (`drop`).
    const verdict = this.#gate.verdict(revision, approval, base);
    // The build kept, still staged, of whichever release: the draft's last
    // that passed, or the App's version built for it (its own pages, or in
    // place of the draft's, `fallback`). What stands in for the draft.
    const kept = await this.#kept();
    if (
      verdict !== undefined &&
      kept !== undefined &&
      ((kept.revision === revision && (await this.#builtFor(kept, revision))) ||
        this.#results.failure(revision)?.own === true)
    ) {
      return undefined;
    }
    // What decides the build as it starts, before it reads the App's
    // approved packages: a change of them while it runs makes it a build
    // of what is no longer so.
    const generation = this.#results.begin();
    // A refused draft whose last good build still stands, as a restart
    // found it: "fixing" again, built nothing. A draft that changes
    // nothing too: a refused version whose pages compiled kept its own
    // frame (`#gateNow`), found built above.
    if (verdict?.outcome === "refused" && kept !== undefined) {
      this.#results.fail(revision, refusalOf(verdict.builds), true, generation);
      return undefined;
    }
    // One line per build, whatever its outcome: how long each stage took,
    // so a slow change can be told from the logs. Nothing of the person's.
    const started = Date.now();
    const line: StageFields = { appId: this.#app, revision };
    const building = Promise.withResolvers<GateAnswer>();
    this.#building = { revision, generation, answer: building.promise };
    let answer: GateAnswer;
    try {
      answer = await withStages(
        line,
        async () =>
          await this.#gateNow(draft, base, kept !== undefined, {
            approval,
            generation,
            line,
            // A refused change whose last good build went: its verdict
            // stands, and only what stands in for it is built.
            ...(verdict?.outcome === "refused" && changesAnything(draft)
              ? { refused: verdict.builds }
              : {}),
          })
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
    // The App was removed as it built: what it staged goes too, after what
    // the removal deleted (app-removal.ts).
    if (this.#results.discarded) {
      await deletePreviewModules(this.env, this.#app);
    }
    return { line, answer };
  }

  /**
   * The gate of `draft`, over `base` (`#prepareNow`), its verdict and its
   * frame kept as they stand for it, by a build begun at `generation`
   * (preview-results.ts) against the approvals `approval`: what it
   * answers of the draft's revision. Its verdict is kept only when every
   * build in it reached a conclusion (app-gate.ts `concluded`).
   * `keepsLast`: a build of the draft that passed, still staged, stands
   * in while it is refused.
   */
  async #gateNow(
    draft: DraftState,
    base: number | null,
    keepsLast: boolean,
    {
      approval,
      generation,
      line,
      refused,
    }: {
      approval: string | null;
      generation: number;
      line: StageFields;
      refused?: GateBuilds;
    }
  ): Promise<GateAnswer> {
    const { revision } = draft;
    const shown = await this.#shownOf(draft, false);
    const run: GateRun =
      refused === undefined
        ? await gate(this.env, this.#app, shown, this.#gate, this.#sealer)
        : { outcome: "refused", builds: refused, lasting: true };
    const { outcome, builds, frame } = run;
    Object.assign(line, { outcome });
    if (
      refused === undefined &&
      outcome !== "unchecked" &&
      run.lasting &&
      this.#results.holds(generation)
    ) {
      this.#gate.keepVerdict(revision, base, approval, outcome, builds);
    }
    const showsVersion = !changesAnything(draft);
    if (frame !== undefined && (outcome === "passed" || showsVersion)) {
      this.#keepFrame(frame, shown, revision, generation, line);
    } else if (outcome === "unchecked") {
      this.#results.fail(
        revision,
        pageErrors.create("page.build_slow"),
        false,
        generation
      );
    } else if (showsVersion) {
      this.#results.fail(
        revision,
        outcome === "passed"
          ? pageErrors.create("page.not_found")
          : refusalOf(builds),
        true,
        generation
      );
    } else {
      await this.#standIn(draft, base, keepsLast, run, { generation, line });
    }
    return { revision, outcome, builds };
  }

  /**
   * What stands for `draft`, over `base`, whose changes leave it no page
   * or whose gate refused it (`run`): its last good build, when one
   * stands (`keepsLast`), or else the version it is over,
   * built in its place (`fallback`); the refusal noted for its frames.
   * The version is built for its frame alone, as a version opened
   * read-only is (`previewBuild`): it is no verdict, so it is never gated,
   * and it leaves the gate's records as the draft's last gate used them.
   * Whatever building it throws leaves the gate's answer as it is.
   */
  async #standIn(
    draft: DraftState,
    base: number | null,
    keepsLast: boolean,
    run: Pick<GateRun, "outcome" | "builds">,
    { generation, line }: { generation: number; line: StageFields }
  ): Promise<void> {
    const { revision } = draft;
    const left = run.outcome === "passed";
    const refusal = left ? undefined : refusalOf(run.builds);
    if (base !== null && (left || !keepsLast)) {
      try {
        const version = await this.#shownOf(draft, true);
        const page = await timedStage(
          "standInMs",
          async () =>
            await previewBuild(this.env, this.#app, {
              files: await filesOf(this.env, appKind, this.#app, version),
              references: async () =>
                await draftReferences(
                  this.env,
                  this.#app,
                  version,
                  this.#sealer
                ),
            })
        );
        const { artifact, staged } = await stagedPreview(
          this.env,
          this.#app,
          page,
          { updates: true }
        );
        this.#keepFrame(
          { page, artifact, staged },
          version,
          revision,
          generation,
          line,
          { fallback: true }
        );
        if (refusal !== undefined) {
          this.#results.fail(revision, refusal, true, generation);
        }
        return;
      } catch (error) {
        // No version of the App builds, or not now: the draft's own
        // failure, for its frames. Only what no build says is logged.
        if (!isExpectedError(error)) {
          log.warn("preview.stand_in_failed", {
            appId: this.#app,
            ...errorFields(error),
          });
        }
      }
    }
    // Its last good build stands, or no version of the App builds: the
    // draft's own failure.
    this.#results.fail(
      revision,
      refusal ?? pageErrors.create("page.not_found"),
      true,
      generation
    );
  }

  /** The draft's own seals: never a call of this object back into itself. */
  readonly #sealer = async (env: Env, seal: DraftSeal): Promise<string> =>
    await this.#seals.seal(env, seal);

  /**
   * Keeps `frame`, the pages of `shown` that stand for the draft at
   * `revision`, as the build its frames open on, unless what decides it
   * changed since generation `generation` began (preview-results.ts).
   */
  #keepFrame(
    frame: GateFrame,
    shown: DraftState,
    revision: number,
    generation: number,
    line: StageFields,
    { fallback = false }: { fallback?: boolean } = {}
  ): void {
    const shows =
      shown.base !== null && !changesAnything(shown) ? shown.base : undefined;
    this.#results.keep(
      {
        revision,
        artifact: frame.artifact,
        refresh: refreshOf(revision, frame.page, shows),
        graphs: graphsOfModules(Object.keys(frame.page.code.addresses)),
        ...(fallback ? { fallback: true } : {}),
      },
      generation
    );
    Object.assign(line, {
      shows: fallback ? "fallback" : "draft",
      staging: frame.staged ? "staged" : "kept",
    });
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
   * verdict. `draft.conflict` for a revision the draft never reached.
   */
  async checked(revision: number): Promise<GateAnswer> {
    const answered = await withinBuildWait(
      this.env,
      async () => await this.#checked(revision)
    );
    return answered === "late" ? { revision, outcome: "pending" } : answered;
  }

  /**
   * What the gate of the draft at `revision` under way answers, unless
   * what decides it changed as it ran (the App's approved packages,
   * `prepare`), which makes its answer one of what no longer holds; or
   * else the next build's, which that change asked for.
   */
  async #buildOf(revision: number): Promise<GateAnswer | undefined> {
    const building = this.#building;
    if (building?.revision === revision) {
      const answer = await building.answer;
      if (this.#results.holds(building.generation)) {
        return answer;
      }
    }
    const prepared = await this.prepare();
    return prepared?.answer;
  }

  /** See `checked`, with no wait. */
  async #checked(revision: number): Promise<GateAnswer> {
    for (let waited = false; ; waited = true) {
      // oxlint-disable-next-line no-await-in-loop -- read again after the build it waited for
      const approval = await currentApproval(this.env, this.#app);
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
   * The build kept for the frames, while it may be handed out: every
   * package graph it bundles still approved, as its frame's document
   * checks (`bundlesRevoked`), and its frame still staged (`frameKept`,
   * which puts it again in place once old). Every way a kept build leaves
   * this object reads it here. One that bundles a graph revoked since,
   * though no revocation reached this object (its prepare lost on the
   * way), is dropped before anything of it is put again, so the draft is
   * built again, and nothing of it is handed out meanwhile. One whose
   * frame went is forgotten, and built as none kept. What putting it
   * again staged once the App was removed (app-removal.ts deleting its
   * preview's modules meanwhile) goes again, as `#prepareNow` does.
   */
  async #kept(): Promise<PreviewResult | undefined> {
    const kept = this.#results.kept();
    if (kept === undefined) {
      return undefined;
    }
    if (await bundlesRevoked(this.env, kept.graphs)) {
      this.#dropBuilt();
      return undefined;
    }
    const staged = await frameKept(this.env, kept.artifact);
    if (this.#results.discarded) {
      await deletePreviewModules(this.env, this.#app);
      return undefined;
    }
    if (!staged) {
      this.#results.forget(kept.artifact);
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
   * Only with no build kept at all (none made yet, or its frame gone)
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
