import { draftCheckMaxProblems, draftErrors } from "@grasp-os/shared/drafts";
import type {
  DraftCheck,
  DraftCheckpoint,
  DraftProblem,
  LiveVersion,
} from "@grasp-os/shared/drafts";
import { appIdSchema } from "@grasp-os/shared/ids";
import { errorFields, log } from "@grasp-os/shared/log";
import type { Identity } from "@grasp-os/shared/rpc";
import { subjectSchema } from "@grasp-os/shared/subject";
import type { Subject, SubjectKind } from "@grasp-os/shared/subject";
import { z } from "zod";

import {
  appKind,
  requireVersionContentUnrevoked,
  requireReleaseInForce,
} from "../apps/apps.ts";
import { appDrafted } from "../apps/drafts/drafted.ts";
import { changesAnything } from "../apps/drafts/drafts.ts";
import type { DraftKind } from "../apps/drafts/drafts.ts";
import {
  filesOfObject,
  restoreInObject,
  whoOf,
} from "../apps/drafts/object-drafts.ts";
import type { Drafted, MadeLive } from "../apps/drafts/object-drafts.ts";
import type { DraftFiles, DraftState } from "../apps/drafts/store.ts";
import { appSteps } from "../apps/versions/publish.ts";
import type { Acting } from "../auth/identity.ts";
import {
  checkConnectorDraft,
  connectorDrafted,
  connectorKind,
} from "../connections/client-connectors.ts";
import { callObject } from "../platform/durable-objects.ts";
import { workflowDrafted } from "../workflows/editor.ts";
import { workflowSteps } from "../workflows/publish.ts";
import { workflowKind } from "../workflows/versions.ts";

// Publishing an App's or a workflow's draft, and restoring one of its
// versions as the draft to publish again (GRA-1665), run by one of its
// builders as themselves, never by a chat's agent: nothing but a publish
// changes what is live. The steps every kind shares are
// here: the draft is published only at the revision the builder read,
// only when it changes something, checked and built as the next version,
// and made live over the version live when the publish began. The draft
// is its subject's own object's (apps/drafts/store.ts), which follows what was
// made live itself (its generation fence). Each kind is defined
// the same way: what drafts and versions read of it (its `DraftKind`, in
// apps/apps.ts and workflows/versions.ts) and how a draft of it is built and
// made live (its `PublishSteps`, in apps/versions/publish.ts and
// workflows/publish.ts), both registered here (`kinds`). A version takes its
// label (`YY.MM.N`) only in the batch that first makes it live, so a publish
// that fails takes none.
//
// Threat model: what goes live is exactly what the builder saw, and
// nothing they didn't see is lost. How each way it could fail is closed:
//
// - A publish over a draft the builder never saw: refused once the draft
//   moved past the revision they read (`draft.conflict`). The batch that
//   makes the version live records the revision it published
//   (`draft_from_revision`), and the draft's object follows: it empties
//   the draft over the new version when it is still at that revision,
//   and carries a write that landed meanwhile onto it otherwise, so that
//   write is neither lost nor a dead end.
// - Two publishes at once: each makes its version live only over the
//   version live when it began (its kind's `activate`, compared and set
//   in the statement that does it); the other is `draft.conflict`. Two
//   publishes of a draft that changes nothing while nothing is live
//   (`publishedAsIs`) are claimed in the draft's object first, so only
//   one builds.
// - A batch whose answer was lost, tried again (`retriedBatch`): the
//   statement that records who published holds only while the version is
//   the one live, so the retry writes nothing twice. One whose answer is
//   lost for good is answered as live when its event is still in the
//   outbox, or the version is live with the revision it recorded
//   (apps/drafts/object-drafts.ts, `landedLive`), for both kinds.

