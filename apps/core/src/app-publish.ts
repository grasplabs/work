import type { AppDefinition } from "@grasp-os/runtime/definition";
import { versionErrors } from "@grasp-os/shared/app-releases";
import { appErrors } from "@grasp-os/shared/apps";
import type { App } from "@grasp-os/shared/apps";
import { dependencyErrors } from "@grasp-os/shared/dependencies";
import { draftCheckMaxProblems } from "@grasp-os/shared/drafts";
import type { DraftProblem } from "@grasp-os/shared/drafts";
import { isExpectedError } from "@grasp-os/shared/errors";
import { appIdSchema } from "@grasp-os/shared/ids";
import type { AppId } from "@grasp-os/shared/ids";
import { errorFields, log } from "@grasp-os/shared/log";
import type { Identity } from "@grasp-os/shared/rpc";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import { checkedDraft, planBasisOf } from "./agent-builds.ts";
import type { DraftCheck } from "./agent-builds.ts";
import {
  definitionPlan,
  functionIdsOf,
  refusalMessage,
} from "./app-definition.ts";
import { requireBoundFunctionsServed } from "./app-function-bindings.ts";
import { sealedEvidence, sealedPages, sealRelease } from "./app-releases.ts";
import { requireAppTestsPass } from "./app-tests.ts";
import { versionBindingChanges } from "./app-workflow-bindings.ts";
import {
  activateVersion,
  changeEntry,
  commitDraft,
  draftDefinition,
  draftOwnDefinition,
  draftVersion,
  findApp,
  isPublished,
  nextVersion,
  publishedSql,
  requireContentUnrevoked,
  requireUnrevokedContent,
  versionFiles,
} from "./apps.ts";
import { auditedBatch, outboxedIfChanged } from "./audit-outbox.ts";
import { appVersions } from "./db/core/schema.ts";
import { draftRelease } from "./draft-runs.ts";
import type { DraftState } from "./draft-store.ts";
import { requireMigrationEvidence } from "./migration-run.ts";
import type { PublishSteps } from "./publish.ts";
import { findVersion, isOutdated, readAppVersion } from "./versions.ts";

// Publishing an App (spec 8, 16, 22, GRA-1665): its steps of publish.ts's
// publish (`appSteps`). Building a version seals its
// release, bound to the App's store (app-releases.ts), checks its
// migrations passed on their fixtures, runs its App tests on fixture
// stores (app-tests.ts), and marks it published (`buildRelease`);
// activating it makes it current (apps.ts, `activateVersion`), which
// applies its schema to the store, its migrations with it, in one
// transaction (app-schema.ts), each step audited. Every publish builds a
// new version, an older one restored from History included: its tests run
// again, and its schema is applied as any other.
//
// Threat model: no path makes code current that didn't pass. How each way
// it could fail is closed:
//
// - The base changed: `activateVersion` makes a version current only over
//   the version current when the publish began, compared and set in the
//   statement that does it (`draft.conflict` otherwise).
// - The build or a test fails: sealing refuses code that doesn't build,
//   type-check or inspect, and a failing test or migration fixture
//   refuses the version, before it is marked and before its store
//   changes. Making a version current requires it `published`, in the
//   statement that does it.
// - Two publishes at once: sealing a version twice finds one release
//   (a second manifest is refused, `version.seal_conflict`); marking it
//   twice is the same mark; of two versions made current over one base,
//   the compare and set keeps one, and the other is `draft.conflict`.
// - A crash midway: a version is marked only after every check passed,
//   and made current only after it is marked, so a crash leaves it
//   unmarked, or marked and not current; publishing again seals nothing
//   new (the release stored is found) and goes on from there.
// - A release deleted or changed under a published version: the mark
//   names the manifest it tested (`published_manifest_hash`), and a
//   version counts as published only while a release with that hash is
//   stored (apps.ts, `publishedSql`), whoever deleted it; making a version
//   current reads its release back from storage, every byte checked.
// - A failure misread as a pass: anything thrown leaves the version
//   unmarked, its mark cleared, which nothing makes current, and is
//   thrown as it came. A refused publish is not audited, as a workflow's
//   isn't: nothing live changed, and the version it committed is.
// - Someone without the right: only the App's builders publish
//   (`editableApp`, and again in `activateVersion` and `sealRelease`).
//   One whose role, team or share is taken away while it builds and is
//   tested is refused before the store changes, their rights read again
//   (`actingNow`), and by the statement that makes the version live, which
//   holds only while they build the App (`stillEditableSql`).
//   What an admin granted the App stays granted, whichever version runs;
//   new access a version declares waits for an admin (permissions.ts).
// - A store another App's data is in, or a second store of its own: no
//   request names a store. Sealing binds the App's one store, keyed by the
//   App (data-stores.ts, `appStoreFor`); a version whose release went is
//   sealed again on that same store, or on its replacement once an admin
//   deleted it.

