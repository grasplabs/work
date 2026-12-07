import { appIdSchema } from "@grasp-os/shared/ids";
import { errorFields, log } from "@grasp-os/shared/log";
import { subjectKinds } from "@grasp-os/shared/subject";
import type { SubjectKind } from "@grasp-os/shared/subject";
import { and, asc, eq, isNotNull, isNull } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { apps, clientConnectors, workflowResources } from "./db/core/schema.ts";
import {
  appPreview,
  callObject,
  connectorDraft,
  draftWatch,
} from "./durable-objects.ts";

// Erasing the draft of a removed App, a deleted workflow or a deleted
// client connector, kept in the subject's own object (draft-store.ts),
// which can hold anything its builders wrote, a sensitive default or an
// internal host among it: nothing reads it from the moment the subject
// goes (a removed App or deleted workflow is never served), and it is
// gone once its object erased it, which the subject's row records
// (`draft_erased_at`). An erasure that fails as the subject goes is the
// clock's (`eraseOwedDrafts`). One mechanism for every kind; only where
// each keeps its draft and when it went differ.

/** How one kind of subject keeps its draft, and records it erased. */
interface Erasable {
  /** Erases the draft in subject `id`'s object, for good. */
  erase: (env: Env, id: string) => Promise<void>;
  /** Records subject `id`'s draft erased, only while it is gone and owed. */
  erased: (env: Env, id: string) => Promise<void>;
  /**
   * Up to `limit` gone subjects whose draft is owed, with when each went
   * and when the clock last tried it (null for never): those never tried
   * first, then the one tried longest ago.
   */
  owed: (
    env: Env,
    limit: number
  ) => Promise<{ id: string; goneAt: Date | null; triedAt: Date | null }[]>;
  /** Notes that the clock tries subject `id` now. */
  tried: (env: Env, id: string) => Promise<void>;
}

const erasable: Record<SubjectKind, Erasable> = {
  app: {
    // The App's object, whose preview's test data and builds go with its
    // draft (app-preview.ts `discard`).
    erase: async (env, id) => {
      await appPreview(env, appIdSchema.parse(id)).discard();
    },
    erased: async (env, id) => {
      await drizzle(env.DB)
        .update(apps)
        .set({ draftErasedAt: new Date() })
        .where(
          and(
            eq(apps.id, id),
            isNotNull(apps.removedAt),
            isNull(apps.draftErasedAt)
          )
        );
    },
    owed: async (env, limit) =>
      await drizzle(env.DB)
        .select({
          id: apps.id,
          goneAt: apps.removedAt,
          triedAt: apps.draftEraseTriedAt,
        })
        .from(apps)
        .where(and(isNotNull(apps.removedAt), isNull(apps.draftErasedAt)))
        .orderBy(asc(apps.draftEraseTriedAt), asc(apps.removedAt))
        .limit(limit),
    tried: async (env, id) => {
      await drizzle(env.DB)
        .update(apps)
        .set({ draftEraseTriedAt: new Date() })
        .where(eq(apps.id, id));
    },
  },
  workflow: {
    erase: async (env, id) => {
      await draftWatch(env, { kind: "workflow", id }).erase();
    },
    erased: async (env, id) => {
      await drizzle(env.DB)
        .update(workflowResources)
        .set({ draftErasedAt: new Date() })
        .where(
          and(
            eq(workflowResources.id, id),
            isNotNull(workflowResources.deletedAt),
            isNull(workflowResources.draftErasedAt)
          )
        );
    },
    owed: async (env, limit) =>
      await drizzle(env.DB)
        .select({
          id: workflowResources.id,
          goneAt: workflowResources.deletedAt,
          triedAt: workflowResources.draftEraseTriedAt,
        })
        .from(workflowResources)
        .where(
          and(
            isNotNull(workflowResources.deletedAt),
            isNull(workflowResources.draftErasedAt)
          )
        )
        .orderBy(
          asc(workflowResources.draftEraseTriedAt),
          asc(workflowResources.deletedAt)
        )
        .limit(limit),
    tried: async (env, id) => {
      await drizzle(env.DB)
        .update(workflowResources)
        .set({ draftEraseTriedAt: new Date() })
        .where(eq(workflowResources.id, id));
    },
  },
  connector: {
    erase: async (env, id) => {
      await connectorDraft(env, id).erase();
    },
    erased: async (env, id) => {
      await drizzle(env.DB)
        .update(clientConnectors)
        .set({ draftErasedAt: new Date() })
        .where(
          and(
            eq(clientConnectors.id, id),
            isNotNull(clientConnectors.deletedAt),
            isNull(clientConnectors.draftErasedAt)
          )
        );
    },
    owed: async (env, limit) =>
      await drizzle(env.DB)
        .select({
          id: clientConnectors.id,
          goneAt: clientConnectors.deletedAt,
          triedAt: clientConnectors.draftEraseTriedAt,
        })
        .from(clientConnectors)
        .where(
          and(
            isNotNull(clientConnectors.deletedAt),
            isNull(clientConnectors.draftErasedAt)
          )
        )
        .orderBy(
          asc(clientConnectors.draftEraseTriedAt),
          asc(clientConnectors.deletedAt)
        )
        .limit(limit),
    tried: async (env, id) => {
      await drizzle(env.DB)
        .update(clientConnectors)
        .set({ draftEraseTriedAt: new Date() })
        .where(eq(clientConnectors.id, id));
    },
  },
};

/** Most gone subjects of each kind one sweep erases the draft of. */
const draftErasuresPerSweep = 50;

/** How long an erasure may stay owed before it is logged as an error. */
const draftErasureOverdueMs = 24 * 60 * 60 * 1000;

/**
 * Erases gone subject `id`'s draft in its object, and records it erased.
 * Thrown when its object couldn't: it stays owed, for the clock.
 */
export const eraseDraft = async (
  env: Env,
  kind: SubjectKind,
  id: string
): Promise<void> => {
  await callObject(async () => {
    await erasable[kind].erase(env, id);
  });
  await erasable[kind].erased(env, id);
};

/**
 * Erases the drafts still owed of removed Apps, deleted workflows and
 * deleted connectors
 * (`eraseDraft`), a few of each kind at a time, those never tried by the
 * clock first, then the one tried longest ago, so a few that keep failing
 * never keep the rest waiting. Each failure is noted and logged, as an
 * error once the subject has been gone a day and the clock tried it
 * before: one gone long before this mechanism (an App removed before its
 * draft had an object) is never an error at its first try.
 */
export const eraseOwedDrafts = async (env: Env): Promise<void> => {
  for (const kind of subjectKinds) {
    // oxlint-disable-next-line no-await-in-loop -- one kind at a time
    const owed = await erasable[kind].owed(env, draftErasuresPerSweep);
    for (const { id, goneAt, triedAt } of owed) {
      // Noted as tried first: one whose erasure hangs past the clock's
      // time goes to the back of the line all the same.
      // oxlint-disable-next-line no-await-in-loop -- one object at a time
      await erasable[kind].tried(env, id);
      try {
        // oxlint-disable-next-line no-await-in-loop -- one object at a time
        await eraseDraft(env, kind, id);
      } catch (error) {
        const fields = { kind, id, ...errorFields(error) };
        if (
          triedAt !== null &&
          goneAt !== null &&
          Date.now() - goneAt.getTime() > draftErasureOverdueMs
        ) {
          log.error("draft.erasure_overdue", fields);
        } else {
          log.warn("draft.unerased", fields);
        }
      }
    }
  }
};
