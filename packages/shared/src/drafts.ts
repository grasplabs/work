import type { AppVersion, FileChanges, FileDiff } from "./apps.ts";
import { defineErrorFamily } from "./errors.ts";
import type { SubscriptionApi } from "./pages.ts";
import type { PreviewBuilt } from "./previews.ts";
import type { Subject } from "./subject.ts";
import type { WorkflowResourceVersion } from "./workflow-resources.ts";

// The draft of an App or a workflow (core's apps/drafts/drafts.ts): one per
// subject, shared by everyone who builds it and by their chats' agents. Every
// write lands over the revision it read, so a stale one is refused
// (`draft.conflict`) and rereads; each agent turn and each person's edit
// keeps a checkpoint to step back to. Only a person publishes a draft as
// the subject's next version (core's versions/publish.ts); a version is rolled
// back to the same way. A workflow's draft is its definition alone, as
// an App's definition is beside its files.

/** A subject's draft as it is now (`DraftsApi.get`). */
export interface Draft {
  subject: Subject;
  /** The version it is over; null for one with no version yet. */
  base: number | null;
  /** The paths it changes, sorted. */
  changed: string[];
  /** Those of `changed` it deletes, sorted: nothing to open or preview. */
  deleted: string[];
  /**
   * Whether it changes the definition: an App's or a workflow's, which is
   * beside its files, not one of them. A change of an App's stable IDs
   * alone changes no file, yet is a change of the App all the same; a
   * workflow's draft holds no files, its definition only.
   */
  definitionChanged: boolean;
  /** Which write of the draft this is (0: none yet): anything read at an earlier one is out of date. */
  revision: number;
  /** When it was last written (ISO 8601); null before its first write. */
  updatedAt: string | null;
  /** Who wrote it last, themselves or through their chat's agent; null before its first write. */
  updatedBy: string | null;
}

/**
 * A draft as its builders' page reads it (`DraftsApi.get`): with whether
 * the version live is one this release no longer opens while the draft
 * changes nothing over it (`liveOutdated`), which publishing the draft as
 * it is mends, the same source sealed again. Always false for a
 * workflow, and while the draft has changes, which publishing makes live
 * anyway.
 */
export interface DraftRead extends Draft {
  liveOutdated: boolean;
}

/**
 * One problem a draft's check found (`DraftCheck`): where it is (an App's
 * file and line or a route of its preview, a workflow definition's JSON
 * Pointer) and what it says, as the build or the draft's own code wrote it.
 */
export interface DraftProblem {
  /** The file, route, server method or JSON Pointer; null for the draft as a whole. */
  at: string | null;
  /** 1-based, in `at`'s file; null when it is about the whole file or not a file. */
  line: number | null;
  message: string;
}

/**
 * A draft checked as publishing checks it (`DraftsApi.check`), at its
 * `revision`: whether it passes, and the errors it found (warnings never
 * fail it), at most 50.
 */
/** The most problems a draft's check lists (`DraftCheck`). */
export const draftCheckMaxProblems = 50;

export interface DraftCheck {
  revision: number;
  passed: boolean;
  problems: DraftProblem[];
}

/**
 * One checkpoint of a draft (`DraftsApi.checkpoints`): the draft as one
 * agent turn left it, as one person's edit left it, or as a restore,
 * discard or publish made it. The newest follows its turn's
 * writes while the turn runs, then never changes; it is restored only as
 * a new one.
 */