/**
 * Clears the mark of `version` of `app`, unless a publish passed
 * meanwhile: nothing makes it current until one does. Not audited: a
 * refused publish changes nothing live, and the version it committed is
 * (`app.committed`). Logged rather than thrown should that write fail,
 * so the caller throws the error that failed the publish.
 */
const recordFailure = async (
  env: Env,
  app: AppId,
  version: number
): Promise<void> => {
  try {
    await drizzle(env.DB)
      .update(appVersions)
      .set({ publishedManifestHash: null })
      .where(
        and(
          eq(appVersions.appId, app),
          eq(appVersions.version, version),
          sql`NOT ${publishedSql(app, version)}`
        )
      );
  } catch (recordError) {
    log.error("app.publish_failure_unrecorded", {
      app,
      version,
      ...errorFields(recordError),
    });
  }
};

/**
 * Builds, seals and tests `version` of `app` for `by`, then marks it
 * published with the hash of the manifest it tested, while that release
 * is stored, audited with it. A failure clears the mark
 * (`recordFailure`), and is thrown.
 */
const buildRelease = async (
  env: Env,
  by: Identity,
  app: AppId,
  version: number
): Promise<void> => {
  const db = drizzle(env.DB);
  try {
    // The exact code of a revoked version isn't published again.
    await requireContentUnrevoked(env, app, version);
    const files = await versionFiles(env, app, version);
    // Sealed on the App's one store (data-stores.ts `appStoreFor`, created
    // the first time a version needs it).
    const { manifestHash } = await sealRelease(env, { app, version, by });
    requireMigrationEvidence((await sealedEvidence(env, app, version)) ?? []);
    await requireAppTestsPass(env, app, version, files);
    const [marked] = await auditedBatch(env, db, [
      db
        .update(appVersions)
        .set({ publishedManifestHash: manifestHash })
        .where(
          and(
            eq(appVersions.appId, app),
            eq(appVersions.version, version),
            // Only while the release it tested is stored: one deleted
            // since leaves it unmarked.
            sql`EXISTS (SELECT 1 FROM sdk_release_manifests
              WHERE app_id = ${app} AND version = ${version}
                AND manifest_hash = ${manifestHash})`
          )
        )
        .returning({ version: appVersions.version }),
      outboxedIfChanged(
        db,
        changeEntry(by, "app.version.built", app, {
          version,
          manifestHash,
        })
      ),
    ]);
    if (marked.length === 0) {
      throw versionErrors.create("version.unpublished");
    }
  } catch (error) {
    await recordFailure(env, app, version);
    throw error;
  }
};

/** Whether `check` ran without the App's package types, which couldn't be had then. */
const missedPackageTypes = (check: DraftCheck): boolean =>
  check.pages.typesLater === true || check.server.typesLater === true;

/**
 * The errors `check` found, as a builder reads them before publishing:
 * its builds' errors by file, then what its preview ran into. Warnings
 * never fail a check, so they aren't listed.
 */
