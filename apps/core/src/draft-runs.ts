import { serverFunctionsIn } from "@grasp-os/runtime/definition";
import { declaredBinding, generateModules } from "@grasp-os/runtime/host";
import type { AppDataPage, AppDataTable } from "@grasp-os/shared/app-data";
import type { TestDataEmptied } from "@grasp-os/shared/app-review";
import { appErrors } from "@grasp-os/shared/apps";
import { actorOf } from "@grasp-os/shared/audit";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { isExpectedError } from "@grasp-os/shared/errors";
import { functionErrors } from "@grasp-os/shared/functions";
import type { FunctionResult } from "@grasp-os/shared/functions";
import { storeIdSchema } from "@grasp-os/shared/ids";
import type { AppId, StoreId } from "@grasp-os/shared/ids";
import { canonicalJson, canonicalText } from "@grasp-os/shared/json";
import { errorFields, log } from "@grasp-os/shared/log";
import { permissionErrors } from "@grasp-os/shared/permissions";
import { roleErrors } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import type { WriterRoles } from "@grasp-os/shared/stores";
import { waitUntil } from "cloudflare:workers";

import { memberFunctionRoles } from "./app-access.ts";
import { testDataOf } from "./app-data.ts";
import { schemaIdsOf } from "./app-definition.ts";
import {
  publicFunctionOf,
  readFunctionRequest,
  refusalOf,
} from "./app-functions.ts";
import type {
  Commit,
  FunctionAnswer,
  FunctionRequest,
} from "./app-functions.ts";
import {
  answerPeople,
  isPeoplePath,
  memberPeople,
  peopleReadOf,
} from "./app-people.ts";
import type { Release } from "./app-releases.ts";
import { editableApp } from "./apps.ts";
import { throwawayStore } from "./data-stores.ts";
import type { OpenStore } from "./data-stores.ts";
import { pageModulesOf } from "./draft-references.ts";
import type { PageModules } from "./draft-references.ts";
import {
  draftSealKey,
  draftSource,
  readSeal,
  releaseOfEntry,
  requireApprovedPackages,
  sealOfSource,
} from "./draft-seals.ts";
import type { DraftSeal, DraftSource } from "./draft-seals.ts";
import type { DraftState } from "./draft-store.ts";
import { appPreview, callObject } from "./durable-objects.ts";
import { hostFunctionCall } from "./function-host.ts";
import type { Invocation, ProgressSink, RunOrigin } from "./function-host.ts";
import { checkedValue, isWorkflowMutationPath } from "./page-workflows.ts";
import { functionProblem } from "./preview-reports.ts";
import { hostedRelease, noStore } from "./release-runner.ts";
import type { SchemaIds } from "./schema-changes.ts";
import {
  isWorkflowQueryPath,
  workflowQueryOf,
} from "./workflow-reference-queries.ts";

// An App's preview of its one shared draft (GRA-1665): the draft, sealed
// as the version it would become, run by the function host as a version
// is (function-host.ts), and reached through pages' one call path
// (page-calls.ts for calls and actions, app-frame-rpc.ts for live
// queries) at the draft's own address, by a frame whose build core marked
// as the draft's (app-hosts.ts, page-delivery.ts). Every builder of the App previews the same draft,
// each as themselves, on one store of test data they share (the App's
// preview, app-preview.ts, names it).
// A draft is code nobody reviewed, written by an agent from what it was
// told. Threat model, and how each is closed:
//
// - The draft reaches the App's data: nothing names the App's store. The
//   draft's release binds none (`loadDraftRelease` refuses one that
//   does), and every invocation is handed the preview's throwaway store
//   (`draftStore`): a store object no inventory lists and no release
//   binds, named by the App and its preview's seed, which refuses to be a
//   listed store (`DataStore.keepThrowaway`).
// - The draft reaches outside systems, or starts real work: its
//   invocations bind no resource but sample data (sample-resources.ts,
//   which has its threat model): mail and calendars this release made up,
//   never a connection, the Brain, a model, a template or another App.
//   They start no workflow, send no run an event and tell no webhook. The
//   function host refuses each such request as the preview's limit
//   (`app.preview_side_effect` for a change, `app.preview_no_sample` for
//   what has no sample, `Invocation.preview`); a page's workflow commands
//   and watches, and a workflow reference's queries, are refused before
//   anything runs, with the same codes. Its code runs in the release
//   runner's isolates, with no network and no env.
// - Someone who doesn't build the App: the draft's address takes only
//   its own cookie, for one person, who must build the App, read again before
//   the call starts and before every protected step (`builderGate`). Each
//   call runs as its caller, with their roles: the test data is all the
//   builders share.
// - Other code runs than the draft's: it is sealed from the draft's files
//   as they are now (`sealDraftRelease`, every check a version's seal
//   makes), by the App's preview object once for everyone, and kept under
//   the hash of everything that decides the seal, signed in R2 and loaded
//   back through `loadRelease`'s own checks wherever it is read
//   (draft-seals.ts, which has the threat model of what it keeps).
// - What someone typed into a preview stays: it is the App's test data,
//   kept however long nobody uses it, carried across the draft's data
//   model changes as a publish carries the App's records, and emptied for
//   good when a builder resets the test data, a change of the data model
//   can't carry it, or the App is removed (`DataStore.emptyThrowaway`,
//   app-preview.ts `testStore`), which refuses every call after, one under
//   way included; the preview then names a new store. A call that read the
//   seed before a reset never writes after it, and one of an earlier
//   revision never takes the store back to an older schema
//   (`app.preview_outdated`).
// - One App's test data reaches another's: a store per App and preview
//   seed, shared with nothing outside the App's builders, who build its
//   code and read its live data already.