export interface DraftCheckpoint {
  /** Its place among the draft's checkpoints, from 1, in the order they landed. */
  number: number;
  /** The draft's revision it made. */
  revision: number;
  /** The version it is over; null for one with no version yet. */
  base: number | null;
  /** The SHA-256 of what it holds: two checkpoints alike hold the same. */
  contentHash: string;
  /**
   * Who wrote it: the person, themselves or through their chat's agent.
   * Null for Grasp's own, following a version made live by a release
   * before, which didn't say by whom.
   */
  personId: string | null;
  /** The chat whose agent wrote it; null for a person's own edit or restore. */
  chatId: string | null;
  /** That chat's turn that wrote it, when a chat's agent did. */
  turnId: string | null;
  /**
   * The code step or tool call (`ChatCode.callId`, `ChatToolCall.callId`)
   * that wrote it last, when a chat's agent did.
   */
  callId: string | null;
  /** The checkpoint the person restored as this one, if they did. */
  restoredFrom: number | null;
  /**
   * Whether a discard kept it: the draft emptied, every checkpoint before
   * it kept to restore. History lists those on past it, never it.
   */
  discarded: boolean;
  /**
   * Whether it is the draft as a publish left it: History lists nothing
   * older (and nothing older is kept).
   */
  published: boolean;
  /**
   * Whether it is the draft as it was before a publish made elsewhere set
   * some of its changes aside: listed, to restore, past every publish.
   */
  kept: boolean;
  /**
   * The paths (`definition` for the data model) a publish made elsewhere
   * changed as the draft did, whose live content it took in place of the
   * draft's own; none for most.
   */
  setAside: string[];
  /** When it was written (ISO 8601). */
  createdAt: string;
  /**
   * The paths it changed against the checkpoint before it, sorted, after
   * `definition` where it changed the definition.
   */
  touched: string[];
  /**
   * How many paths it changes over its base, its own definition counted as
   * one: none for the draft as a publish left it, the version it is over.
   */
  changes: number;
}

/**
 * The draft's checkpoints History lists (the web app's draft-history.tsx),
 * newest first, of those read: those since the last publish, as the store
 * marks it (`published`), and any kept aside from before one (`kept`),
 * each that changes something over its base and something against the
 * checkpoint before it. One that changes nothing (a discard, a restore
 * of the version it is over) or nothing new (a copy of the one before)
 * goes unlisted, and those before it stay, each to restore. The publish's
 * own is listed only while it changes something (a write carried onto the
 * version gone live). `complete` once the publish's is read: core sends
 * every checkpoint kept aside with the page that reaches it, so no older
 * page adds to the list then.
 */
export const listedCheckpoints = (
  checkpoints: readonly DraftCheckpoint[]
): { listed: DraftCheckpoint[]; complete: boolean } => {
  const since = checkpoints.findIndex(({ published }) => published);
  const read =
    since === -1
      ? checkpoints
      : [
          ...checkpoints.slice(0, since + 1),
          ...checkpoints.slice(since + 1).filter(({ kept }) => kept),
        ];
  return {
    listed: read.filter(
      ({ changes, touched }) => changes > 0 && touched.length > 0
    ),
    complete: since !== -1,
  };
};

/** A version a publish made live (`DraftsApi.publish`). */
export interface LiveVersion {
  subject: Subject;
  version: number;
  /** What people call it, `YY.MM.N`, kept from when it first went live. */
  label: string;
}

/**
 * What a page that follows a draft is told (`DraftsApi.watch`): the
 * draft's revision, and, of an App's, what its preview built of that
 * revision once it did (`preview`), so an open preview takes it without
 * asking.
 */
export interface DraftTold {
  revision: number;
  preview?: PreviewBuilt;
}

/**
 * How a page follows a draft (`DraftsApi.watch`): `builds` by a page that
 * hosts an App's preview frame, which takes them; a page that shows none
 * is told revisions alone.
 */
export interface DraftWatchOptions {
  builds?: true;
}

/**
 * The drafts of Apps and workflows, for their builders (`drafts`): read
 * one, step back to a checkpoint, discard it, follow it and publish it.
 * Writing one is the subject's own (an App's files and definition, a
 * workflow's editor) or a chat's agent's.
 */
