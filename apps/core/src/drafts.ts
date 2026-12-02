import type { AuditDetailValue, AuditEntry } from "@grasp-os/shared/audit";
import { actorOf } from "@grasp-os/shared/audit";
import type { Version } from "@grasp-os/shared/drafts";
import { appIdSchema } from "@grasp-os/shared/ids";
import { errorFields, log } from "@grasp-os/shared/log";
import { nextReleaseId, releaseMonthPrefix } from "@grasp-os/shared/release-id";
import type { Subject, SubjectKind } from "@grasp-os/shared/subject";
import { and, eq, like } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import type { Acting } from "./auth/identity.ts";
import type { StageFields } from "./build-stages.ts";
import { appVersions, workflowResourceVersions } from "./db/core/schema.ts";
import { targetTypes } from "./draft-store.ts";
import type { ChatWriter, DraftState } from "./draft-store.ts";
import { appPreview } from "./durable-objects.ts";

// The drafts of Apps and workflows, as their kinds see them (GRA-1665).
// Each draft is kept in its subject's own object (draft-store.ts; an
// App's: app-preview.ts, a workflow's: draft-watch.ts), whose revisions,
// conflicts, checkpoints and audit are the store's; core calls it through
// object-drafts.ts, having checked the caller may (app-drafted.ts,
// workflow-editor.ts). Here: what differs by kind (`DraftKind`, in apps.ts
// and workflow-resources.ts), an App's draft as its builders' tools read
// and write it (app-drafted.ts), its preview's build
// (`preparePreview`), and the label and audit entry a version or change
// takes. Publishing a draft is publish.ts's, with each kind's
// `PublishSteps`.

/**
 * One kind of subject, an App or a workflow, as drafts and versions see
 * it: who reads and writes its draft and the versions a draft is over
 * (apps.ts' `appKind`, workflow-resources.ts' `workflowKind`). How a
 * draft of it is published is its `PublishSteps` (publish.ts).
 */
export interface DraftKind {
  kind: SubjectKind;
  /** The subject `input` names, which `by` builds: its ID, or refused. */
  readable: (env: Env, by: Acting, input: unknown) => Promise<string>;
  /**
   * The subject `input` names, whose draft `by` may write now: its ID, or
   * refused (an archived App, a deleted workflow, no role to build it).
   * Grasp staff never reach it: their sessions are refused before
   * (session-check.ts, `fullAccess`).
   */
  editable: (env: Env, by: Acting, input: unknown) => Promise<string>;
  /** The version live now; null for none. */
  currentVersion: (env: Env, id: string) => Promise<number | null>;
  /** The files of `version` of subject `id`, exactly as published. */
  versionFiles: (
    env: Env,
    id: string,
    version: number
  ) => Promise<Map<string, string>>;
  /**
   * An App version's own definition text, as its draft builds on it; null
   * for a kind without one, or a version whose draft builds on none.
   */
  versionDefinition: (
    env: Env,
    id: string,
    version: number
  ) => Promise<string | null>;
  /** Subject `input`'s versions as `by` may read them. */
  versions: {
    /** Newest first, a page at a time: the newest, or those before `before`. */
    list: (
      env: Env,
      by: Acting,
      input: unknown,
      before?: unknown
    ) => Promise<Version[]>;
    get: (
      env: Env,
      by: Acting,
      input: unknown,
      version: unknown
    ) => Promise<Version>;
  };
}

/**
 * Who writes a draft, `by`, one of the subject's builders: a chat's agent
 * acting for the chat's person, in turn `turnId` and its code step
 * `callId` (from its run's own record); or a person themselves, the write
 * audited with `detail`.
 */
export type DraftWriter = { by: Acting } & (
  | { chat: ChatWriter }
  | { detail: Record<string, AuditDetailValue> }
);

/**
 * The label the next version of `subject` to go live takes at `at`
 * (`YY.MM.N`, @grasp-os/shared/release-id): N one past the highest its
 * versions hold in that month. Taken only by the batch that makes the
 * version live (its kind's `activate`, publish.ts), so a publish that
 * fails takes none; of two at once, only the one whose compare and set of
 * the live version lands takes it.
 */
export const nextLabel = async (
  env: Env,
  { kind, id }: Subject,
  at: Date
): Promise<string> => {
  const month = `${releaseMonthPrefix(at)}%`;
  const db = drizzle(env.DB);
  const rows =
    kind === "app"
      ? await db
          .select({ label: appVersions.label })
          .from(appVersions)
          .where(and(eq(appVersions.appId, id), like(appVersions.label, month)))
      : await db
          .select({ label: workflowResourceVersions.label })
          .from(workflowResourceVersions)
          .where(
            and(
              eq(workflowResourceVersions.workflowResourceId, id),
              like(workflowResourceVersions.label, month)
            )
          );
  return nextReleaseId(
    rows.flatMap(({ label }) => (label === null ? [] : [label])),
    at
  );
};

/** The audit entry of a change to `subject`'s draft or versions by `by`. */
export const subjectEntry = (
  by: Pick<Acting, "userId" | "staff" | "actor">,
  action:
    | "draft.saved"
    | "draft.restored"
    | "draft.discarded"
    | "version.published",
  { kind, id }: Subject,
  detail: Record<string, AuditDetailValue>
): AuditEntry => ({
  actor: by.actor ?? actorOf(by),
  action,
  target: { type: targetTypes[kind], id },
  detail,
});

/** Whether a draft changes anything over its base: a file or its definition. */
export const changesAnything = (
  draft: Pick<DraftState, "changes" | "definition">
): boolean =>
  Object.keys(draft.changes).length > 0 || draft.definition !== null;

/** A draft's files: its base version's, with its changes over them. */
export const filesOf = async (
  env: Env,
  kind: DraftKind,
  id: string,
  { base, changes }: Pick<DraftState, "base" | "changes">
): Promise<Map<string, string>> => {
  const files =
    base === null
      ? new Map<string, string>()
      : await kind.versionFiles(env, id, base);
  for (const [path, content] of Object.entries(changes)) {
    if (content === null) {
      files.delete(path);
    } else {
      files.set(path, content);
    }
  }
  return files;
};

/**
 * Tells App `id`'s object its packages were approved (graph
 * `graphHash`): it builds its draft anew, makes their types ready and
 * builds it again with them (app-preview.ts `packagesApproved`). Logged,
 * never thrown: for `waitUntil`, off the approving person's way.
 */
export const packagesApproved = async (
  env: Env,
  id: string,
  graphHash: string
): Promise<void> => {
  try {
    await appPreview(env, appIdSchema.parse(id)).packagesApproved(graphHash);
  } catch (error) {
    log.warn("preview.unprepared", { appId: id, ...errorFields(error) });
  }
};

/**
 * Has App `id`'s preview build its draft as it is now through its gate
 * (app-preview.ts `prepare`), so whoever opens, calls, updates or checks
 * it next finds it built: after any change of what decides its build,
 * its draft or its approved packages (packages/requests.ts). The build is
 * the object's work, which goes on after this request ends. Answers the
 * line of the build that covered it, when one was made for it. Never
 * thrown: a build that isn't there is made by the next to need it.
 */
export const preparePreview = async (
  env: Env,
  id: string,
  /** What changed is its approved packages, not its draft: built anew at its revision. */
  changed: { packages?: true } = {}
): Promise<StageFields | undefined> => {
  try {
    const prepared = await appPreview(env, appIdSchema.parse(id)).prepare(
      changed
    );
    return prepared?.line;
  } catch (error) {
    log.warn("preview.unprepared", { appId: id, ...errorFields(error) });
    return undefined;
  }
};
