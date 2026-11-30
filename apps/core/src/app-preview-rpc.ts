import { appDataErrors } from "@grasp-os/shared/app-data";
import type { AppDataPage, AppDataTable } from "@grasp-os/shared/app-data";
import type { AppPreviewApi } from "@grasp-os/shared/app-review";
import { appErrors } from "@grasp-os/shared/apps";
import { previewShownSchema, readOnlyRevision } from "@grasp-os/shared/chat";
import type {
  PreviewAt,
  PreviewBundle,
  PreviewShown,
  PreviewUpdate,
} from "@grasp-os/shared/chat";
import { isExpectedError } from "@grasp-os/shared/errors";
import type { AppId } from "@grasp-os/shared/ids";
import { errorFields, log } from "@grasp-os/shared/log";
import {
  pageErrors,
  pageHrefSchema,
  pageProblemSchema,
  previewStartSchema,
} from "@grasp-os/shared/pages";
import type { PageProblem, PreviewStart } from "@grasp-os/shared/pages";
import type { Identity } from "@grasp-os/shared/rpc";
import { drizzle } from "drizzle-orm/d1";

import { appDraftedAt } from "./app-drafted.ts";
import type { PreviewOpened } from "./app-preview.ts";
import {
  appFor,
  appKind,
  changeEntry,
  editableApp,
  findVersion,
} from "./apps.ts";
import { auditedBatch, outboxed } from "./audit-outbox.ts";
import { draftReferences, draftTestData } from "./draft-runs.ts";
import type { DraftState } from "./draft-store.ts";
import { filesOf } from "./drafts.ts";
import { appPreview } from "./durable-objects.ts";
import { checkpointOfObject } from "./object-drafts.ts";
import { leaseFor } from "./page-delivery.ts";
import { frameAccess, updatingFrameAccess } from "./page-frame.ts";
import {
  draftPreview,
  previewBuild,
  stageClock,
  stagedPreview,
} from "./preview-build.ts";
import { previewResultFormat } from "./preview-results.ts";
import type { PreviewResult } from "./preview-results.ts";
import { CoreRpcTarget } from "./rpc-target.ts";
import { withPerson } from "./session-check.ts";
import type { SessionCheck } from "./session-check.ts";

// A signed-in person's `apps.preview` (GRA-1665): each App's one preview
// of its draft (app-preview.ts), which every builder shares, on one store
// of test data. Only a builder of the App previews it, checked at every
// call, and an archived App has none. The preview's frames call the draft
// on the path every page calls on, under the lease the bundle carries
// (page-calls.ts, draft-runs.ts); each open frame follows the draft's
// writes through `drafts.watch` (drafts-rpc.ts).
//
// Opening the draft as it is now, and taking its writes, build nothing
// here: the App's preview object built each change as it came, and keeps
// the last build that built (app-preview.ts `opened`, `prepared`). What
// this adds is each viewer's own: their frame token and lease.

/** The code a refusal carries, for a log line: never its message. */
const codeOf = (error: unknown): string =>
  isExpectedError(error) ? error.code : "error";

/**
 * What an open frame showing `shown` takes of `result`, the build of the
 * draft at the revision it asked for (`PreviewUpdate`): a build of the
 * App's version for a frame showing that version is `unchanged`; one of
 * another version, or a version in place of a draft with no page left
 * (`fallback`), is opened afresh (`restart`); anything else is swapped
 * in (`refresh`), the draft's changes, or the version a draft that
 * changes nothing shows.
 */
const updateOf = (
  app: AppId,
  { refresh, fallback }: PreviewResult,
  shown: PreviewShown
): PreviewUpdate => {
  if (refresh.appVersion !== undefined) {
    if (shown.appVersion === refresh.appVersion) {
      return { app, unchanged: true };
    }
    if (shown.appVersion !== undefined || fallback === true) {
      return { app, restart: true };
    }
  }
  return { app, refresh };
};