export interface DraftsApi {
  /** The subject's draft now (`DraftRead`). */
  get: (subject: Subject) => Promise<DraftRead>;
  /**
   * Every file of the draft as it is now: its changes over the version it
   * is over, or that version's files while it changes nothing. Read-only.
   */
  files: (subject: Subject) => Promise<Record<string, string>>;
  /**
   * The draft's checkpoints, newest first, with what each touched: the
   * newest page, or the page before checkpoint `before`.
   */
  checkpoints: (
    subject: Subject,
    before?: number
  ) => Promise<DraftCheckpoint[]>;
  /**
   * Writes `changes` (new content by path, or null to delete a file)
   * into the draft over `revision`, the one the person read, as their own
   * checkpoint; refused with `draft.conflict` once anyone wrote since. An
   * App's TypeScript is fixed and formatted as the lint does safely, and
   * its definition changes only through `apps.define`. A client
   * connector's is written as it is sent, within
   * `clientConnectorLimits` (`connector.too_large` past them). Not a workflow's: its draft is written
   * with `workflowResources.edit` (`draft.invalid` here). For builders.
   */
  write: (
    subject: Subject,
    revision: number,
    changes: FileChanges
  ) => Promise<Draft>;
  /**
   * Makes checkpoint `checkpoint` the draft again, as a new checkpoint;
   * refused with `draft.conflict` when the draft moved since `revision`,
   * which the person read.
   */
  restore: (
    subject: Subject,
    checkpoint: number,
    revision: number
  ) => Promise<DraftCheckpoint>;
  /**
   * Discards the draft's changes; its checkpoints stay, to restore one.
   * Refused with `draft.conflict` when the draft moved since `revision`.
   */
  discard: (subject: Subject, revision: number) => Promise<void>;
  /**
   * Follows the draft: `onTold` hears its revision after each write,
   * whoever made it, and, of an App's with `builds`, each build of its
   * preview once built (`DraftTold`), until the hold is released or the
   * person no longer builds the subject. It is told the latest at once as
   * it follows.
   */
  watch: (
    subject: Subject,
    onTold: (told: DraftTold) => void,
    options?: DraftWatchOptions
  ) => Promise<SubscriptionApi>;
  /**
   * Checks the draft as publishing checks it: an App's builds, types,
   * lint and what its preview ran into; a workflow's definition, as the
   * profile and the catalog take it; a client connector's code, every
   * file but its spec, type-checked against the connector SDK and built
   * from `connector.ts`. A connector's check says nothing yet of whether
   * connect would run it.
   */
  check: (subject: Subject) => Promise<DraftCheck>;
  /**
   * Publishes the draft at `revision`, the one the person read, as the
   * subject's next version, built, checked and made live in one step, as
   * the person; the draft is then empty over it. Refused with
   * `draft.conflict` when the draft moved since `revision` or another
   * version went live meanwhile, `draft.empty` when it changes nothing,
   * and with the refusal of its check or build (an App's
   * `app.draft_failed`, a workflow's `workflow.definition_invalid`). A
   * workflow's runs keep the version they started on; its triggers start
   * the new one. Not for an archived App or a deleted
   * workflow, nor yet for a client connector (`draft.invalid`).
   */
  publish: (subject: Subject, revision: number) => Promise<LiveVersion>;
}

/**
 * A subject's version, as its kind has it: an App's or a workflow's, told
 * apart by its `kind`. Not narrowed by the subject's kind in the API's
 * types: a generic method's types don't survive an RPC stub.
 */
export type SubjectVersion = AppVersion | WorkflowResourceVersion;

/**
 * The versions of Apps and workflows (`versions`), for their builders:
 * list and compare them, and restore one as the draft.
 */
export interface VersionsApi {
  /** The subject's versions, newest first, a page at a time. */
  list: (subject: Subject, before?: number) => Promise<SubjectVersion[]>;
  get: (subject: Subject, version: number) => Promise<SubjectVersion>;
  /** Every file of `version`, exactly as published. */
  files: (subject: Subject, version: number) => Promise<Record<string, string>>;
  /**
   * `version`'s own definition, exactly as published; null for one Grasp
   * no longer reads, or a kind without one. For builders.
   */
  definition: (subject: Subject, version: number) => Promise<string | null>;
  /**
   * How version `to` differs from `from`: its files by path, and its
   * definition as one entry named `definition`.
   */
  diff: (subject: Subject, from: number, to: number) => Promise<FileDiff[]>;
  /**
   * Makes `version` the draft again, a forward restore: a new checkpoint
   * whose content is the version's, over what is live now, only over
   * `revision`, the draft's revision the person read (`draft.conflict`
   * once it moved). Nothing live changes until it is published, which
   * makes that content live as a new version. For builders.
   */
  restore: (
    subject: Subject,
    version: number,
    revision: number
  ) => Promise<DraftCheckpoint>;
}

/** Why a call to a draft or a version was refused. */
export const draftErrors = defineErrorFamily({
  "draft.invalid": "That isn't a valid request for a draft.",
  "draft.conflict":
    "Someone else changed this at the same time. Check the changes, then try again.",
  "draft.empty": "There are no changes to publish.",
  "draft.checkpoint_not_found": "This earlier version is no longer available.",
});