/** How a kind publishes a draft (`steps`). */
export interface PublishSteps {
  /**
   * Checks `draft` of subject `id`, its files `files`, for `by`, as
   * building it checks it, building nothing: whether it passes, and the
   * errors it found.
   */
  check: (
    env: Env,
    by: Identity,
    id: string,
    checked: { draft: DraftState; files: Map<string, string> }
  ) => Promise<{ passed: boolean; problems: DraftProblem[] }>;
  /**
   * Makes `draft` the subject's next version, its files `files`, checked
   * and built as its kind builds one: its number. A version whose check
   * or build fails is never made live, and the failure is thrown. When
   * the version live is `outdated`, the draft holds the same files as it,
   * committed again as a version of their own.
   */
  build: (
    env: Env,
    by: Identity,
    id: string,
    built: { draft: DraftState; files: Map<string, string>; outdated: boolean }
  ) => Promise<number>;
  /**
   * Makes `version` live over `basedOn` (null for none), audited as
   * `version.published`, recording `made` (none for a version no draft
   * was published to: a blueprint's) in the batch that does and only if
   * it does (apps/drafts/object-drafts.ts, `madeLiveStatement`), building it
   * first if it never was: its label. A version live already is answered as it
   * is, and so is one whose batch landed though its answer was lost
   * (`landedLive`). `draft.conflict` once another version went live since
   * `basedOn`.
   */
  activate: (
    env: Env,
    by: Identity,
    id: string,
    activated: {
      version: number;
      basedOn: number | null;
      made: MadeLive | null;
    }
  ) => Promise<string>;
  /**
   * Whether `version` of subject `id`, live, was sealed in a format this
   * release doesn't read: its draft is then published unchanged, the same
   * source sealed as a new version on this release.
   */
  outdated: (env: Env, id: string, version: number) => Promise<boolean>;
}

/** What drafts and versions read of each kind of subject. */
export const draftKinds: Readonly<Record<SubjectKind, DraftKind>> = {
  app: appKind,
  workflow: workflowKind,
  connector: connectorKind,
};

/**
 * The kinds whose drafts are published: a client connector's is not yet,
 * until its check and sealing come.
 */
type PublishedKind = Exclude<SubjectKind, "connector">;

/**
 * Each kind of subject that publishes: what drafts and versions read of
 * it, and how a draft of it is published and a version made live.
 */
export const kinds: Readonly<Record<PublishedKind, DraftKind & PublishSteps>> =
  {
    app: { ...appKind, ...appSteps },
    workflow: { ...workflowKind, ...workflowSteps },
  };

/**
 * `kind`, one that publishes (`kinds`): the one place a kind that doesn't
 * is refused, with `draft.invalid`.
 */
const published = (kind: SubjectKind): PublishedKind => {
  if (kind === "connector") {
    throw draftErrors.create("draft.invalid");
  }
  return kind;
};

/** How a kind lets a caller in to its draft, kept in its own object. */
type LetIn<D extends Drafted> = (
  env: Env,
  by: Acting,
  input: unknown,
  access: { writes: boolean }
) => Promise<D>;

/**
 * How each kind that publishes lets a caller in to its draft: an App's
 * (apps/drafts/drafted.ts), a workflow's (workflows/editor.ts). To change it
 * (`writes`), an App must not be archived.
 */
const publishable: Readonly<Record<PublishedKind, LetIn<Drafted>>> = {
  app: appDrafted,
  workflow: async (env, by, input) => await workflowDrafted(env, by, input),
};

/**
 * How each kind lets a caller in to its draft: a connector's
 * (connections/client-connectors.ts).
 */
const inObject: Readonly<Record<SubjectKind, LetIn<Drafted>>> = {
  ...publishable,
  connector: async (env, by, input) => await connectorDrafted(env, by, input),
};

/**
 * The subject `input` names, of kind `kind`, let in for `by` (who builds
 * it) to read its draft, or to change it (`writes`), checked last before
 * its draft's object is called.
 */
export const objectDrafted = async (
  env: Env,
  by: Acting,
  kind: SubjectKind,
  input: unknown,
  access?: { writes: boolean }
): Promise<Drafted> =>
  await inObject[kind](env, by, input, access ?? { writes: false });