/**
 * MIXED VERSIONS, FOR ONE RELEASE ONLY: delete this function and
 * `builtHereWhileObjectsUpdate`, and their uses in `#opened` and
 * `#prepared`, in the release after the one that added
 * `AppPreview.opened` and `AppPreview.prepared`, once that runs on every
 * organisation.
 *
 * For the 15 minutes a deploy takes to reach every object, a Worker of
 * this release may reach an `AppPreview` of the release before, which
 * builds nothing (workerd's refusal of a method an object lacks): the
 * draft is then built here, as that release built it, kept nowhere. Any
 * other failure is the object's to answer.
 */
const lacks = (error: unknown, method: "opened" | "prepared"): boolean =>
  error instanceof Error &&
  error.message ===
    `The RPC receiver does not implement the method "${method}".`;

/** See `lacks`: the draft's preview built in this request, as the release before did. */
const builtHereWhileObjectsUpdate = async (
  env: Env,
  id: AppId,
  error: unknown
): Promise<PreviewResult & { failed?: unknown }> => {
  log.warn("preview.built_here", { appId: id, ...errorFields(error) });
  const preview = appPreview(env, id);
  const { staged: _staged, ...built } = await draftPreview(
    env,
    id,
    {
      shown: async (fallback) => await preview.draft({ fallback }),
      keepReferences: async (references) => {
        await preview.keepReferences(references);
      },
      referencesKept: async () => await preview.referencesKept(),
      keepsLast: false,
    },
    stageClock().timed
  );
  return { ...built, format: previewResultFormat, toolchain: "" };
};

export class AppPreviewRpc extends CoreRpcTarget implements AppPreviewApi {
  readonly #env: Env;
  readonly #check: SessionCheck;

  constructor(env: Env, check: SessionCheck) {
    super();
    this.#env = env;
    this.#check = check;
  }

  /** The App's preview of its draft (app-preview.ts). */
  #previewOf(app: AppId) {
    return appPreview(this.#env, app);
  }

  /**
   * Clears the test data of the App's preview, for everyone who builds
   * it (`AppPreview.resetData`): only while the person builds the App and
   * it isn't archived. Audited as theirs first.
   */
  async resetData(app: string): Promise<void> {
    await withPerson(this.#check, async (by) => {
      const { id } = await editableApp(this.#env, by, app);
      const db = drizzle(this.#env.DB);
      await auditedBatch(this.#env, db, [
        outboxed(db, changeEntry(by, "app.preview.reset", id, {})),
      ]);
      await this.#previewOf(id).resetData();
    });
  }