/**
 * What a build of an App's preview runs on, kept with it (app-preview.ts):
 * its server code sealed, under its key (draft-seals.ts `draftSealKey`)
 * and the version it was sealed as, and its schema's stable IDs.
 */
export interface BuildRun {
  readonly seal: string;
  readonly version: number;
  readonly ids: SchemaIds;
}

/** What one call of a draft's preview runs on. */
export interface DraftRun {
  readonly app: AppId;
  /**
   * The revision of the build it runs (the draft's, or the App's version
   * in its place): what the call's problems and logs are filed under.
   */
  readonly revision: number;
  /**
   * Whether the draft has changes of its own, whose problems the agent's
   * check reads: one that changes nothing previews the App's latest version.
   */
  readonly own: boolean;
  /**
   * Whether it is the build of the draft as it is now: not while the
   * draft's newest change still builds or doesn't build, and the last
   * build that did runs in its place.
   */
  readonly current: boolean;
  /**
   * The seed the App's preview names its throwaway store by
   * (`AppPreview.testStore`): new once the test data is reset, or a
   * change of the draft's data model couldn't carry it.
   */
  readonly seed: string;
  readonly release: Release;
  /** The stable IDs its definition gives its schema (app-definition.ts). */
  readonly ids: SchemaIds;
}

/**
 * Keeps `value` under `key` in `cache` as the most recently used, the
 * least recently used dropped past `max`.
 */
const remember = <V>(
  cache: Map<string, V>,
  max: number,
  key: string,
  value: V
): void => {
  cache.delete(key);
  cache.set(key, value);
  if (cache.size > max) {
    const [oldest] = cache.keys();
    if (oldest !== undefined) {
      cache.delete(oldest);
    }
  }
};

/**
 * The most sealed drafts one isolate keeps: each holds its App's modules
 * and its own copy of the server SDK, a quarter of a megabyte for a small
 * App, and R2 holds every one besides.
 */
const maxSealedDrafts = 16;

/**
 * Drafts sealed and loaded in this isolate, by their key
 * (draft-seals.ts), the most recently used last: the release itself,
 * never a promise of it.
 */
const sealedDrafts = new Map<string, Release>();

/** Keeps `release` under `key` as the most recently used. */
const keepSealed = (key: string, release: Release): void => {
  remember(sealedDrafts, maxSealedDrafts, key, release);
};

/**
 * The entry of `seal` as the App's preview object answers it, kept or
 * sealed there (`AppPreview.seal`), asked again should the object restart
 * under the call (`callObject`). Throws as the seal does.
 */
const sealInPreview = async (env: Env, seal: DraftSeal): Promise<string> => {
  const { app, ...draft } = seal;
  return await callObject(async () => await appPreview(env, app).seal(draft));
};

/**
 * How a seal no isolate or R2 holds is had: from the App's preview object
 * (`sealInPreview`), or, inside that object, from its own seals.
 */
export type Sealer = (env: Env, seal: DraftSeal) => Promise<string>;