/** `objectDrafted` for a kind that publishes: `draft.invalid` for another. */
const publishableDrafted = async (
  env: Env,
  by: Acting,
  kind: SubjectKind,
  input: unknown,
  access: { writes: boolean }
): Promise<Drafted> =>
  await publishable[published(kind)](env, by, input, access);

/** A draft read whole from its object, as publishing takes it. */
const stateOf = (read: DraftFiles): DraftState => ({
  base: read.base,
  revision: read.revision,
  definition: read.definition,
  changes: Object.fromEntries(
    read.changed.map((path) => [path, read.files[path] ?? null])
  ),
});

/**
 * Has `drafted`'s object follow what a publish just made live
 * (apps/drafts/store.ts, the fence), now rather than at its next call.
 * Never thrown: the publish landed, and the next call follows it all the
 * same.
 */
const followLive = async (
  env: Env,
  by: Acting,
  { subject }: Drafted
): Promise<void> => {
  try {
    const now = await objectDrafted(env, by, subject.kind, subject.id);
    await now.object().activated(now.live);
  } catch (error) {
    log.warn("draft.unfollowed", { ...subject, ...errorFields(error) });
  }
};

/** The subject a caller names, as they sent it. */
export const subjectOf = (subject: unknown): Subject =>
  draftErrors.parse("draft.invalid", subjectSchema, subject);

/** A version number as a caller sends it. */
const versionSchema = z.int().min(1);

/**
 * The draft of the subject `input` names, checked for `by`, who builds it,
 * as publishing checks it (its kind's `check`), at the revision read; a
 * client connector's as its code is checked (`checkConnectorDraft`).
 */
export const check = async (
  env: Env,
  kind: DraftKind,
  by: Identity,
  input: unknown
): Promise<DraftCheck> => {
  if (kind.kind === "connector") {
    return await checkConnectorDraft(env, by, input);
  }
  const steps = kinds[published(kind.kind)];
  const drafted = await objectDrafted(env, by, kind.kind, input);
  const read = await filesOfObject(drafted);
  const checked = await steps.check(env, by, drafted.subject.id, {
    draft: stateOf(read),
    files: new Map(Object.entries(read.files)),
  });
  return {
    revision: read.revision,
    passed: checked.passed,
    problems: checked.problems.slice(0, draftCheckMaxProblems),
  };
};

/**
 * Whether `live`, the version live of subject `id` (null for none), is
 * outdated (`PublishSteps.outdated`): its draft is then published
 * unchanged, the same source sealed again as a new version.
 */
export const outdatedLive = async (
  env: Env,
  kind: SubjectKind,
  id: string,
  live: number | null
): Promise<boolean> =>
  live !== null && (await kinds[published(kind)].outdated(env, id, live));

/**
 * Publishes `drafted`'s draft at `revision`, which changes nothing over
 * `version`, its base while nothing is live (an App made from a
 * blueprint, over the first version it was made with), for `by`: claimed
 * first in its object, only while still at `revision`, so of two
 * publishes of it at once one alone builds `version` (`activate`, which
 * builds a version never built) and makes it live. The other is answered
 * as made once `version` is live, else `draft.conflict`. A build that
 * fails leaves the draft over `version`, as it was.
 */
const publishedAsIs = async (
  env: Env,
  by: Identity,
  drafted: Drafted,
  revision: number,
  version: number
): Promise<LiveVersion> => {
  const { subject, live, object } = drafted;
  // One key for every try: a try whose answer was lost is answered as the
  // claim it made, never a second one.
  const key = crypto.randomUUID();
  const claimed = await callObject(
    async () => await object().claim(live, whoOf(by), { over: revision, key })
  );
  const steps = kinds[published(subject.kind)];
  if (!claimed && (await steps.currentVersion(env, subject.id)) !== version) {
    throw draftErrors.create("draft.conflict");
  }
  const label = await steps.activate(env, by, subject.id, {
    version,
    basedOn: claimed ? null : version,
    made: { revision: revision + 1, by: whoOf(by) },
  });
  await followLive(env, by, drafted);
  return { subject, version, label };
};