  /**
   * The preview's test data, for one who builds the App: what the Data
   * view shows in place of the App's records while it shows the draft
   * (draft-runs.ts, `draftTestData`).
   */
  async tables(app: string): Promise<AppDataTable[]> {
    return await withPerson(this.#check, async (by) => {
      const { id } = await editableApp(this.#env, by, app);
      const tables = await draftTestData(this.#env, by, id);
      if (!Array.isArray(tables)) {
        throw new TypeError("The preview answered a page for its tables");
      }
      return tables;
    });
  }

  async records(
    app: string,
    table: string,
    cursor: string | null
  ): Promise<AppDataPage> {
    return await withPerson(this.#check, async (by) => {
      const { id } = await editableApp(this.#env, by, app);
      if (
        typeof table !== "string" ||
        (cursor !== null && typeof cursor !== "string")
      ) {
        throw appDataErrors.create("app_data.invalid");
      }
      const page = await draftTestData(this.#env, by, id, { table, cursor });
      if (Array.isArray(page)) {
        throw new TypeError("The preview answered tables for a page");
      }
      return page;
    });
  }

  /**
   * The pages of the App's draft, to preview: only while the person
   * builds the App, as the agent must to write it. The draft as it is now
   * opens on what its preview object built of it (`AppPreview.opened`): at
   * once, the last build that built while a newer change builds or
   * doesn't; waiting only while none is kept. With `checkpoint`, of that
   * checkpoint of the draft, read-only: built as it is asked, at
   * `readOnlyRevision`, with no lease, so it calls nothing. With
   * `version` instead, of that version of the App, read-only the same
   * way.
   */
  async open(
    app: string,
    checkpoint?: number,
    version?: number
  ): Promise<PreviewBundle> {
    return await withPerson(this.#check, async (by) => {
      // As its recheck (`buildsNow`): an archived App has no preview.
      const { id, name } = await editableApp(this.#env, by, app);
      // One line per open, whatever its outcome: what it opened on, and
      // whether it waited for a build. Nothing of the person's.
      const started = Date.now();
      const line: Record<string, string | number> = { appId: id };
      try {
        const bundle =
          checkpoint === undefined && version === undefined
            ? await this.#openNow(by, id, name, line)
            : await this.#openReadOnly(id, name, { checkpoint, version });
        line.outcome = "opened";
        return bundle;
      } catch (error) {
        Object.assign(line, { outcome: "failed", code: codeOf(error) });
        throw error;
      } finally {
        log.info("preview.open", { ...line, ms: Date.now() - started });
      }
    });
  }

  /**
   * The bundle of `by`'s preview of App `id`'s draft as it is now: the
   * build its object answers (`#opened`), framed with a token that takes
   * the draft's updates and a lease for `by` on the draft. Its updates
   * follow the draft's revisions from the one it shows, and its calls the
   * draft as it is then, on the path every page calls on (page-calls.ts):
   * the lease names them and the App's draft, and nothing of the App's
   * release. Said to be a `fallback`, which the frame shows as a problem
   * being fixed, when it shows what stands in for the draft's newest
   * change, which doesn't build.
   */
  async #openNow(
    by: Identity,
    id: AppId,
    name: string,
    line: Record<string, string | number>
  ): Promise<PreviewBundle> {
    const { result, state, waited } = await this.#opened(id);
    Object.assign(line, {
      revision: result.revision,
      state,
      shows: result.fallback === true ? "fallback" : "draft",
      opened: waited ? "waited" : "at once",
    });
    const { artifact, refresh } = result;
    return {
      app: id,
      name,
      revision: result.revision,
      artifact,
      frameToken: await updatingFrameAccess(this.#env, artifact),
      refresh,
      lease: await leaseFor(this.#env, by.userId, id, {
        kind: "draft",
        artifact,
      }),
      ...(result.fallback === true || state === "fixing"
        ? { fallback: true }
        : {}),
      ...(state === "behind" ? { behind: true } : {}),
      ...(waited ? { cold: true } : {}),
    };
  }

  /** What App `id`'s preview object opens on (`AppPreview.opened`). */
  async #opened(id: AppId): Promise<PreviewOpened> {
    try {
      return await this.#previewOf(id).opened();
    } catch (error) {
      if (!lacks(error, "opened")) {
        throw error;
      }
      const { failed, ...result } = await builtHereWhileObjectsUpdate(
        this.#env,
        id,
        error
      );
      return {
        result,
        state: failed === undefined ? "current" : "fixing",
        waited: true,
      };
    }
  }