/** `seal`'s release as `sealer` answers it. */
const releaseFromSealer = async (
  env: Env,
  seal: DraftSeal,
  sealer: Sealer
): Promise<Release> => {
  const release = await releaseOfEntry(env, seal, await sealer(env, seal));
  if (release === undefined) {
    throw new Error("The draft's preview sealed a release that doesn't load.");
  }
  return release;
};

/**
 * `source`, a draft of `app` as `version`, sealed and loaded back through
 * the same checks as a version's release (draft-seals.ts): from this
 * isolate, from R2, or from the App's preview object, which seals it once
 * for everyone (`sealInPreview`). Only its code and tests are sealed
 * (`appCodeAndTestFiles`, the very selection its build and check make),
 * so a write of a page seals nothing again; a seal that failed is never
 * kept here. Inside the App's preview object, from its own seals
 * (`sealer`) alone, which read R2: this isolate's memory is its callers'.
 */
const sealedRelease = async (
  env: Env,
  app: AppId,
  version: number,
  source: DraftSource,
  sealer?: Sealer
): Promise<Release> => {
  const seal = sealOfSource(app, version, source);
  let release: Release;
  if (sealer === undefined) {
    const key = await draftSealKey(env, seal);
    const inR2 = sealedDrafts.has(key)
      ? undefined
      : await readSeal(env, key, seal);
    release =
      sealedDrafts.get(key) ??
      inR2?.release ??
      (await releaseFromSealer(env, seal, sealInPreview));
    keepSealed(key, release);
  } else {
    release = await releaseFromSealer(env, seal, sealer);
  }
  await requireApprovedPackages(env, release);
  return release;
};

/**
 * What `draft`, a draft of `app`, holds (`draftSource`, of `files` where
 * they were read already) and the release it seals to (`sealedRelease`);
 * null for a draft that holds nothing.
 */
const sealedDraft = async (
  env: Env,
  app: AppId,
  draft: DraftState,
  {
    sealer,
    files,
  }: { sealer?: Sealer; files?: ReadonlyMap<string, string> } = {}
) => {
  const source = await draftSource(env, app, draft, files);
  return source === null
    ? null
    : {
        source,
        release: await sealedRelease(
          env,
          app,
          (draft.base ?? 0) + 1,
          source,
          sealer
        ),
      };
};

/**
 * The release `draft`, a draft of `app`, seals to (`sealedRelease`), the very one
 * its calls run on: what a review of the draft reads its manifest from
 * (app-review.ts), and the draft's gate its pages' references and its
 * server check's registration (app-gate.ts). Of the draft's `files`,
 * where its caller read them already. Null for a draft that holds
 * nothing; throws as the seal does.
 */
export const draftRelease = async (
  env: Env,
  app: AppId,
  draft: DraftState,
  files?: ReadonlyMap<string, string>
): Promise<Release | null> => {
  const drafted = await sealedDraft(env, app, draft, { files });
  return drafted?.release ?? null;
};

/**
 * The page modules `release` generates for pages of `files`, the code it
 * was sealed from (`draftReferences`). Null when it generates none.
 */
export const releaseReferences = async (
  release: Release,
  files: Readonly<Record<string, string>>
): Promise<PageModules | null> =>
  pageModulesOf(await generateModules(release.app, serverFunctionsIn(files))) ??
  null;

/**
 * The page modules (`PageModules`: the `@server/_generated/api`
 * references and the release's functions) the pages of `draft`, a draft
 * of `app` (now, or a kept version of it), build with: generated from the
 * release the draft seals to (`sealedRelease`), the very one its calls run on.
 * Null when it generates none; throws as the seal does.
 */
export const draftReferences = async (
  env: Env,
  app: AppId,
  draft: DraftState
): Promise<PageModules | null> => {
  const drafted = await sealedDraft(env, app, draft);
  if (drafted === null) {
    return null;
  }
  const { source, release } = drafted;
  return await releaseReferences(release, Object.fromEntries(source.files));
};

/**
 * The release `run`, a build of App `app`'s preview, runs on: its sealed
 * server code as the build kept it (draft-seals.ts `readSeal`), from
 * this isolate or R2; undefined once it is gone.
 */