/**
 * Publishes the draft of the subject `input` names, at `revision`, the
 * one `by` read, for `by`, who may write it: checked, built as its next
 * version and made live over the version live as they were let in. Its
 * object follows the version made live itself (the fence), from the
 * revision the batch that makes it live records (`draft_from_revision`),
 * so a write that landed meanwhile is carried onto the version live
 * there, never lost. Refused with `draft.conflict` once the draft moved
 * past `revision` or another version went live, `draft.empty` when it
 * changes nothing (unless the version live is outdated,
 * `PublishSteps.outdated`, or nothing is live and the draft is over a
 * version, which it makes live as it is: `publishedAsIs`), and as its
 * kind's build refuses it, with nothing made live.
 */
export const publish = async (
  env: Env,
  kind: DraftKind,
  by: Identity,
  input: unknown,
  revision: number
): Promise<LiveVersion> => {
  const drafted = await publishableDrafted(env, by, kind.kind, input, {
    writes: true,
  });
  const { subject } = drafted;
  const { id } = subject;
  const read = await filesOfObject(drafted);
  if (read.revision !== revision) {
    throw draftErrors.create("draft.conflict");
  }
  const draft = stateOf(read);
  // What was live as the caller was let in, the draft read over it: a
  // version made live since is refused by `activate`'s compare and set.
  const basedOn = drafted.live.version;
  const outdated =
    !changesAnything(draft) &&
    (await outdatedLive(env, kind.kind, id, basedOn));
  if (!changesAnything(draft) && !outdated) {
    if (basedOn !== null || read.base === null) {
      throw draftErrors.create("draft.empty");
    }
    return await publishedAsIs(env, by, drafted, revision, read.base);
  }
  const steps = kinds[published(kind.kind)];
  const version = await steps.build(env, by, id, {
    draft,
    files: new Map(Object.entries(read.files)),
    outdated,
  });
  const label = await steps.activate(env, by, id, {
    version,
    basedOn,
    made: { revision, by: whoOf(by) },
  });
  await followLive(env, by, drafted);
  return { subject, version, label };
};

/**
 * Makes version `versionInput` of the subject `input` names the draft of
 * it again, over `revision`, the draft's revision `by` read, as its next
 * checkpoint: a forward restore, which changes nothing live; publishing
 * the draft makes that content live as a new version. `draft.conflict`
 * once the draft moved since. An App's version whose release an admin
 * revoked is never restored (`version.revoked`), nor one holding exactly
 * what such a version holds (`version.content_revoked`).
 */
export const restoreVersion = async (
  env: Env,
  kind: DraftKind,
  by: Identity,
  input: unknown,
  versionInput: unknown,
  revision: number
): Promise<DraftCheckpoint> => {
  const version = draftErrors.parse(
    "draft.invalid",
    versionSchema,
    versionInput
  );
  const { subject } = await objectDrafted(env, by, kind.kind, input, {
    writes: true,
  });
  // A version this subject has, or its kind's `version_not_found`.
  await kind.versionFiles(env, subject.id, version);
  // A workflow's versions have no release to revoke; an App's may: its
  // own, or another's holding exactly what it holds, which publishing it
  // would refuse.
  if (subject.kind === "app") {
    const app = appIdSchema.parse(subject.id);
    await requireReleaseInForce(env, app, version);
    await requireVersionContentUnrevoked(env, app, version);
  }
  // Checked again last, after the version's slow read: a builder no
  // more, or a subject archived meanwhile, restores nothing.
  const drafted = await objectDrafted(env, by, kind.kind, subject.id, {
    writes: true,
  });
  return await restoreInObject(drafted, by, { version }, revision);
};