  /** The build of App `id`'s draft at `revision` (`AppPreview.prepared`). */
  async #prepared(id: AppId, revision: number): Promise<PreviewResult> {
    try {
      return await this.#previewOf(id).prepared(revision);
    } catch (error) {
      if (!lacks(error, "prepared")) {
        throw error;
      }
      const { failed, ...built } = await builtHereWhileObjectsUpdate(
        this.#env,
        id,
        error
      );
      if (built.revision !== revision) {
        throw appErrors.create("app.preview_outdated");
      }
      // Its pages don't build: the frame keeps what it shows, and hears why.
      if (failed !== undefined) {
        throw failed instanceof Error
          ? failed
          : new Error("The draft's pages don't build.");
      }
      return built;
    }
  }

  /**
   * What an open frame of the App's draft at `revision`, the newest the
   * asker knows of, takes now (`updateOf`): only while the person builds
   * the App, as for `open`. The build of that revision its preview object
   * made as the draft changed, waited for while it is under way
   * (`AppPreview.prepared`); why it didn't build, so the frame keeps what
   * it shows and says the problem is being fixed;
   * `app.preview_outdated` once the draft moved past `revision`, as the
   * asker then hears of a newer one. `shown` is what the frame shows.
   */
  async update(
    app: string,
    revision: number,
    shown: PreviewShown
  ): Promise<PreviewUpdate> {
    return await withPerson(this.#check, async (by) => {
      const { id } = await editableApp(this.#env, by, app);
      if (!Number.isSafeInteger(revision)) {
        throw pageErrors.create("page.invalid");
      }
      const frame = pageErrors.parse("page.invalid", previewShownSchema, shown);
      return updateOf(id, await this.#prepared(id, revision), frame);
    });
  }

  /**
   * What a read-only preview of App `id` opens: its checkpoint `checkpoint`,
   * or else its version `version` as a draft over it with no changes.
   */
  async #readOnlyDraft(
    id: AppId,
    {
      checkpoint,
      version,
    }: { checkpoint?: number | undefined; version?: number | undefined }
  ): Promise<DraftState> {
    if (checkpoint !== undefined) {
      return await checkpointOfObject(
        await appDraftedAt(this.#env, id),
        checkpoint
      );
    }
    const found = await findVersion(this.#env, id, version);
    return {
      base: found.version,
      changes: {},
      definition: null,
      revision: readOnlyRevision,
    };
  }

  /**
   * The bundle of a read-only preview of App `id` (`#readOnlyDraft`):
   * one person's click, never asked for again by a write, built as it is
   * asked, through the build cache. Opened read-only, it names no
   * revision a draft is at (`readOnlyRevision`), and gets no lease and no
   * updates: nothing it calls runs, even when it is the draft as it is
   * now, and it is staged apart from the draft's writes.
   */
  async #openReadOnly(
    id: AppId,
    name: string,
    asked: { checkpoint?: number | undefined; version?: number | undefined }
  ): Promise<PreviewBundle> {
    const draft = await this.#readOnlyDraft(id, asked);
    const built = await previewBuild(this.#env, id, {
      files: await filesOf(this.#env, appKind, id, draft),
      references: async () => ({
        references: await draftReferences(this.#env, id, draft),
        serverUnbuilt: false,
      }),
    });
    const { artifact, staged } = await stagedPreview(this.#env, id, built, {
      updates: false,
    });
    return {
      app: id,
      name,
      revision: readOnlyRevision,
      artifact,
      frameToken: await frameAccess(this.#env, artifact),
      ...(staged ? { cold: true } : {}),
    };
  }

  /**
   * Logs how a frame of the preview started, as its page measured it
   * (`preview.started`): only from one who builds the App, held to the
   * report's shape, nothing of theirs in it.
   */
  async started(app: string, start: PreviewStart): Promise<void> {
    await withPerson(this.#check, async (by) => {
      const { id } = await appFor(this.#env, by, app, "builder");
      const told = pageErrors.parse("page.invalid", previewStartSchema, start);
      const { cold, ...measured } = told;
      log.info("preview.started", {
        appId: id,
        ...measured,
        // Whether its open waited for a build, as none was kept.
        opened: cold === true ? "waited" : "at once",
      });
    });
  }

  /**
   * Keeps what a page of the draft's preview reported, for the next check
   * of the draft by any builder's agent: text its code wrote, held to
   * size (`pageProblemSchema`).
   */
  async report(
    app: string,
    at: PreviewAt,
    path: string,
    problem: PageProblem
  ): Promise<void> {
    await withPerson(this.#check, async (by) => {
      const { id } = await appFor(this.#env, by, app, "builder");
      const shownOn = pageErrors.parse("page.invalid", pageHrefSchema, path);
      const reported = pageErrors.parse(
        "page.invalid",
        pageProblemSchema,
        problem
      );
      await this.#previewOf(id).report(at, shownOn, reported);
    });
  }
}