export const releaseOfRun = async (
  env: Env,
  app: AppId,
  run: BuildRun
): Promise<Release | undefined> => {
  const inR2 = sealedDrafts.has(run.seal)
    ? undefined
    : await readSeal(
        env,
        run.seal,
        { app, version: run.version },
        { throwOnError: true }
      );
  const release = sealedDrafts.get(run.seal) ?? inR2?.release;
  if (release !== undefined) {
    keepSealed(run.seal, release);
  }
  return release;
};

/**
 * What App `app`'s preview runs on now, for `by`: only while they build
 * the App and it isn't archived, as `admitted` decided it (the roles a
 * page's call was admitted on, call-admission.ts, which refuse an
 * archived App) or as read now. The build the preview shows now (its
 * last that passed, or the App's version in its place), on the server
 * code its pages were built against, never the draft's newer code.
 */
export const draftRunOf = async (
  env: Env,
  by: Pick<Identity, "userId" | "role" | "teams" | "staff">,
  app: AppId,
  options: {
    readonly admitted?: WriterRoles;
    readonly origin?: DraftCallOptions["origin"];
  } = {}
): Promise<DraftRun> => {
  if (options.admitted === undefined) {
    await editableApp(env, by, app);
  } else if (!options.admitted.appBuilder) {
    throw roleErrors.create("role.forbidden");
  }
  const { shown, seed } = await appPreview(env, app).run(
    options.origin !== "agent"
  );
  // An App with no server code has nothing to call.
  if (shown.run === undefined) {
    throw appErrors.create("app.not_running");
  }
  const release = await releaseOfRun(env, app, shown.run);
  if (release === undefined) {
    try {
      await appPreview(env, app).dropUnreadableRun(
        shown.revision,
        shown.run.seal
      );
    } catch (error) {
      log.warn("preview.drop_unreadable_failed", {
        appId: app,
        ...errorFields(error),
      });
    }
    throw appErrors.create("app.preview_outdated");
  }
  await requireApprovedPackages(env, release);
  return {
    app,
    revision: shown.revision,
    own: shown.own,
    current: shown.current,
    seed,
    release,
    ids: shown.run.ids,
  };
};

/**
 * The gate of every call of a preview, for `userId`: an active member who
 * builds the App, read now. Before the call starts (unless its admission
 * read it, `gateFrom`), and again before each commit, so losing the role
 * stops a call already running.
 */
const builderGate =
  (env: Env, userId: string, app: AppId) => async (): Promise<WriterRoles> => {
    // Their membership and their roles in the App, in one round trip.
    const roles = await memberFunctionRoles(env, userId, app);
    if (roles === undefined) {
      throw permissionErrors.create("permission.person_inactive");
    }
    if (!roles.appBuilder) {
      throw roleErrors.create("role.forbidden");
    }
    return roles;
  };

/**
 * The one gate of a preview's call (`Invocation.authorize`), starting from
 * `first`, the roles its first check let it in on: the call's start is
 * decided on them, as a release's call starts on its admission
 * (app-functions.ts `invocationFor`), and every later gate (each commit,
 * and who calls read after the start) reads its builder again (`read`).
 */
const gateFrom = (
  read: () => Promise<WriterRoles>,
  first: WriterRoles
): (() => Promise<WriterRoles>) => {
  let starting = true;
  return async () => {
    if (starting) {
      starting = false;
      return first;
    }
    return await read();
  };
};

/**
 * The test store each preview call of this isolate ran on, by the App, the
 * seed and the draft's revision it was made for (`AppPreview.testStore`):
 * the most recently used last, at most `maxTestStoreIds`.
 */
const testStoreIds = new Map<string, StoreId>();

/** The most test stores one isolate remembers. */
const maxTestStoreIds = 256;

/** Whether `release`'s App has a store: tables. */
const needsStore = (release: Release): boolean =>
  Object.keys(release.app.schema.tables).length > 0;

/**
 * What names the schema a test store holds: the schema's hash, and its
 * tables' and fields' IDs, which the hash leaves out.
 */
export const testSchemaOf = async (
  release: Release,
  ids: SchemaIds
): Promise<string> =>
  await sha256Hex(
    canonicalJson([release.manifest.schemaHash, canonicalText(ids)])
  );

/**
 * The release `draft`, a draft of `app`, seals to, sealed by `sealer`, and
 * what a build of it runs on (`BuildRun`): what the App's preview keeps
 * with that build (app-gate.ts). Null for a draft that holds nothing;
 * throws as the seal does.
 */