const problemsOf = (check: DraftCheck): DraftProblem[] => [
  ...[check.pages, check.server, check.lint].flatMap((build) =>
    build.diagnostics
      .filter(({ severity }) => severity === "error")
      .map(({ file, line, message }) => ({ at: file, line, message }))
  ),
  ...check.preview.problems
    .filter(({ kind }) => kind !== "warning")
    .map(({ at, message }) => ({ at, line: null, message })),
];

/** The definition a publish of `draft` commits (`commitDraft`), null for none. */
const committedDefinition = async (
  env: Env,
  app: AppId,
  draft: DraftState
): Promise<AppDefinition | null> => {
  const defined = await draftDefinition(env, app, draft);
  return defined === null
    ? null
    : draftOwnDefinition(draft, defined.definition);
};

/**
 * Refuses making `draft` of App `app` live as `activateVersion` would,
 * before a version of it is committed: its exact content an admin
 * revoked (`version.content_revoked`), a workflow bound to a function it
 * drops or changes so its calls no longer fit
 * (`version.functions_in_use`), a binding of a workflow `by` may not
 * bind. Each from what its commit would store (`draftVersion`: its tree,
 * its definition and the function IDs it carries) and the release it
 * seals to; activation holds each again, for what changes meanwhile.
 */
const requireActivatable = async (
  env: Env,
  by: Identity,
  app: App,
  {
    draft,
    files,
    definition,
  }: {
    draft: DraftState;
    files: Map<string, string>;
    definition: AppDefinition | null;
  }
): Promise<void> => {
  const stored = await draftVersion(env, app, {
    parent: draft.base,
    files,
    definition,
  });
  await requireUnrevokedContent(env, app.id, {
    tree: stored.tree,
    definitionHash: stored.definition.hash,
  });
  const release = await draftRelease(env, app.id, draft);
  if (release === null) {
    return;
  }
  await requireBoundFunctionsServed(
    env,
    app.id,
    app.currentVersion,
    release,
    functionIdsOf(stored.definition.definition, release.app)
  );
  await versionBindingChanges(env, by, app, release);
};

/** The issues `error` names (`details.issues`), as text. */
const issuesSchema = z.object({ issues: z.array(z.string()) });

/**
 * `error`, a refusal, as a check's problems: one for each issue it names,
 * after its message, or its message alone.
 */
const refusalProblems = (
  error: Error & { details?: unknown }
): DraftProblem[] => {
  const named = issuesSchema.safeParse(error.details);
  const messages =
    named.success && named.data.issues.length > 0
      ? named.data.issues.map((issue) => `${error.message} ${issue}`)
      : [error.message];
  return messages.map((message) => ({ at: null, line: null, message }));
};

/**
 * What publishing App `app`'s `draft`, which passed its checks, would
 * refuse: each change its store would refuse, planned from what the
 * store holds and what the draft migrates (`planBasisOf`), and what
 * making it live would refuse (`requireActivatable`). None when it would
 * go live.
 */
const publishRefusals = async (
  env: Env,
  by: Identity,
  app: AppId,
  { draft, files }: { draft: DraftState; files: Map<string, string> }
): Promise<DraftProblem[]> => {
  const found = await findApp(env, app);
  const definition = await committedDefinition(env, app, draft);
  const refused =
    definition === null
      ? []
      : definitionPlan(
          await planBasisOf(env, app, draft),
          definition
        ).refused.map((refusal): DraftProblem => ({
          at: null,
          line: null,
          message: refusalMessage(refusal),
        }));
  try {
    await requireActivatable(env, by, found, { draft, files, definition });
  } catch (error) {
    if (!isExpectedError(error)) {
      throw error;
    }
    return [...refused, ...refusalProblems(error)];
  }
  return refused;
};

