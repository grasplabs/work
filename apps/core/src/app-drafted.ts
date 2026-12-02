import { appErrors } from "@grasp-os/shared/apps";
import type { Draft } from "@grasp-os/shared/drafts";
import { appIdSchema } from "@grasp-os/shared/ids";
import type { AppId } from "@grasp-os/shared/ids";
import { errorFields, log } from "@grasp-os/shared/log";
import type { SQL } from "drizzle-orm";
import { and, eq, sql } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { drizzle } from "drizzle-orm/d1";

import type { GateAnswer } from "./app-gate.ts";
import { appFor, editableApp } from "./apps.ts";
import type { Acting } from "./auth/identity.ts";
import { stagesSoFar } from "./build-stages.ts";
import { apps, appVersions } from "./db/core/schema.ts";
import type { DraftState, Live, Who } from "./draft-store.ts";
import type { DraftWriter } from "./drafts.ts";
import { appPreview, callObject } from "./durable-objects.ts";
import { stateOfObject, writeToObject } from "./object-drafts.ts";
import type { DraftObject, Drafted } from "./object-drafts.ts";

// Core's side of an App's draft, kept in the App's own object
// (app-preview.ts, the store draft-store.ts): who may read or write it,
// checked last before each call, and what is live of the App as that
// check read it, which the store follows (its generation fence). The
// App's row in core's database stays the truth of what is live; nothing
// of the draft is kept there.

/**
 * What is live of App `id`, as its draft's object follows it (`Live`),
 * read in one statement, with the version it was made with: its version
 * 1, whatever that version's build did. The rule a draft never written
 * reads by (#2943): an App made from a blueprint starts on the
 * blueprint's code even while its first build failed, and another App's
 * version 1 holds what its own first publish tried, which a draft never
 * written since (the draft lost at the move into its object) reads as
 * that publish left it. None for an App with no version.
 */
export const liveOf = async (env: Env, id: AppId): Promise<Live> => {
  const row = await drizzle(env.DB)
    .select({
      version: apps.currentVersion,
      madeWith: sql<
        number | null
      >`(SELECT ${appVersions.version} FROM ${appVersions} WHERE ${appVersions.appId} = ${apps.id} AND ${appVersions.version} = 1)`,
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
 * The statements that, in the batch that makes version `version` of App
 * `id` live, after the statement that did (whose trigger cleared who and
 * from which revision): move the draft's picture to the version when it is
 * of `revision`, the draft revision published (app-pictures.ts); and
 * record who published it, `by`, and from which revision. Only while
 * `version` is the one live, and only if `live` holds.
 */
const madeLiveOf = (
  env: Env,
  id: AppId,
  version: number,
  revision: number,
  by: Who,
  live: SQL
): BatchItem<"sqlite">[] => {
  const db = drizzle(env.DB);
  const ofRevision = eq(apps.draftPictureRevision, revision);
  const draftPicture = sql<
    string | null
  >`(SELECT ${apps.draftPicture} FROM ${apps} WHERE ${apps.id} = ${id} AND ${ofRevision})`;
  const isLive = and(eq(apps.id, id), eq(apps.currentVersion, version), live);
  return [
    db
      .update(appVersions)
      .set({ picture: draftPicture })
      .where(
        and(
          eq(appVersions.appId, id),
          eq(appVersions.version, version),
          sql`${draftPicture} IS NOT NULL`,
          live
        )
      ),
    db
      .update(apps)
      .set({
        draftFromRevision: revision,
        draftMadeLiveBy: by,
        // Moved: the version names it now.
        draftPicture: sql`CASE WHEN ${ofRevision} THEN NULL ELSE ${apps.draftPicture} END`,
        draftPictureRevision: sql`CASE WHEN ${ofRevision} THEN NULL ELSE ${apps.draftPictureRevision} END`,
      })
      .where(isLive),
  ];
};

/**
 * App `id`'s draft object as core calls it (`DraftObject`): its own
 * method names on the App's object, beside the preview's.
 */
const objectOf = (env: Env, id: AppId): DraftObject => {
  const stub = () => appPreview(env, id);
  return {
    draft: async (live) => await stub().draftMeta(live),
    files: async (live) => await stub().files(live),
    file: async (live, path) => await stub().file(live, path),
    state: async (live) => await stub().state(live),
    checkpointState: async (live, number) =>
      await stub().checkpointState(live, number),
    write: async (live, writer, change) => {
      // The write's stages so far, for the line of the change it makes.
      const write = stagesSoFar();
      return await stub().write(
        live,
        writer,
        change,
        write === undefined
          ? undefined
          : { fields: write.fields, startedAt: Date.now() - write.ms }
      );
    },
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
 * another change landed since `over`. Whatever the caller checked before
 * its slow work (reading files, tidying), `admit`, if given, admits the
 * write, and the writer is checked again last, right before the call: a
 * builder no more, or an App archived meanwhile, writes nothing. Once it
 * landed, it waits for its gate, the build its App's object makes of the
 * revision it wrote (app-gate.ts `checked`), a person's save as an
 * agent's write: what it answers is `gate`. The write stands whatever the
 * gate finds, and whether or not its answer comes: a gate whose answer
 * doesn't come is `pending`, for the next check to find.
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
): Promise<Draft & { gate: GateAnswer }> => {
  await admit?.();
  const drafted = await appDrafted(env, writer.by, id, { writes: true });
  const written = await writeToObject(drafted, writer.by, {
    revision: over,
    changes,
    ...(definition === undefined ? {} : { definition }),
    ...("chat" in writer ? { chat: writer.chat } : { detail: writer.detail }),
  });
  let gate: GateAnswer;
  try {
    gate = await callObject(
      async () =>
        await appPreview(env, appIdSchema.parse(id)).checked(written.revision)
    );
  } catch (error) {
    log.warn("draft.gate_unanswered", { appId: id, ...errorFields(error) });
    gate = { revision: written.revision, outcome: "pending" };
  }
  return { ...written, gate };
};
