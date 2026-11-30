import { appErrors } from "@grasp-os/shared/apps";
import type { Draft } from "@grasp-os/shared/drafts";
import { appIdSchema } from "@grasp-os/shared/ids";
import type { AppId } from "@grasp-os/shared/ids";
import { log } from "@grasp-os/shared/log";
import { waitUntil } from "cloudflare:workers";
import type { SQL } from "drizzle-orm";
import { and, eq } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { drizzle } from "drizzle-orm/d1";

import { appFor, editableApp } from "./apps.ts";
import type { Acting } from "./auth/identity.ts";
import { stagesSoFar } from "./build-stages.ts";
import { apps } from "./db/core/schema.ts";
import type { DraftState, Live, Who } from "./draft-store.ts";
import { preparePreview } from "./drafts.ts";
import type { DraftWriter } from "./drafts.ts";
import { appPreview } from "./durable-objects.ts";
import { stateOfObject, writeToObject } from "./object-drafts.ts";
import type { DraftObject, Drafted } from "./object-drafts.ts";

// Core's side of an App's draft, kept in the App's own object
// (app-preview.ts, the store draft-store.ts): who may read or write it,
// checked last before each call, and what is live of the App as that
// check read it, which the store follows (its generation fence). The
// App's row in core's database stays the truth of what is live; nothing
// of the draft is kept there.

/** What is live of App `id`, as its draft's object follows it (`Live`). */
const liveOf = async (env: Env, id: AppId): Promise<Live> => {
  const row = await drizzle(env.DB)
    .select({
      version: apps.currentVersion,
      generation: apps.draftGeneration,
      fromRevision: apps.draftFromRevision,
      by: apps.draftMadeLiveBy,
    })
    .from(apps)
    .where(eq(apps.id, id))
    .get();
  if (row === undefined) {
    throw appErrors.create("app.not_found");
  }
  return row;
};

/**
 * The statement that records who published version `version` of App
 * `id`, `by`, and from which draft revision, in the batch that makes it
 * live, after the statement that did (whose trigger cleared both): only
 * while `version` is the one live, and only if `live` holds.
 */
const madeLiveOf = (
  env: Env,
  id: AppId,
  version: number,
  revision: number,
  by: Who,
  live: SQL
): BatchItem<"sqlite"> =>
  drizzle(env.DB)
    .update(apps)
    .set({ draftFromRevision: revision, draftMadeLiveBy: by })
    .where(and(eq(apps.id, id), eq(apps.currentVersion, version), live));

/**
 * App `id`'s draft object as core calls it (`DraftObject`): its own
 * method names on the App's object, beside the preview's.
 */
const objectOf = (env: Env, id: AppId): DraftObject => {
  const stub = () => appPreview(env, id);
  return {
    draft: async (live) => await stub().draftMeta(live),
    files: async (live) => await stub().files(live),
    state: async (live) => await stub().state(live),
    checkpointState: async (live, number) =>
      await stub().checkpointState(live, number),
    write: async (live, writer, change) =>
      await stub().write(live, writer, change),
    restore: async (live, by, restored) =>
      await stub().restore(live, by, restored),
    discard: async (live, by, discarded) =>
      await stub().discardDraft(live, by, discarded),
    checkpoints: async (live, before) => await stub().checkpoints(live, before),
    keepMade: async (live, writer, key) => {
      await stub().keepMade(live, writer, key);
    },
    chats: async (live, workspaceId) => await stub().chats(live, workspaceId),
    activated: async (live) => {
      await stub().activated(live);
    },
    begin: async (live, version) => {
      await stub().begin(live, version);
    },
    claim: async (live, by, claimed) => await stub().claim(live, by, claimed),
  };
};

/** App `id`'s draft, with what is live of it read now. */
export const appDraftedAt = async (env: Env, id: AppId): Promise<Drafted> => ({
  subject: { kind: "app", id },
  live: await liveOf(env, id),
  object: () => objectOf(env, id),
  madeLive: (version, revision, by, made) =>
    madeLiveOf(env, id, version, revision, by, made),
});

/**
 * The App `input` names, let in for `by`: to read its draft, one they
 * build; to change it (`writes`), one they build that isn't archived.
 * Checked last before its draft is called, with what is live of it.
 */
export const appDrafted = async (
  env: Env,
  by: Acting,
  input: unknown,
  { writes }: { writes: boolean }
): Promise<Drafted> => {
  const { id } = writes
    ? await editableApp(env, by, input)
    : await appFor(env, by, input, "builder");
  return await appDraftedAt(env, id);
};

/**
 * Logs a write's one line (`build.gate`), unsampled, with App `id`'s ID
 * and the revision it left the draft at, and nothing else of it: the
 * write's own stages (its tidy, `tidyMs`, and `writeMs`, from its start
 * to the moment it landed), when it noted them (build-stages.ts); every
 * stage of the build that covered it, as the App's object noted them
 * (`preview.prepare`: reading the draft, sealing its server code,
 * compiling its pages, each type check, staging; `buildMs`, its time in
 * the object); and `ms`, from the landing until the build was done. The
 * App's object tells the draft's followers itself (app-preview.ts).
 */
const gateLine = async (
  env: Env,
  id: string,
  revision: number
): Promise<void> => {
  const write = stagesSoFar();
  const written =
    write === undefined ? {} : { ...write.fields, writeMs: write.ms };
  const landed = Date.now();
  const built = await preparePreview(env, id);
  const {
    appId: _app,
    revision: builtRevision,
    ms: buildMs,
    ...stages
  } = built ?? {};
  log.info("build.gate", {
    appId: id,
    revision,
    // Of a later revision: the build folded this change into the next.
    ...(builtRevision === undefined || builtRevision === revision
      ? {}
      : { builtRevision }),
    ...written,
    // Nothing built for it: built already, or the object didn't say.
    ...(built === undefined ? { outcome: "none" } : { ...stages, buildMs }),
    ms: Date.now() - landed,
  });
};

/**
 * App `id`'s draft as its builders' tools read it (`DraftState`), from
 * the App's object: the caller checked they build it.
 */
export const draftOf = async (env: Env, id: string): Promise<DraftState> =>
  await stateOfObject(await appDraftedAt(env, appIdSchema.parse(id)));

/**
 * Writes `changes` (null deletes a path) and, given, the App's own
 * `definition` (null for its base's again) into App `id`'s draft over
 * revision `over`, by `writer` (`DraftWriter`), in the App's object: one
 * checkpoint of a person's own, or the turn of a chat's agent's. A path
 * written as the draft's base has it is no change. `draft.conflict` once
 * another change landed since `over`. The caller checked the writer may
 * write it, and `admit`, if given, admits the write right before it is
 * made. Its preview is built for it, and its line logged (`build.gate`).
 */
export const saveDraft = async (
  env: Env,
  id: string,
  over: number,
  {
    changes,
    definition,
  }: {
    changes: Record<string, string | null>;
    definition?: string | null;
  },
  writer: DraftWriter,
  admit?: () => Promise<void>
): Promise<Draft> => {
  await admit?.();
  const written = await writeToObject(
    await appDraftedAt(env, appIdSchema.parse(id)),
    writer.by,
    {
      revision: over,
      changes,
      ...(definition === undefined ? {} : { definition }),
      ...("chat" in writer ? { chat: writer.chat } : { detail: writer.detail }),
    }
  );
  waitUntil(gateLine(env, id, written.revision));
  return written;
};
