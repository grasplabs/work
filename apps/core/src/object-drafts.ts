import { actorOf } from "@grasp-os/shared/audit";
import type { AuditDetailValue } from "@grasp-os/shared/audit";
import { draftErrors } from "@grasp-os/shared/drafts";
import type { Draft, DraftCheckpoint } from "@grasp-os/shared/drafts";
import type { Subject } from "@grasp-os/shared/subject";
import type { SQL } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";

import type { Acting } from "./auth/identity.ts";
import type {
  ChatWriter,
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
import { callObject } from "./durable-objects.ts";

// Core's side of a draft kept in its subject's own object (draft-store.ts;
// a workflow's: draft-watch.ts): each call made once its caller's kind
// let them in (a workflow's: workflow-editor.ts `workflowDrafted`), with
// what is live of the subject as that check read it. Each call is made
// again should a restart break it on its way (`callDraft`), which a
// change's key makes safe; an object still on the release before, which
// lacks a method, is `draft.unavailable`, to try again: there is no other
// place a draft is kept.

/**
 * A subject's draft object, as core calls it (draft-store.ts, behind each
 * kind's object: a workflow's draft-watch.ts, an App's app-preview.ts).
 */
export interface DraftObject {
  draft: (live: Live) => Promise<DraftMeta>;
  files: (live: Live) => Promise<DraftFiles>;
  file: (live: Live, path: string) => Promise<DraftFile>;
  state: (live: Live) => Promise<DraftState>;
  checkpointState: (live: Live, number: number) => Promise<DraftState>;
  write: (
    live: Live,
    writer: Writer,
    change: DraftChange
  ) => Promise<DraftMeta>;
  restore: (
    live: Live,
    by: Who,
    restored: { from: Restored; over: number; key: string }
  ) => Promise<DraftCheckpoint>;
  discard: (
    live: Live,
    by: Who,
    discarded: { over: number; key: string }
  ) => Promise<number>;
  checkpoints: (live: Live, before?: number) => Promise<DraftCheckpoint[]>;
  keepMade: (live: Live, writer: Writer, key: string) => Promise<void>;
  chats: (live: Live, workspaceId: string) => Promise<string[]>;
  activated: (live: Live) => Promise<void>;
  claim: (
    live: Live,
    by: Who,
    claimed: { over: number; key: string }
  ) => Promise<boolean>;
}

/** A subject whose draft is its object's, as its kind let the caller in. */
export interface Drafted {
  subject: Subject;
  live: Live;
  /** Its draft's object: a stub of its own each call. */
  object: () => DraftObject;
  /**
   * The statement that records who published version `version`, `by`,
   * and from which draft revision, in the batch that makes it live, after
   * it did, only while it is the one live and only if `live` holds: what
   * its object follows (draft-store.ts, the fence).
   */
  madeLive: (
    version: number,
    revision: number,
    by: Who,
    live: SQL
  ) => BatchItem<"sqlite">;
}

/** How workerd refuses a method an object of the release before lacks. */
const lacking = "The RPC receiver does not implement the method";

/**
 * Makes `call` to a draft's object (`callObject`): `draft.unavailable`
 * from one still on the release before, for the minutes a deploy takes
 * to reach every object.
 */
export const callDraft = async <T>(call: () => Promise<T>): Promise<T> => {
  try {
    return await callObject(call);
  } catch (error) {
    if (error instanceof Error && error.message.startsWith(lacking)) {
      throw draftErrors.create("draft.unavailable");
    }
    throw error;
  }
};

/** `by` as a draft's object names who calls (`Who`). */
export const whoOf = (by: Pick<Acting, "userId" | "staff" | "actor">): Who => ({
  personId: by.userId,
  actor: by.actor ?? actorOf(by),
});

/** `subject`'s draft as its builders see it (`DraftsApi.get`). */
export const summaryOf = (subject: Subject, meta: DraftMeta): Draft => ({
  subject,
  base: meta.base,
  changed: meta.changed,
  deleted: meta.deleted,
  definitionChanged: meta.definitionChanged,
  revision: meta.revision,
  updatedAt: meta.updatedAt,
  updatedBy: meta.updatedBy,
});

/** The draft of `drafted` as its builders see it. */
export const draftOfObject = async ({
  subject,
  live,
  object,
}: Drafted): Promise<Draft> =>
  summaryOf(subject, await callDraft(async () => await object().draft(live)));

/** The draft of `drafted` whole: every file. */
export const filesOfObject = async ({
  live,
  object,
}: Drafted): Promise<DraftFiles> =>
  await callDraft(async () => await object().files(live));

/** The file at `path` of `drafted`'s draft, read at one revision (draft-store.ts `file`). */
export const fileOfObject = async (
  { live, object }: Drafted,
  path: string
): Promise<DraftFile> =>
  await callDraft(async () => await object().file(live, path));

/**
 * Writes `changes` (and, given, an App's own `definition`) into the draft
 * of `drafted` over `revision`, as `by`'s own checkpoint, audited with
 * `detail`, or as the turn of `chat`'s agent's. `draft.conflict` once another change landed. Answers the draft
 * as written.
 */
export const writeToObject = async (
  { subject, live, object }: Drafted,
  by: Acting,
  {
    revision,
    changes,
    definition,
    chat,
    detail = {},
  }: Pick<DraftChange, "changes" | "definition"> & {
    revision: number;
    chat?: ChatWriter;
    detail?: Record<string, AuditDetailValue>;
  }
): Promise<Draft> => {
  const writer: Writer = { ...whoOf(by), chat: chat ?? null, detail };
  const change: DraftChange = {
    over: revision,
    key: crypto.randomUUID(),
    changes,
    ...(definition === undefined ? {} : { definition }),
  };
  return summaryOf(
    subject,
    await callDraft(async () => await object().write(live, writer, change))
  );
};

/**
 * Keeps `drafted`'s subject, which Build it just made in `chat`, as that
 * chat's work before its agent writes a thing (draft-store.ts
 * `keepMade`), so its page carries on in that chat (`chatsOfObject`)
 * whatever happens next.
 */
export const keepMadeInObject = async (
  { live, object }: Drafted,
  by: Pick<Acting, "userId" | "staff" | "actor">,
  chat: ChatWriter
): Promise<void> => {
  const writer: Writer = { ...whoOf(by), chat, detail: {} };
  const key = crypto.randomUUID();
  await callDraft(async () => {
    await object().keepMade(live, writer, key);
  });
};

/**
 * The chats of workspace `workspaceId` that worked on `drafted`'s
 * subject, whose agent wrote its draft or whose Build it made it, as its
 * checkpoints name them: for its page to carry on in
 * (`ChatsApi.forSubject`).
 */
export const chatsOfObject = async (
  { live, object }: Drafted,
  workspaceId: string
): Promise<string[]> =>
  await callDraft(async () => await object().chats(live, workspaceId));

/** The draft's checkpoints, newest first: a page (`DraftsApi.checkpoints`). */
export const checkpointsOfObject = async (
  { live, object }: Drafted,
  before?: number
): Promise<DraftCheckpoint[]> =>
  await callDraft(async () => await object().checkpoints(live, before));

/**
 * Makes what `from` holds, a checkpoint's content or a version's, the
 * draft again over `revision` (`DraftsApi.restore`, `VersionsApi.restore`).
 */
export const restoreInObject = async (
  { live, object }: Drafted,
  by: Acting,
  from: Restored,
  revision: number
): Promise<DraftCheckpoint> => {
  const restored = { from, over: revision, key: crypto.randomUUID() };
  return await callDraft(
    async () => await object().restore(live, whoOf(by), restored)
  );
};

/** Discards the draft's changes over `revision` (`DraftsApi.discard`). */
export const discardInObject = async (
  { live, object }: Drafted,
  by: Acting,
  revision: number
): Promise<void> => {
  const discarded = { over: revision, key: crypto.randomUUID() };
  await callDraft(
    async () => await object().discard(live, whoOf(by), discarded)
  );
};

/** The draft of `drafted` as its kind builds and checks it (`DraftState`). */
export const stateOfObject = async ({
  live,
  object,
}: Drafted): Promise<DraftState> =>
  await callDraft(async () => await object().state(live));

/** What checkpoint `number` of `drafted`'s draft held (`DraftState`). */
export const checkpointOfObject = async (
  { live, object }: Drafted,
  number: number
): Promise<DraftState> =>
  await callDraft(async () => await object().checkpointState(live, number));