export const draftBuildRun = async (
  env: Env,
  app: AppId,
  draft: DraftState,
  sealer: Sealer
): Promise<{ release: Release; run: BuildRun } | null> => {
  const drafted = await sealedDraft(env, app, draft, { sealer });
  if (drafted === null) {
    return null;
  }
  const { source, release } = drafted;
  const version = (draft.base ?? 0) + 1;
  return {
    release,
    run: {
      seal: await draftSealKey(env, sealOfSource(app, version, source)),
      version,
      ids: schemaIdsOf(source.definition, release.app.schema),
    },
  };
};

/**
 * The preview's test store for a call of `run`, shared by every builder of
 * the App: the App's preview names it, by the seed the call read, and
 * brings it to the call's schema (`AppPreview.testStore`), refusing a call
 * that read a seed since reset or would take it back to an older schema
 * (`app.preview_outdated`). Asked once per isolate for each seed and
 * revision; a call of an older schema than the store holds is refused by
 * the store itself (`migration.not_current`). None for a draft without
 * tables, whose schema the store is brought to all the same.
 */
const draftStore = async (env: Env, run: DraftRun): Promise<OpenStore> => {
  const key = `${run.app}/${run.seed}/${run.revision}`;
  const id =
    testStoreIds.get(key) ??
    storeIdSchema.parse(
      await appPreview(env, run.app).testStore({
        seed: run.seed,
        revision: run.revision,
        schema: await testSchemaOf(run.release, run.ids),
      })
    );
  remember(testStoreIds, maxTestStoreIds, key, id);
  return needsStore(run.release) ? throwawayStore(env, id) : noStore();
};

/**
 * How the test store refuses what the draft moved on from, whose words
 * are a publish's: one of an older schema than it holds now
 * (`migration.not_current`), or a write as it moved to a new one
 * (`migration.busy`). In the preview, it is the draft it no longer shows
 * (`app.preview_outdated`), which a page asks again.
 */
const outdatedCodes: ReadonlySet<string> = new Set([
  "migration.not_current",
  "migration.busy",
]);

/** `result`, but a refusal the store moving on made (`outdatedCodes`) as the preview's. */
const withOutdatedResult = (
  result: FunctionResult,
  requestId: string
): FunctionResult =>
  !result.ok && outdatedCodes.has(result.error.code)
    ? {
        ok: false,
        error: refusalOf(appErrors.create("app.preview_outdated"), requestId),
      }
    : result;

/** What `read` answers, a refusal the store moving on made (`outdatedCodes`) as the preview's. */
const withOutdatedRefusal = async <T>(read: () => Promise<T>): Promise<T> => {
  try {
    return await read();
  } catch (error) {
    if (isExpectedError(error) && outdatedCodes.has(error.code)) {
      throw appErrors.create("app.preview_outdated");
    }
    throw error;
  }
};

/**
 * Whether App `app`'s test data was emptied as its draft's data model
 * changed, and of which tables (`AppPreview.testDataEmptied`), for `by`
 * while they build the App: its test store brought to the draft as it is
 * now first, so the answer is the draft's.
 */
export const draftTestDataEmptied = async (
  env: Env,
  by: Pick<Identity, "userId" | "role" | "teams" | "staff">,
  app: AppId
): Promise<TestDataEmptied | null> => {
  const run = await draftRunOf(env, by, app);
  await builderGate(env, by.userId, app)();
  return await withOutdatedRefusal(async () => {
    await draftStore(env, run);
    return await appPreview(env, app).testDataEmptied();
  });
};

/**
 * `run`'s release as the function host runs it: what each call of the
 * draft's code writes with `console` goes to the App's preview alone, for
 * the next check of this revision (app-preview.ts), as data.
 */
const hosted = (env: Env, run: DraftRun): ReturnType<typeof hostedRelease> =>
  hostedRelease(env, run.release, "preview", async (_path, lines) => {
    await appPreview(env, run.app).logs(run.revision, lines);
  });

/** What an invocation of a preview is made of. */
interface DraftCall {
  readonly requestId: string;
  readonly deadline: number;
  /** Told what the draft's code threw, for the agent's check alone. */
  readonly draftFailure?: (message: string) => void;
  /** Where it comes from: the person's preview page, or the agent's check. */
  readonly origin: RunOrigin;
  /** Its one gate (`gateFrom`), before the call and every commit. */
  readonly authorize: () => Promise<WriterRoles>;
  /** Told once it was answered sample data (sample-resources.ts), for the agent alone. */
  readonly onSample?: () => void;
}