/**
 * How an App's draft is published (publish.ts): checked as
 * a chat's agent's turn checks it (`checkedDraft`: its gate's verdict of
 * the exact revision published, looked up, with what the App's preview of
 * it ran into) and for what making it live would refuse
 * (`requireActivatable`), committed as it was checked as the App's next version
 * (`commitDraft`), built whole, sealed (its one full type check) and
 * tested (`buildRelease`), and made live (`activateVersion`). A version committed whose build fails is
 * left unmarked and never live, with no label; the draft keeps its
 * changes over its base.
 */
export const appSteps: PublishSteps = {
  check: async (env, by, id, { draft, files }) => {
    const app = appIdSchema.parse(id);
    // Publishing asks explicitly (`AppPreview.checked`).
    const checked = await checkedDraft(env, app, draft.revision, true);
    // Checked without the App's package types, which couldn't be had now:
    // not passed, as publishing it would be refused (`build`), in the same
    // plain words.
    if (checked.passed && missedPackageTypes(checked)) {
      return {
        passed: false,
        problems: [
          {
            at: null,
            line: null,
            message: dependencyErrors.create("dependency.unchecked").message,
          },
        ],
      };
    }
    if (!checked.passed) {
      return { passed: false, problems: problemsOf(checked) };
    }
    // Passed: what its publish would still refuse, said now rather than
    // once a version of it was committed, sealed and tested.
    const refused = await publishRefusals(env, by, app, { draft, files });
    return {
      passed: refused.length === 0,
      problems: [...problemsOf(checked), ...refused],
    };
  },
  // Checked as it is built, once the number its version takes is read:
  // of two publishes of one draft at once, the second finds it taken as
  // it commits (`draft.conflict`), never committing a version that
  // can't go live.
  build: async (env, by, id, { draft, files, outdated }) => {
    const app = appIdSchema.parse(id);
    const version = await nextVersion(env, app);
    const check = await checkedDraft(env, app, draft.revision, true);
    if (!check.passed) {
      // What its check lists, as a workflow's refusal lists its problems.
      throw appErrors.create("app.draft_failed", {
        problems: problemsOf(check)
          .slice(0, draftCheckMaxProblems)
          .map((problem) => ({ ...problem })),
      });
    }
    // Checked without the App's package types, which couldn't be had now:
    // never sealed so, and refused for now before its version is taken.
    if (missedPackageTypes(check)) {
      throw dependencyErrors.create("dependency.unchecked");
    }
    const definition = await committedDefinition(env, app, draft);
    // Refused before a version is committed, never after it was sealed
    // and tested: activation holds each again.
    await requireActivatable(env, by, await findApp(env, app), {
      draft,
      files,
      definition,
    });
    await commitDraft(env, by, app, {
      parent: draft.base,
      version,
      files,
      definition,
      again: outdated,
    });
    await buildRelease(env, by, app, version);
    return version;
  },
  activate: async (env, by, id, { version, basedOn, made }) => {
    const app = appIdSchema.parse(id);
    if (!(await isPublished(env, app, version))) {
      await findVersion(env, app, version);
      await buildRelease(env, by, app, version);
    }
    const live = await activateVersion(env, by, app, version, basedOn, made);
    if (live.liveLabel === null) {
      throw new Error("A live App version has no label.");
    }
    return live.liveLabel;
  },
  // Its definition (versions.ts) or its release (app-releases.ts) stored
  // in a format this release doesn't read: `version.outdated`. It no longer opens, and nothing but
  // a new version of the same source makes it open again.
  outdated: async (env, id, version) => {
    const app = appIdSchema.parse(id);
    try {
      await readAppVersion(env, app, version);
      await sealedPages(env, app, version);
      return false;
    } catch (error) {
      if (isOutdated(error)) {
        return true;
      }
      // Other expected refusals (`version.revoked`, `version.not_sealed`, …)
      // aren't an older format: a republish of the same source wouldn't fix
      // them, and `drafts.get` / `drafts.publish` shouldn't treat them as
      // unreadable. Unexpected errors (corrupt hashes, outages) still surface.
      if (isExpectedError(error)) {
        return false;
      }
      throw error;
    }
  },
};
