import { agentErrors } from "@grasp-os/shared/agent";
import type { FileChanges } from "@grasp-os/shared/apps";
import { draftErrors } from "@grasp-os/shared/drafts";
import type {
  Draft,
  DraftCheck,
  DraftCheckpoint,
  DraftRead,
  DraftsApi,
  DraftTold,
  DraftWatchOptions,
  LiveVersion,
} from "@grasp-os/shared/drafts";
import { authErrors, isExpectedError } from "@grasp-os/shared/errors";
import { errorFields, log } from "@grasp-os/shared/log";
import { pageErrors } from "@grasp-os/shared/pages";
import { roleErrors } from "@grasp-os/shared/roles";
import type { Subject, SubjectKind } from "@grasp-os/shared/subject";
import { z } from "zod";

import { writeAppDraft } from "./app-review.ts";
import { writeConnectorDraft } from "./client-connectors.ts";
import { draftToldSchema } from "./draft-followers.ts";
import type { PreviewTold } from "./draft-followers.ts";
import { draftFollowed } from "./durable-objects.ts";
import {
  checkpointsOfObject,
  discardInObject,
  draftOfObject,
  filesOfObject,
  restoreInObject,
} from "./object-drafts.ts";
import { callbackFor, isStub } from "./page-callbacks.ts";
import {
  check as checkDraft,
  draftKinds,
  objectDrafted,
  outdatedLive,
  publish,
  subjectOf,
} from "./publish.ts";
import { CoreRpcTarget } from "./rpc-target.ts";
import { withPerson } from "./session-check.ts";
import type { SessionCheck } from "./session-check.ts";
import { watchEnds } from "./socket-watchers.ts";
import { Subscription } from "./subscription.ts";
import { followObject } from "./upstream.ts";

// A signed-in person's `drafts` (GRA-1665): each App's, workflow's and
// client connector's one draft (drafts.ts), which every builder of it and
// their chats' agents share. Only a builder of the subject reads, follows or changes it,
// checked at every call; each write lands only over the revision the
// person read (`draft.conflict` once another write landed), and is
// audited as theirs. Every change tells every page that follows the
// draft (`watch`), from the object that holds it (draft-followers.ts), and
// so does each build of an App's preview, with what an open frame takes
// of it. Publishing it is publish.ts's.

/**
 * Most drafts one connection follows at once, as a connection follows at
 * most so many chats (chats-rpc.ts).
 */
const maxWatches = 10;

/**
 * The most tellings a slow page's follow holds for it, as JSON. Most are a
 * few dozen characters; one of a preview's build names its modules'
 * addresses and sizes and its kit's files, and carries its page's CSS,
 * the most of it: 66 kB for a small App, 63 of them CSS (December 2026).
 * As a chat's follow holds (chats-rpc.ts), so no build's telling is past
 * it. Past it the follow catches up.
 */
const maxQueuedTellings = 8 * 1024 * 1024;

/** How a push to a page that follows a draft is refused. */
const refusals = {
  invalid: () => agentErrors.create("agent.invalid_request"),
  closed: () => roleErrors.create("role.forbidden"),
};

/** A draft revision as the page sends it: a count of writes. */
const revisionSchema = z.int().min(0);

/**
 * How a page follows a draft (`watch`): with the builds of an App's
 * preview (`builds`) only when it hosts the preview's frame.
 */
const watchOptionsSchema = z.strictObject({
  builds: z.literal(true).optional(),
});

/** A checkpoint's number as the page sends it, to list those before it. */
const checkpointSchema = z.int().min(1);

/**
 * Whether the version live of the draft `drafted` is one this release no
 * longer opens (publish.ts `outdatedLive`). A read of it that fails (its
 * storage out of reach) says not, logged: it only turns Publish on, and
 * the draft itself was read; opening or publishing the version meets the
 * same failure and says it.
 */
const liveOutdated = async (
  env: Env,
  kind: SubjectKind,
  id: string,
  drafted: { live: { version: number | null } }
): Promise<boolean> => {
  try {
    return await outdatedLive(env, kind, id, drafted.live.version);
  } catch (error) {
    log.warn("draft.live_outdated_unread", {
      kind,
      id,
      ...errorFields(error),
    });
    return false;
  }
};

export class DraftsRpc extends CoreRpcTarget implements DraftsApi {
  readonly #env: Env;
  readonly #check: SessionCheck;
  /** This connection's follows of drafts, each until it's released. */
  readonly #watches = new Set<Disposable>();
  /** Aborted once the connection closes. */
  readonly #closed: AbortSignal;

  /** `closed`: aborted once the connection closes, which lets go of every follow of it. */
  constructor(env: Env, check: SessionCheck, closed: AbortSignal) {
    super();
    this.#env = env;
    this.#check = check;
    this.#closed = closed;
    closed.addEventListener("abort", () => {
      for (const watch of this.#watches) {
        watch[Symbol.dispose]();
      }
    });
  }