/**
 * The invocation of `run` for `by`: the preview's throwaway store, the
 * builder's gate before the call and every commit, and sample data in place
 * of every connection.
 */
const invocationOf = (
  env: Env,
  by: Pick<Identity, "userId" | "staff">,
  run: DraftRun,
  store: OpenStore,
  { requestId, deadline, draftFailure, origin, authorize, onSample }: DraftCall
): Invocation => ({
  ...(draftFailure === undefined ? {} : { draftFailure }),
  principal: by.userId,
  origin,
  actor: actorOf(by),
  // The throwaway store holds no one's data: nothing to record.
  sensitiveReads: null,
  consumer: {
    resourceId: run.app,
    resourceVersion: run.release.manifest.resourceVersion,
  },
  store,
  requestId,
  deadline,
  runId: null,
  preview: true,
  // Loaded by the first request of a connection, never as core starts.
  resources: async (declaration, byDefault) => {
    const { sampleResources } = await import("./sample-resources.ts");
    return await sampleResources(env, onSample)(declaration, byDefault);
  },
  authorize,
  people: memberPeople(env, {
    app: run.app,
    userId: by.userId,
    roles: authorize,
    declared:
      declaredBinding(run.release.app, "people", "people") !== undefined,
    actor: { type: "app", appId: run.app, part: "server" },
    requestId,
  }),
});

/**
 * Keeps what a call of the draft's own revision failed with for the
 * agent's next check of the draft (preview-reports.ts), and that the
 * preview ran: never for a draft that changes nothing. Behind the answer,
 * never in its way, as the draft's log lines are (release-runner.ts):
 * the agent's check waits for the report (`AppPreview.reports`), and one
 * that can't be kept is no failure of the call.
 */
const reportCall = (
  env: Env,
  run: DraftRun,
  request: unknown,
  result: FunctionResult,
  thrown: string | undefined
): void => {
  if (!run.own) {
    return;
  }
  waitUntil(
    (async () => {
      try {
        await appPreview(env, run.app).called(
          run.revision,
          functionProblem(request, result, thrown) ?? null
        );
      } catch (error) {
        log.warn("preview.report_failed", errorFields(error));
      }
    })()
  );
};

/** How a call of a preview is made, beyond who and what. */
interface DraftCallOptions {
  readonly deadline: number;
  /** Only this kind of function may be called (a live query's). */
  readonly kind?: FunctionRequest["reference"]["kind"];
  /** Told the store a query read and its read set. */
  readonly observeReads?: (
    storeId: OpenStore["id"],
    readSet: Record<string, number>
  ) => void;
  /**
   * The chat's agent's own call (`tools.buildCall`): told what the draft's
   * code threw, as data, and nothing is kept for its next check, since it
   * hears how the call went itself.
   */
  readonly thrown?: (message: string) => void;
  /** Told once the call was answered sample data (sample-resources.ts). */
  readonly onSample?: () => void;
  /** Where the call comes from: the person's preview page, or the agent. */
  readonly origin: "page" | "agent";
  /**
   * The roles a page's call was admitted on, read in its own batch with
   * everything else it was admitted on (call-admission.ts): its first
   * gate. Without them, its first gate reads them.
   */
  readonly admitted?: WriterRoles;
}

/**
 * The answer to `request` once it ran, or why it was refused: a page's
 * mutation's with what its commit moved (`FunctionAnswer.commit`).
 */
const answerOf = (
  result: FunctionResult,
  run?: DraftRun,
  commit?: Commit
): FunctionAnswer => ({
  result,
  provenance: null,
  manifestHash: run?.release.manifestHash ?? null,
  ...(commit === undefined || !result.ok ? {} : { commit }),
});

/**
 * The call `request` asks of a preview, as `options` take it: refused as
 * the preview's side effect when it calls a workflow reference's
 * mutations, and as `contract.invalid_request` when it isn't of the kind
 * asked for.
 */
const draftCallOf = (
  request: unknown,
  { kind }: Pick<DraftCallOptions, "kind">
): FunctionRequest => {
  const call = readFunctionRequest(request);
  if (isWorkflowMutationPath(call.reference.name)) {
    throw appErrors.create("app.preview_side_effect");
  }
  if (kind !== undefined && call.reference.kind !== kind) {
    throw functionErrors.create("contract.invalid_request");
  }
  return call;
};

/**
 * What a preview answers `call` of a workflow reference's query, which
 * reads runs through the App's binding of the workflow, a preview has
 * none of: no run (`run` answers `null`), none it may start (`canStart`
 * answers `false`), so a page built on `useWorkflow` shows as it does
 * before its first start; any other query is refused as having no sample
 * data (`app.preview_no_sample`). The draft must declare the workflow,
 * and the arguments be the query's.
 */
const draftWorkflowQuery = (
  release: Release,
  call: FunctionRequest
): FunctionResult => {
  const query = workflowQueryOf(release, call.reference);
  if (query.name !== "run" && query.name !== "canStart") {
    throw appErrors.create("app.preview_no_sample");
  }
  checkedValue(query.args, call.args, "contract.invalid_args");
  return { ok: true, value: query.name === "run" ? null : false };
};

/** `call` of one of the draft's own functions, on `store`. */
const draftFunctionCall = async (
  env: Env,
  by: Pick<Identity, "userId" | "staff">,
  run: DraftRun,
  store: OpenStore,
  call: FunctionRequest,
  {
    observeReads,
    observeCommit,
    ...made
  }: DraftCall &
    Pick<DraftCallOptions, "observeReads"> & {
      readonly observeCommit: (generations: Record<string, number>) => void;
    }
): Promise<FunctionResult> => {
  const path = publicFunctionOf(run.release, call.reference);
  const invocation = {
    ...invocationOf(env, by, run, store, made),
    observeCommit,
  };
  const observe =
    observeReads === undefined
      ? undefined
      : (readSet: Record<string, number>) => {
          observeReads(store.id, readSet);
        };
  const reference = { path, kind: call.reference.kind };
  return await hostFunctionCall(
    hosted(env, run),
    observe === undefined
      ? invocation
      : { ...invocation, observeReads: observe },
    reference,
    call.args,
    call.idempotencyKey === undefined
      ? {}
      : { idempotencyKey: call.idempotencyKey }
  );
};

/**
 * `request`, a page's call as its text, run on `run` for `by` (see the
 * header): a public query, mutation or action of the draft, or who
 * calls; a window of a query when it may read one.
 * Answers as a page's call is answered, a refusal included; never throws.
 */
export const callDraft = async (
  env: Env,
  by: Pick<Identity, "userId" | "staff">,
  run: DraftRun,
  request: unknown,
  options: DraftCallOptions
): Promise<FunctionAnswer> => {
  const { deadline, thrown: onThrown } = options;
  const requestId = crypto.randomUUID();
  let thrown: string | undefined;
  let commit: Commit | undefined;
  let result: FunctionResult;
  try {
    const call = draftCallOf(request, options);
    const read = builderGate(env, by.userId, run.app);
    // Before anything is read, the store made or opened: the builder as
    // the call was admitted, or read now, and its deadline.
    const first = options.admitted ?? (await read());
    if (Date.now() >= deadline) {
      throw functionErrors.create("function.deadline_exceeded");
    }
    const authorize = gateFrom(read, first);
    if (isWorkflowQueryPath(call.reference.name)) {
      return answerOf(draftWorkflowQuery(run.release, call), run);
    }
    if (isPeoplePath(call.reference.name)) {
      const value = await answerPeople(
        memberPeople(env, {
          app: run.app,
          userId: by.userId,
          roles: authorize,
          declared:
            declaredBinding(run.release.app, "people", "people") !== undefined,
          actor: { type: "app", appId: run.app, part: "page" },
          requestId,
        }),
        peopleReadOf(call.reference),
        call.args
      );
      return answerOf({ ok: true, value }, run);
    }
    const store = await draftStore(env, run);
    result = withOutdatedResult(
      await draftFunctionCall(env, by, run, store, call, {
        ...options,
        authorize,
        requestId,
        draftFailure: (message) => {
          thrown = message;
        },
        // Only a page's answer waits for its commit to be read, never
        // the agent's.
        observeCommit: (moved) => {
          if (options.origin === "page") {
            commit = { storeId: store.id, generations: moved };
          }
        },
      }),
      requestId
    );
  } catch (error) {
    result = { ok: false, error: refusalOf(error, requestId) };
  }
  if (onThrown === undefined) {
    reportCall(env, run, request, result, thrown);
  } else if (thrown !== undefined) {
    onThrown(thrown);
  }
  return answerOf(result, run, commit);
};