  /**
   * Whether the person behind the connection may still `may` `subject`
   * (build it: `readable`; preview it: `editable`), by who they are now:
   * the connection's latest reading of them, at most `sessionRecheckMs`
   * old (session-check.ts), as its calls read it, never the identity a
   * follow began with. So a role lowered or a team left reaches a follow's
   * next push as it reaches the next call. False once they may not, or
   * their session ended; a reading that failed for any other reason is
   * thrown, never taken for either.
   */
  async #mayNow(
    may: "readable" | "editable",
    { kind, id }: Subject
  ): Promise<boolean> {
    try {
      await draftKinds[kind][may](this.#env, await this.#check(), id);
      return true;
    } catch (error) {
      if (isExpectedError(error)) {
        return false;
      }
      throw error;
    }
  }

  async get(subject: Subject): Promise<DraftRead> {
    return await withPerson(this.#check, async (by) => {
      const { kind, id } = subjectOf(subject);
      const drafted = await objectDrafted(this.#env, by, kind, id);
      const draft = await draftOfObject(drafted);
      const changes = draft.changed.length > 0 || draft.definitionChanged;
      return {
        ...draft,
        // Asked only while the draft changes nothing: then publishing it
        // as it is is the one way to mend a version live no longer opens.
        liveOutdated:
          !changes && (await liveOutdated(this.#env, kind, id, drafted)),
      };
    });
  }

  /**
   * Every file of the draft, read from its object as its writers read it,
   * so a code view shows what a preview or a publish takes.
   */
  async files(subject: Subject): Promise<Record<string, string>> {
    return await withPerson(this.#check, async (by) => {
      const { kind, id } = subjectOf(subject);
      const { files } = await filesOfObject(
        await objectDrafted(this.#env, by, kind, id)
      );
      return files;
    });
  }

  async checkpoints(
    subject: Subject,
    before?: number
  ): Promise<DraftCheckpoint[]> {
    return await withPerson(this.#check, async (by) => {
      const { kind, id } = subjectOf(subject);
      const page =
        before === undefined
          ? undefined
          : draftErrors.parse("draft.invalid", checkpointSchema, before);
      return await checkpointsOfObject(
        await objectDrafted(this.#env, by, kind, id),
        page
      );
    });
  }

  /**
   * Writes `changes` into the draft over `revision`, the one the person
   * read, as their own checkpoint (`writers`): only while they may write
   * it. Every page that follows the draft takes it.
   */
  async write(
    subject: Subject,
    revision: number,
    changes: FileChanges
  ): Promise<Draft> {
    return await withPerson(this.#check, async (by) => {
      const { kind, id } = subjectOf(subject);
      const over = draftErrors.parse("draft.invalid", revisionSchema, revision);
      // A workflow's draft is written whole, and checked, through
      // `workflowResources.edit`.
      if (kind === "workflow") {
        throw draftErrors.create("draft.invalid");
      }
      return kind === "app"
        ? await writeAppDraft(this.#env, by, id, over, changes)
        : await writeConnectorDraft(this.#env, by, id, over, changes);
    });
  }

  /**
   * Makes checkpoint `checkpoint` the draft again, as a new checkpoint,
   * over the `revision` the person read: only while they may write it.
   * Every page that follows the draft takes it.
   */
  async restore(
    subject: Subject,
    checkpoint: number,
    revision: number
  ): Promise<DraftCheckpoint> {
    return await withPerson(this.#check, async (by) => {
      const { kind, id } = subjectOf(subject);
      const over = draftErrors.parse("draft.invalid", revisionSchema, revision);
      const drafted = await objectDrafted(this.#env, by, kind, id, {
        writes: true,
      });
      if (typeof checkpoint !== "number" || !Number.isSafeInteger(checkpoint)) {
        throw draftErrors.create("draft.checkpoint_not_found");
      }
      return await restoreInObject(drafted, by, { checkpoint }, over);
    });
  }

  /**
   * Discards the draft's changes, over the `revision` the person read:
   * the draft is over the live version again, and its checkpoints stay,
   * to restore one. Only while they may write it.
   */
  async discard(subject: Subject, revision: number): Promise<void> {
    await withPerson(this.#check, async (by) => {
      const { kind, id } = subjectOf(subject);
      const over = draftErrors.parse("draft.invalid", revisionSchema, revision);
      await discardInObject(
        await objectDrafted(this.#env, by, kind, id, { writes: true }),
        by,
        over
      );
    });
  }

  /**
   * Follows the draft for one page: `onTold` hears its revision after
   * each write, whoever made it, and, with `builds`, each build of an
   * App's preview (draft-followers.ts), over a socket to the draft's
   * object that hibernates with it (upstream.ts). Only while the person
   * builds the subject, checked as they are now before each push reaches
   * the page (`#mayNow`; `#previewOf` for a build): once they don't, the
   * push is refused and the follow ends. Counts as one of the
   * connection's watches.
   */
  async watch(
    subject: Subject,
    onTold: (told: DraftTold) => void,
    options: DraftWatchOptions = {}
  ): Promise<Subscription> {
    return await withPerson(this.#check, async (by) => {
      const { kind, id } = subjectOf(subject);
      const { builds = false } = draftErrors.parse(
        "draft.invalid",
        watchOptionsSchema,
        options
      );
      const found = {
        kind,
        id: await draftKinds[kind].readable(this.#env, by, id),
      };
      if (!isStub(onTold)) {
        throw pageErrors.create("page.invalid");
      }
      if (this.#watches.size >= maxWatches) {
        throw agentErrors.create("agent.too_many_watches");
      }
      let following: Disposable | undefined;
      const page = callbackFor(
        onTold,
        async () => await this.#mayNow("readable", found),
        refusals,
        () => {
          this.#watches.delete(page);
          following?.[Symbol.dispose]();
        }
      );
      // A watch that passed its check and waited meanwhile: the connection
      // closed, and let go of every watch it had.
      if (this.#closed.aborted) {
        page[Symbol.dispose]();
        throw authErrors.create("auth.unauthenticated");
      }
      this.#watches.add(page);
      /** Why core let go of it by itself, once it did. */
      const ended: { by: "displaced" | null } = { by: null };
      try {
        following = await this.#follow(by.userId, found, page, ended, builds);
      } catch (error) {
        page[Symbol.dispose]();
        throw error;
      }
      // Let go of while it opened: what it opened goes with it.
      if (!this.#watches.has(page)) {
        following[Symbol.dispose]();
      }
      return new Subscription(
        async () => {
          page[Symbol.dispose]();
          await Promise.resolve();
        },
        () => ended.by
      );
    });
  }

  /**
   * Has `page` hear `found`'s draft for person `userId`, over a socket to
   * the object that holds the draft (draft-followers.ts). Answers what
   * stops it.
   */
  async #follow(
    userId: string,
    found: Subject,
    page: ((told: unknown) => Promise<void>) & Disposable,
    /** Told why core let go of the follow by itself (`Subscription.endedBy`). */
    ended: { by: "displaced" | null },
    /** Whether the page takes the builds of an App's preview. */
    builds: boolean
  ): Promise<Disposable> {
    /** The last telling the page took (draft-followers.ts): where a socket opened again starts. */
    let after = 0;
    return await followObject({
      open: async () =>
        await draftFollowed(this.#env, found).fetch(
          `https://draft-followers/?${new URLSearchParams({ person: userId, after: String(after) }).toString()}`,
          { headers: { Upgrade: "websocket" } }
        ),
      parse: (frame) => draftToldSchema.parse(frame),
      deliver: async ({ seq, revision, preview }) => {
        await page(
          preview === undefined || !builds
            ? { revision }
            : { revision, ...(await this.#previewOf(found, preview)) }
        );
        after = seq;
      },
      maxQueued: maxQueuedTellings,
      ended: (code) => {
        // The page's callback ends with it, which the page hears, and
        // follows again (follow-chat.ts `follow`): only on its next look
        // when it was displaced.
        ended.by = code === watchEnds.displaced ? "displaced" : null;
        page[Symbol.dispose]();
      },
      logged: { ...found },
    });
  }

  /**
   * What the page is told of `preview`, a build of App `found`'s preview
   * (`DraftTold.preview`): only while the person may still preview it, as
   * they may open it (`editable`: a builder, the App not archived), read
   * as they are now (`#mayNow`), and, for a build to take, with a token
   * for its modules made then, as the page's frame imports them under it.
   * Nothing of it otherwise.
   */
  async #previewOf(
    found: Subject,
    preview: PreviewTold
  ): Promise<Pick<DraftTold, "preview">> {
    if (found.kind !== "app" || !(await this.#mayNow("editable", found))) {
      return {};
    }
    return { preview };
  }

  /** The draft checked as publishing checks it (publish.ts, `check`). */
  async check(subject: Subject): Promise<DraftCheck> {
    return await withPerson(this.#check, async (by) => {
      const { kind, id } = subjectOf(subject);
      return await checkDraft(this.#env, draftKinds[kind], by, id);
    });
  }

  /**
   * Publishes the draft at `revision` (publish.ts), by the person
   * themselves: only while they may write it.
   */
  async publish(subject: Subject, revision: number): Promise<LiveVersion> {
    return await withPerson(this.#check, async (by) => {
      const { kind, id } = subjectOf(subject);
      return await publish(
        this.#env,
        draftKinds[kind],
        by,
        id,
        draftErrors.parse("draft.invalid", revisionSchema, revision)
      );
    });
  }
}