/**
 * `request`, a page's call as its text, run on what App `app`'s preview
 * shows, for `by` (`draftRunOf`, `callDraft`): with no build kept yet,
 * answered as still being prepared (`page.build_slow`), a refusal worth
 * sending again, so a page reads again by itself and a live query is let
 * go of to be followed again, never ended.
 */
export const callDraftOn = async (
  env: Env,
  by: Pick<Identity, "userId" | "role" | "teams" | "staff">,
  app: AppId,
  request: unknown,
  options: DraftCallOptions
): Promise<FunctionAnswer> => {
  let run: DraftRun;
  try {
    run = await draftRunOf(env, by, app, {
      admitted: options.admitted,
      origin: options.origin,
    });
  } catch (error) {
    if (!(isExpectedError(error) && error.code === "page.build_slow")) {
      throw error;
    }
    return answerOf({
      ok: false,
      error: refusalOf(error, crypto.randomUUID()),
    });
  }
  return await callDraft(env, by, run, request, options);
};

/**
 * Runs the public action `call` of `run` once for `by`, for the invocation
 * object that holds it (action-invocation.ts), as a version's runs
 * (`invokeAppAction`): what it returned, whether App code may have run,
 * and how many effects it made. Never throws.
 */
export const invokeDraftAction = async (
  env: Env,
  by: Pick<Identity, "userId" | "staff">,
  run: DraftRun,
  call: FunctionRequest,
  {
    progress,
    cancelled,
    deadline,
  }: {
    readonly progress?: ProgressSink;
    readonly cancelled: AbortSignal;
    readonly deadline: number;
  }
): Promise<{ result: FunctionResult; reached: boolean; effects: number }> => {
  const requestId = crypto.randomUUID();
  let reached = false;
  let effects = 0;
  let thrown: string | undefined;
  let result: FunctionResult;
  try {
    const path = publicFunctionOf(run.release, call.reference);
    const read = builderGate(env, by.userId, run.app);
    const authorize = gateFrom(read, await read());
    const store = await draftStore(env, run);
    // Only a person's page invokes an action (action-invocation.ts).
    const invocation = invocationOf(env, by, run, store, {
      requestId,
      deadline,
      authorize,
      origin: "page",
      draftFailure: (message) => {
        thrown = message;
      },
    });
    reached = true;
    result = await hostFunctionCall(
      hosted(env, run),
      invocation,
      { path, kind: call.reference.kind },
      call.args,
      {
        ...(call.idempotencyKey === undefined
          ? {}
          : { idempotencyKey: call.idempotencyKey }),
        ...(progress === undefined ? {} : { progress }),
        cancelled,
        onEffect: () => {
          effects += 1;
        },
      }
    );
    result = withOutdatedResult(result, requestId);
  } catch (error) {
    result = { ok: false, error: refusalOf(error, requestId) };
  }
  reportCall(env, run, JSON.stringify(call), result, thrown);
  return { result, reached, effects };
};

/**
 * The preview's test data, as `by` reads it (app-data.ts, `testDataOf`):
 * its tables, on the data model of what the preview shows, or (`read`) a
 * page of one's records, newest first, their roles and the tables' access
 * and row rules applied as on the App's own data. Only while they build
 * the App (`builderGate`).
 */
export const draftTestData = async (
  env: Env,
  by: Pick<Identity, "userId" | "role" | "teams" | "staff">,
  app: AppId,
  read?: { table: string; cursor: string | null }
): Promise<AppDataTable[] | AppDataPage> => {
  const run = await draftRunOf(env, by, app);
  const roles = await builderGate(env, by.userId, app)();
  return await withOutdatedRefusal(
    async () =>
      await testDataOf(
        await draftStore(env, run),
        {
          schemaHash: run.release.manifest.schemaHash,
          principal: by.userId,
          appMember: roles.appMember,
          appBuilder: roles.appBuilder,
          teams: roles.teams,
          consumer: {
            resourceId: run.app,
            resourceVersion: run.release.manifest.resourceVersion,
          },
        },
        run.release.app.schema.tables,
        read
      )
  );
};
