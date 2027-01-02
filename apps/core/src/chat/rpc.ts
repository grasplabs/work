import { agentErrors } from "@grasp-os/shared/agent";
import { actorOf } from "@grasp-os/shared/audit";
import {
  chatListOptionsSchema,
  subjectChatsOptionsSchema,
  chatModes,
  chatStartSchema,
  chatTitleSchema,
} from "@grasp-os/shared/chat";
import type {
  ChatMode,
  ChatHistoryPage,
  ChatListOptions,
  SubjectChatsOptions,
  ChatQuestion,
  ChatRating,
  ChatSearchHit,
  ChatStart,
  ChatsApi,
  ChatSummary,
  ChatListUpdate,
  ChatUpdate,
} from "@grasp-os/shared/chat";
import type { ChatFile, ChatFileInput } from "@grasp-os/shared/chat-files";
import { chatHeldDecisionSchema } from "@grasp-os/shared/chat-held";
import type {
  ChatHeldAnswer,
  ChatHeldDecided,
  ChatHeldDecision,
} from "@grasp-os/shared/chat-held";
import { chatMentionsSchema } from "@grasp-os/shared/chat-mentions";
import type {
  MentionableConnector,
  MentionablePerson,
} from "@grasp-os/shared/chat-mentions";
import { unmetNeeds } from "@grasp-os/shared/chat-plans";
import type {
  ChatBuild,
  ChatBuilt,
  ChatPlan,
  ChatPlanApproval,
  ChatPlanNeed,
} from "@grasp-os/shared/chat-plans";
import { connectErrors, wasTaken } from "@grasp-os/shared/connect";
import { sealChatSecretSchema } from "@grasp-os/shared/connections";
import { sha256HexOfBytes } from "@grasp-os/shared/encoding";
import { isExpectedError } from "@grasp-os/shared/errors";
import { chatIdSchema } from "@grasp-os/shared/ids";
import type { ChatId, ChatRef } from "@grasp-os/shared/ids";
import { lazy } from "@grasp-os/shared/lazy";
import { errorFields, log } from "@grasp-os/shared/log";
import type { OfferedModels } from "@grasp-os/shared/models";
import { requireBuilder } from "@grasp-os/shared/roles";
import { routineSchema } from "@grasp-os/shared/routines";
import type { Identity } from "@grasp-os/shared/rpc";
import { chatAboutSchema } from "@grasp-os/shared/subject";
import type { ChatAbout } from "@grasp-os/shared/subject";
import { soulYesSchema } from "@grasp-os/shared/teammates";
import type { SoulMade, SoulYes } from "@grasp-os/shared/teammates";
import { chatReactionMax, isOneEmoji } from "@grasp-os/shared/visible-text";
import { workflowTitleSchema } from "@grasp-os/shared/workflow-resources";
import { z } from "zod";

import { createApp, editableApp } from "../apps/apps.ts";
import { createFromBlueprint } from "../apps/blueprints.ts";
import {
  confirmPendingAction,
  declinePendingAction,
} from "../connections/held-actions/pending-actions.ts";
import { entryKey, hiddenEntries } from "../connections/hidden-connectors.ts";
import { personOf } from "../connections/person.ts";
import {
  chatModelSettings,
  modelSettings,
  modelEffortsOf,
} from "../models/models.ts";
import {
  callObject,
  chatSession,
  workspace,
} from "../platform/durable-objects.ts";
import { personalWorkspaceId } from "../platform/personal-workspace.ts";
import { stillOpenWhile } from "../rpc/page-callbacks.ts";
import type { StillOpen } from "../rpc/page-callbacks.ts";
import { PageFollows } from "../rpc/page-follows.ts";
import { withPerson } from "../rpc/session-check.ts";
import type { SessionCheck } from "../rpc/session-check.ts";
import type { Subscription } from "../rpc/subscription.ts";
import { CoreRpcTarget } from "../rpc/target.ts";
import { refuse, rightsOf } from "../teammates/access.ts";
import {
  createWorkflowResource,
  requireWorkflowRole,
} from "../workflows/resources.ts";
import type { MadePart } from "./binding.ts";
import { decideInChat } from "./connections.ts";
import { deleteChatFile, putChatFile } from "./file-store.ts";
import { extractChatFile, readChatPicture } from "./files.ts";
import { confirmHeldAppCall, declineHeldAppCall } from "./held/app-calls.ts";
import {
  mentionableConnectors,
  mentionablePeople,
  mentionsOf,
} from "./mentions.ts";
import { builtSubject } from "./subjects.ts";
import { mayChatWith } from "./teammate.ts";
import { questionSchema, stopReason } from "./turn.ts";

/** The page's key for a request it may repeat (`ChatQuestion.key`). */
const requestKeySchema = z.uuid();

/** A reaction as the page sends it (`ChatsApi.rate`). */
const ratedSchema = z.strictObject({
  messageId: z.int().positive(),
  rating: z
    .strictObject({ value: z.string().max(chatReactionMax).refine(isOneEmoji) })
    .nullable(),
});

/**
 * A question as the page sends it: what it is about, and what it
 * mentions, named by ID alone. What Build it made (`build`), which of its
 * words nobody typed, what they rest on and which message it asks again is
 * core's to say, never the page's.
 */
const askedSchema = lazy(() =>
  questionSchema
    .omit({ again: true, built: true, handed: true, rests: true, typed: true })
    .extend({
      model: questionSchema.shape.model.unwrap(),
      about: chatAboutSchema.optional(),
      planMode: z.literal(true).optional(),
      mentions: chatMentionsSchema.optional(),
      key: requestKeySchema.optional(),
      start: chatStartSchema.optional(),
    })
);

/** The model a continue goes on with, or a question is asked again with, as the page sends it (`ChatsApi.continueTurn`, `askAgain`). */
const continuedSchema = lazy(() =>
  questionSchema.pick({ model: true, effort: true, credential: true })
);

/** The answer to a routine a Soul proposed, as the page sends it (`ChatsApi.decideRoutine`). */
const routineDecisionSchema = routineSchema
  .pick({ id: true, timeZone: true })
  .extend({ approve: z.boolean() });

/** The mode a page puts a chat in (`ChatsApi.setMode`). */
const modeSchema = z.enum(chatModes);

/** Approve as the page sends it (`ChatPlanApproval`). */
const approvalSchema = lazy(() =>
  questionSchema.pick({ text: true, effort: true, credential: true }).extend({
    model: questionSchema.shape.model.unwrap(),
    plan: z.string().min(1).max(256),
    revision: z.int().nonnegative(),
  })
);

/** Build it as the page sends it (`ChatBuild`). */
const buildSchema = lazy(() =>
  questionSchema.pick({ text: true, effort: true, credential: true }).extend({
    model: questionSchema.shape.model.unwrap(),
    plan: z.string().min(1).max(256),
  })
);

/** Chat `chatId` of `userId`'s: the reference its own object goes by. */
const refOf = (userId: string, chatId: ChatId): ChatRef => ({
  workspaceId: personalWorkspaceId(userId),
  chatId,
});

/**
 * Most decisions one press sends (`ChatsApi.decide`): one, as the chat
 * waits on one write at a time, or a few on a card a page drew before.
 */
const heldDecisionsMax = 8;

/**
 * Refuses `person` a Soul of their own, as `teammates.create` does
 * (teammates/rpc.ts).
 */
const requireSoulMaker = async (env: Env, person: Identity): Promise<void> => {
  const { canCreate } = await rightsOf(env, person.userId);
  if (person.staff || person.guest || !canCreate) {
    refuse("forbidden");
  }
};

/**
 * `person`'s `decision` on a write held for them in their chat `chat`,
 * made with connect as the Inbox makes it
 * (connections/held-actions/pending-actions.ts), only on one held in that chat:
 * `decided`; `duplicate` for one connect no longer holds for them (decided
 * already, by another press, a tab or the Inbox, whose decision stands);
 * `refused` with why before connect took it, which leaves it waiting (its
 * permission gone, its input changed) or, for one of another chat or an App,
 * decides nothing; or, once connect took it, `unknown` when it was sent and
 * nobody can tell whether it took effect, else `failed` with why.
 */
const decidedWithConnect = async (
  env: Env,
  person: Identity,
  chat: ChatRef,
  decision: ChatHeldDecision
): Promise<ChatHeldDecided> => {
  const { id } = decision;
  try {
    await (decision.decision === "approve"
      ? confirmPendingAction(env, person, id, decision.inputHash, {
          inChat: chat,
          edits: decision.edits,
        })
      : declinePendingAction(env, person, id, { inChat: chat }));
    return { id, outcome: "decided" };
  } catch (error) {
    if (!isExpectedError(error)) {
      throw error;
    }
    if (wasTaken(error)) {
      return error.code === "connect.outcome_unknown"
        ? { id, outcome: "unknown" }
        : { id, outcome: "failed", reason: error.code };
    }
    if (error.code === "connect.pending_not_found") {
      return { id, outcome: "duplicate" };
    }
    return { id, outcome: "refused", reason: error.code };
  }
};

/** The longest part of a new workflow's name taken from its plan. */
const wordsAtMost = 40;

/** Accents, as letters decompose into them (NFKD). */
const marks = /\p{M}+/gu;

/** Anything in a name that isn't a lowercase letter or digit, as a run. */
const notNameChars = /[^a-z0-9]+/gu;

/** Dashes at either end. */
const endDashes = /^-+|-+$/gu;

/**
 * A workflow's name (`workflowNameSchema`: lowercase letters, digits and
 * dashes) from what its plan calls it, with a part of its ID, which nobody
 * had, as a workflow's name is its own for good: `late-reminder-1a2b3c`.
 * People see its title, which its agent gives it.
 */
const workflowNameOf = (planned: string, id: string): string => {
  const words = planned
    .normalize("NFKD")
    .replaceAll(marks, "")
    .toLowerCase()
    .replaceAll(notNameChars, "-")
    .slice(0, wordsAtMost)
    .replaceAll(endDashes, "");
  const own = id.slice(0, 6);
  return `${words === "" ? "workflow" : words}-${own}`;
};

// A signed-in person's chats (workspace.ts), over `/rpc`. Each person's
// chats are in a Workspace object of their own, reached only with the
// signed-in person as the session check hands them over here, and that
// object checks every call against the chat's stored person too: nobody
// else lists, renames, deletes, asks in, stops or follows a chat, and a
// chat of someone else's is refused as if there were none. Making,
// renaming and deleting one is audited, and so is deciding a connection
// its agent asked for (connections.ts).

// Where it is: the leaf module, which what this module imports can import.
export { personalWorkspaceId } from "../platform/personal-workspace.ts";

/**
 * Most chats one connection follows at once: a page shows one, and a page
 * that watches over and over holds no more than this in the object.
 */
const maxWatches = 10;

/** The last message an update carried, if it carried any. */
const lastMessageOf = (update: unknown): number | undefined => {
  const parsed = z
    .object({ messages: z.array(z.object({ id: z.number() })) })
    .safeParse(update);
  return parsed.success ? parsed.data.messages.at(-1)?.id : undefined;
};

/** A chat's ID from the page: a string, or no chat at all. */
const chatIdOf = (chatId: unknown): ChatId => {
  const parsed = chatIdSchema.safeParse(chatId);
  if (!parsed.success) {
    throw agentErrors.create("agent.chat_not_found");
  }
  return parsed.data;
};

/**
 * What the person's object sends a follower of their list (`ChatListUpdate`,
 * rpc/person-connections.ts): checked before anything reaches the page.
 */
const listedChatSchema = z.looseObject({ id: z.string(), lastAt: z.string() });
const listUpdateSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("first"),
    chats: z.array(listedChatSchema),
    archived: z.number(),
    searchComplete: z.boolean(),
  }),
  z.object({
    kind: z.literal("changed"),
    chats: z.array(listedChatSchema),
    removed: z.array(z.string()),
    archived: z.number(),
    searchComplete: z.boolean(),
  }),
]);

/**
 * The most a slow page's follow of the list holds for it, as JSON: many
 * updates of a few chats each. Past it the follow catches up with the
 * list's first page, so a page that keeps not answering holds at most
 * this.
 */
const maxQueuedList = 512 * 1024;

/**
 * What a chat's own object sends a page that follows it (`ChatUpdate`,
 * sockets.ts): checked before anything reaches the page.
 */
const chatUpdateSchema = z.looseObject({
  messages: z.array(z.looseObject({ id: z.int().positive() })),
  replaced: z.array(z.looseObject({ id: z.int().positive() })).optional(),
  partial: z.looseObject({}).nullable(),
  running: z.boolean(),
});

/**
 * The most a slow page's follow of a chat holds for it, as JSON: its first
 * page, whose rows are at most 8 MB each and few, with room for what came
 * after. Past it the follow catches up from what the page took, so a page
 * that keeps not answering holds at most this.
 */
export const maxQueuedChat = 8 * 1024 * 1024;

/** Where a page follows a chat from: after a message, or its first page. */
const watchAfterSchema = z.int().nonnegative().nullable();

/** How a push to a chat page is refused. */
const refusals = {
  invalid: () => agentErrors.create("agent.invalid_request"),
  closed: () => agentErrors.create("agent.chat_not_found"),
};

/**
 * Part `part` of a plan Build it makes, as `found` finds it by its ID, or
 * as `create` makes it under that ID: found first where an earlier Build
 * it set out to make it, and once more should making it fail, as another
 * of the same plan may have made it meanwhile. So it is made once, however
 * often it is asked.
 */
const partOf = async <T>(
  part: MadePart,
  found: () => Promise<T>,
  create: () => Promise<T>
): Promise<T> => {
  const foundOrNone = async (): Promise<{ found: T } | undefined> => {
    try {
      return { found: await found() };
    } catch (error) {
      // None it can't reach is answered as none: an outage is thrown.
      if (isExpectedError(error)) {
        return undefined;
      }
      throw error;
    }
  };
  if (part.name !== null) {
    // Made before: refused, as anywhere, where its person lost it since.
    return await found();
  }
  const before = part.begun ? await foundOrNone() : undefined;
  if (before !== undefined) {
    return before.found;
  }
  try {
    return await create();
  } catch (error) {
    const meanwhile = await foundOrNone();
    if (meanwhile === undefined) {
      throw error;
    }
    return meanwhile.found;
  }
};

export class ChatsRpc extends CoreRpcTarget implements ChatsApi {
  readonly #env: Env;
  readonly #check: SessionCheck;
  /** This connection's follows of chats and its list, each until it's let go of. */
  readonly #follows: PageFollows;
  /**
   * The chats a call on this connection is starting now (`ChatStart`),
   * each until that call is done, by ID: a call about one of them that
   * came after it waits for it (`#idOf`), so the page that named a new
   * chat follows and reads it at once, from its next call, as a
   * connection's reads see its own writes. A follow of it waits only
   * until it is made (`made`, `#made`), not for the call's question to
   * be in pi, which waits on the turn's setup and recall.
   */
  readonly #starts = new Map<
    string,
    { made: Promise<true>; done: Promise<true> }
  >();
  /**
   * Whether this connection may still follow chats, before each push: its
   * session holds, as the connection's own check last read it, the same
   * reading its calls share (at most `sessionRecheckMs` old,
   * rpc/session-check.ts).
   */
  readonly #stillOpen: StillOpen;
  /** `closed`: aborted once the connection closes, which lets go of every watch of it. */
  constructor(env: Env, check: SessionCheck, closed: AbortSignal) {
    super();
    this.#env = env;
    this.#check = check;
    this.#stillOpen = stillOpenWhile(check);
    this.#follows = new PageFollows(closed, maxWatches);
  }

  /** The object that holds `userId`'s chats. */
  #chatsOf(userId: string) {
    return workspace(this.#env, personalWorkspaceId(userId));
  }

  /**
   * `call`, which starts chat `chatId` when it carries a `start`: known to
   * this connection as starting it until it is done (`#starts`), from
   * before this call yields, so a call that came after it finds it.
   */
  async #starting<T>(
    chatId: unknown,
    start: unknown,
    call: (made: () => void) => Promise<T>
  ): Promise<T> {
    if (start === undefined || typeof chatId !== "string") {
      return await call(() => {
        // Starts no chat: nothing waits on it.
      });
    }
    const made = Promise.withResolvers<true>();
    const done = Promise.withResolvers<true>();
    const starting = { made: made.promise, done: done.promise };
    this.#starts.set(chatId, starting);
    try {
      return await call(() => {
        made.resolve(true);
      });
    } finally {
      made.resolve(true);
      done.resolve(true);
      if (this.#starts.get(chatId) === starting) {
        this.#starts.delete(chatId);
      }
    }
  }

  /** Once no call on this connection is starting chat `chatId` (`#starts`). */
  async #started(chatId: unknown): Promise<void> {
    if (typeof chatId === "string") {
      await this.#starts.get(chatId)?.done;
    }
  }

  /**
   * Once no call on this connection is making chat `chatId` (`#starts`):
   * made, or refused. What a follow of it waits for, so a new chat's page
   * follows it while its first question is still being set up.
   */
  async #made(chatId: unknown): Promise<void> {
    if (typeof chatId === "string") {
      await this.#starts.get(chatId)?.made;
    }
  }

  /** A chat's ID from the page, once no call here is starting it (`#started`). */
  async #idOf(chatId: unknown): Promise<ChatId> {
    await this.#started(chatId);
    return chatIdOf(chatId);
  }

  /**
   * Makes chat `chatId`, which `start` names, unless that start made it
   * already: whether its person may make what it came to make, and chat
   * with the teammate it is with, checked only for a new one, before it is made, so
   * a refused start leaves no chat behind. That teammate, where it was
   * checked here, so the question that starts the chat needn't again.
   */
  async #start(
    person: Identity,
    chatId: ChatId,
    start: ChatStart
  ): Promise<ChatAbout | undefined> {
    if (start.make?.kind === "soul" && start.about?.kind === "teammate") {
      throw agentErrors.create("agent.invalid_request");
    }
    const chats = this.#chatsOf(person.userId);
    if (await chats.chatStartedWith(chatId, person.userId, start.key)) {
      return undefined;
    }
    if (start.make?.kind === "soul") {
      await requireSoulMaker(this.#env, person);
    } else if (start.make !== undefined) {
      requireBuilder(person);
    }
    const about =
      start.about === undefined
        ? undefined
        : await this.#aboutOf(person, start.about);
    await chats.startChat(chatId, person.userId, {
      ...start,
      by: actorOf(person),
    });
    return about;
  }

  async offered(scope?: "organization"): Promise<OfferedModels> {
    return await withPerson(this.#check, async (person) => {
      const settings =
        scope === "organization" || person.staff
          ? await modelSettings(this.#env)
          : await chatModelSettings(this.#env, person.userId);
      const allModels = [
        ...new Set([
          ...settings.models,
          ...(settings.organizationModels ?? []),
        ]),
      ];
      return {
        ...settings,
        efforts: Object.fromEntries(
          allModels.map((model) => [model, modelEffortsOf(model)])
        ),
      };
    });
  }

  async list(options?: ChatListOptions): Promise<ChatSummary[]> {
    return await withPerson(this.#check, async (person) => {
      const parsed = chatListOptionsSchema.safeParse(options ?? {});
      if (!parsed.success) {
        throw agentErrors.create("agent.invalid_request");
      }
      return await this.#chatsOf(person.userId).chats(
        person.userId,
        parsed.data
      );
    });
  }

  async search(query: string): Promise<ChatSearchHit[]> {
    return await withPerson(this.#check, async (person) => {
      if (typeof query !== "string") {
        throw agentErrors.create("agent.invalid_request");
      }
      // Only the signed-in person's own object, and only their chats in it:
      // nobody searches another person's, an admin no more than anyone.
      return await this.#chatsOf(person.userId).searchChats(
        person.userId,
        query
      );
    });
  }

  async summary(chatId: string): Promise<ChatSummary> {
    return await withPerson(
      this.#check,
      async ({ userId }) =>
        await this.#chatsOf(userId).chatSummary(
          await this.#idOf(chatId),
          userId
        )
    );
  }

  /**
   * The person's own chats about an App or a workflow they may change, or
   * with a teammate (`ChatsApi.listForSubject`), from their list: a page
   * of them, in its order.
   */
  async listForSubject(
    subject: ChatAbout,
    options?: SubjectChatsOptions
  ): Promise<ChatSummary[]> {
    return await withPerson(this.#check, async (person) => {
      const about = chatAboutSchema.safeParse(subject);
      const asked = subjectChatsOptionsSchema.safeParse(options ?? {});
      if (!about.success || !asked.success) {
        throw agentErrors.create("agent.invalid_request");
      }
      return await this.#chatsOf(person.userId).chats(
        person.userId,
        asked.data,
        // One they may change: an archived App has no chat to carry on in.
        // Their chats with a teammate are theirs whatever became of it.
        about.data.kind === "teammate"
          ? about.data
          : await this.#aboutOf(person, about.data)
      );
    });
  }

  /**
   * What the page names a chat is about (`named`), as core finds `person`
   * may ask of it now: the App or workflow they build, or the teammate
   * they may chat with. Refused otherwise.
   */
  async #aboutOf(person: Identity, named: ChatAbout): Promise<ChatAbout> {
    if (named.kind === "teammate") {
      await mayChatWith(this.#env, person.userId, named.id);
      return named;
    }
    const { kind, id } = await builtSubject(this.#env, person, named);
    return { kind, id };
  }

  async connectors(): Promise<MentionableConnector[]> {
    return await withPerson(
      this.#check,
      async (person) => await mentionableConnectors(this.#env, person)
    );
  }

  async people(): Promise<MentionablePerson[]> {
    return await withPerson(
      this.#check,
      async (person) => await mentionablePeople(this.#env, person)
    );
  }

  async rename(chatId: string, title: string): Promise<void> {
    await withPerson(this.#check, async (person) => {
      const id = await this.#idOf(chatId);
      const parsed = chatTitleSchema.safeParse(title);
      if (!parsed.success) {
        throw agentErrors.create("agent.invalid_title");
      }
      await this.#chatsOf(person.userId).renameChat(
        id,
        person.userId,
        parsed.data,
        actorOf(person)
      );
    });
  }

  async markRead(chatId: string, upTo?: number): Promise<number | null> {
    // Only the signed-in person's own object, and only their chat in it:
    // nobody moves where another person has read to.
    return await withPerson(this.#check, async ({ userId }) => {
      if (upTo !== undefined && !(Number.isSafeInteger(upTo) && upTo >= 0)) {
        throw agentErrors.create("agent.invalid_request");
      }
      return await this.#chatsOf(userId).markChatRead(
        await this.#idOf(chatId),
        userId,
        upTo
      );
    });
  }

  async archive(chatId: string): Promise<void> {
    await this.#archive(chatId, true);
  }

  async unarchive(chatId: string): Promise<void> {
    await this.#archive(chatId, false);
  }

  /** Archives the person's own chat, or brings it back (`archived` false). */
  async #archive(chatId: string, archived: boolean): Promise<void> {
    await withPerson(this.#check, async (person) => {
      await this.#chatsOf(person.userId).archiveChat(
        await this.#idOf(chatId),
        person.userId,
        archived,
        actorOf(person)
      );
    });
  }

  async rate(
    chatId: string,
    messageId: number,
    rating: ChatRating | null
  ): Promise<void> {
    await withPerson(this.#check, async (person) => {
      const ref = await this.#ownChat(person.userId, chatId);
      const parsed = ratedSchema.safeParse({ messageId, rating });
      if (!parsed.success) {
        throw agentErrors.create("agent.invalid_request");
      }
      await chatSession(this.#env, ref).rate(
        person.userId,
        parsed.data.messageId,
        parsed.data.rating,
        actorOf(person)
      );
    });
  }

  /**
   * Deletes the chat once its agent isn't working on it: gone from the
   * person's surfaces at once, taking no question, while its object
   * finishes every step by itself (`deleteChat`), the writes it holds
   * rejected among them, so none is left that nobody can decide.
   */
  async delete(chatId: string): Promise<void> {
    await withPerson(this.#check, async (person) => {
      await this.#chatsOf(person.userId).deleteChat(
        await this.#idOf(chatId),
        person.userId,
        await personOf(this.#env, person),
        actorOf(person)
      );
    });
  }

  /**
   * Reads the file's text (files.ts), outside the chat's object, or
   * takes it whole when its bytes are a picture, then attaches it to the
   * person's chat in its own object: a record begun there, the bytes
   * stored in the bucket under it, then checked there and ready, audited.
   * With `key`, a repeat answers the file the first call attached. With
   * `start`, for the question that starts the chat, the chat is made
   * first (`#start`), as `send` makes it.
   */
  async attachFile(
    chatId: string,
    file: ChatFileInput,
    key?: string,
    start?: ChatStart
  ): Promise<ChatFile> {
    return await this.#starting(
      chatId,
      start,
      async (made) =>
        await withPerson(this.#check, async (person) => {
          const id =
            start === undefined ? await this.#idOf(chatId) : chatIdOf(chatId);
          const keyed = requestKeySchema.optional().safeParse(key);
          const starts = chatStartSchema.optional().safeParse(start);
          if (!keyed.success || !starts.success) {
            throw agentErrors.create("agent.invalid_request");
          }
          if (starts.data !== undefined) {
            await this.#start(person, id, starts.data);
            made();
          }
          // A first attachment is itself starting the chat. The ID above
          // is ready, so do not wait for this call to finish via #idOf.
          await this.#chatsOf(person.userId).requireChat(id, person.userId);
          const ref = refOf(person.userId, id);
          const chat = chatSession(this.#env, ref);
          // A repeat is answered before its bytes are read again: a page
          // sends one when the connection broke before it heard the first.
          const repeated =
            keyed.data === undefined
              ? undefined
              : await chat.attachedWith(person.userId, keyed.data);
          if (repeated !== undefined) {
            return repeated;
          }
          const read =
            readChatPicture(file) ?? (await extractChatFile(this.#env, file));
          const bytes =
            "picture" in read
              ? read.picture
              : new TextEncoder().encode(read.text);
          const sha256 = await sha256HexOfBytes(bytes);
          const begun = await chat.beginFile(
            person.userId,
            {
              name: read.name,
              type: read.type,
              bytes: read.bytes,
              storedBytes: bytes.byteLength,
              sha256,
            },
            keyed.data
          );
          if (begun.ready !== undefined) {
            return begun.ready;
          }
          await putChatFile(this.#env, ref, begun.id, bytes, sha256);
          try {
            return await chat.fileStored(
              person.userId,
              begun.id,
              actorOf(person)
            );
          } catch (error) {
            // The chat or the file went meanwhile (removed while this put of
            // a second attach under its key was on its way), its bytes
            // deleted maybe before these landed: this put is the last, so
            // they go after it.
            const code = agentErrors.codeOf(error);
            if (
              code === "agent.chat_not_found" ||
              code === "agent.file_not_found"
            ) {
              await deleteChatFile(this.#env, ref, begun.id);
            }
            throw error;
          }
        })
    );
  }

  async removeFile(chatId: string, fileId: string): Promise<void> {
    await withPerson(this.#check, async (person) => {
      if (typeof fileId !== "string") {
        throw agentErrors.create("agent.file_not_found");
      }
      await chatSession(
        this.#env,
        await this.#ownChat(person.userId, chatId)
      ).removeFile(person.userId, fileId, actorOf(person));
    });
  }

  /**
   * Asks in the person's chat; one that starts its chat (`ChatQuestion.start`)
   * makes it first (`#start`), in the same call, so a new chat costs the
   * page no call of its own before its question goes.
   */
  async send(chatId: string, question: ChatQuestion): Promise<void> {
    await this.#starting(
      chatId,
      // Whether it starts a chat is read before anything is checked, so
      // a call that came after it waits for it whatever it turns out.
      typeof question === "object" && question !== null
        ? Reflect.get(question, "start")
        : undefined,
      async (made) => {
        await withPerson(this.#check, async (person) => {
          // Its strings and effort only: whatever else the page passed goes
          // no further.
          const parsed = askedSchema().safeParse(question);
          if (!parsed.success) {
            throw agentErrors.create("agent.invalid_question");
          }
          const {
            about: named,
            mentions: picked,
            key,
            start,
            ...asked
          } = parsed.data;
          const id =
            start === undefined ? await this.#idOf(chatId) : chatIdOf(chatId);
          const chats = this.#chatsOf(person.userId);
          let checked: ChatAbout | undefined;
          if (start !== undefined) {
            const found = await this.#start(person, id, {
              ...start,
              ...(named?.kind === "teammate" ? { about: named } : {}),
            });
            checked = named?.kind === "teammate" ? found : undefined;
            // Made: its page may follow it now, while its question is set up.
            made();
          }
          // A repeat is answered before anything it names is looked up: what
          // the first call found may be gone since, and that refuses only a
          // new question.
          if (
            key !== undefined &&
            (await chats.sentBefore(id, person.userId, key))
          ) {
            return;
          }
          const [about, mentions] = await Promise.all([
            checked ??
              (named === undefined ? undefined : this.#aboutOf(person, named)),
            picked === undefined || picked.length === 0
              ? undefined
              : mentionsOf(this.#env, person, id, picked),
          ]);
          await chats.send(
            id,
            person.userId,
            {
              ...asked,
              ...(about === undefined ? {} : { about }),
              ...(mentions === undefined ? {} : { mentions }),
            },
            key
          );
        });
      }
    );
  }

  /**
   * Build it (`ChatsApi.build`): makes what the chat's plan lists, each
   * through the same paths as anywhere (`createApp`, or
   * `createFromBlueprint` for an App part that names one,
   * `createWorkflowResource`), under the ID the chat keeps for it, then
   * asks the chat's agent to build them, in the person's words, told what
   * was made. Each is kept in the chat the moment it is made
   * (`ChatSession.partMade`): a chat started to make one of its kind is
   * about it from then on, any other stays about what it was. A plan whose
   * connections aren't all there yet makes nothing and stays to build once
   * they are: nothing is promised and then left out. What the first make
   * refuses (the person's role) leaves the plan as it was. A later failure
   * (the next make, or the turn not starting) leaves what was made, as any
   * App or workflow stays until a person removes it: while another turn
   * runs, which never takes it, it is refused (`agent.busy`) and the plan
   * stays to build; else the chat keeps Build it with what was made, and why it stopped (`ChatSession.keepBuilt`), and
   * what was made is answered. The same Build it again then goes on with
   * what it made, until the agent has it (`planBuilt`).
   */
  async build(chatId: string, build: ChatBuild): Promise<ChatBuilt> {
    return await withPerson(this.#check, async (person) => {
      requireBuilder(person);
      const id = await this.#idOf(chatId);
      const parsed = buildSchema().safeParse(build);
      if (!parsed.success) {
        throw agentErrors.create("agent.invalid_request");
      }
      const { plan: callId, ...asked } = parsed.data;
      const chats = this.#chatsOf(person.userId);
      const session = chatSession(this.#env, refOf(person.userId, id));
      const { make } = await chats.chatSummary(id, person.userId);
      if (make?.kind === "agent") {
        throw agentErrors.create("agent.invalid_request");
      }
      const { plan, needs, parts } = await session.takePlan(
        person.userId,
        callId
      );
      await this.#requireNeeds(person, needs);
      const made: ChatBuilt = {};
      let failure: unknown;
      try {
        // The App first, which a workflow of the plan may be bound in.
        for (const kind of ["app", "workflow"] as const) {
          const planned = plan.parts.find((part) => part.kind === kind);
          const part = parts.find((each) => each.kind === kind);
          if (planned === undefined || part === undefined) {
            continue;
          }
          // oxlint-disable-next-line no-await-in-loop -- one after the other, the App first
          const name = await this.#makePart(person, planned, part);
          // Known as made at once: what fails after it leaves it made.
          made[kind] = { id: part.id, name };
          if (part.name === null) {
            // oxlint-disable-next-line no-await-in-loop -- as above
            await callObject(async () => {
              await session.partMade(
                person.userId,
                { kind, id: part.id },
                { name, callId, makes: make?.kind === kind }
              );
            });
          }
        }
      } catch (error) {
        if (made.app === undefined && made.workflow === undefined) {
          throw error;
        }
        failure = error;
      }
      const built = { plan: callId, ...made };
      if (failure === undefined) {
        try {
          // The same question however often it is sent: asked once.
          await chats.send(
            id,
            person.userId,
            { ...asked, built },
            `build:${id}:${callId}`
          );
          await session.planBuilt(person.userId, callId);
          return made;
        } catch (error) {
          failure = error;
        }
      }
      await session.keepBuilt(person.userId, {
        text: asked.text,
        built,
        stopped: stopReason(id, failure),
      });
      return made;
    });
  }

  /** Makes part `planned` of a plan, once, as `part` keeps it (`partOf`): its name. */
  async #makePart(
    person: Identity,
    planned: ChatPlan["parts"][number],
    part: MadePart
  ): Promise<string> {
    const { name, does } = planned;
    if (planned.kind === "app") {
      const { blueprint } = planned;
      const named = { name, description: does };
      const { name: called } = await partOf(
        part,
        async () => await editableApp(this.#env, person, part.id),
        async () => {
          if (blueprint === undefined) {
            return await createApp(
              this.#env,
              person,
              named,
              undefined,
              part.id
            );
          }
          const { app } = await createFromBlueprint(
            this.#env,
            person,
            blueprint,
            named,
            undefined,
            part.id
          );
          return app;
        }
      );
      return called;
    }
    // Called what the plan named it, where that is a title; a name that
    // isn't one leaves it by its own name.
    const title = workflowTitleSchema.safeParse(name);
    await partOf(
      part,
      async () => {
        await requireWorkflowRole(this.#env, person, part.id, "builder");
      },
      async () => {
        await createWorkflowResource(
          this.#env,
          person,
          workflowNameOf(name, part.id),
          title.success ? title.data : undefined,
          undefined,
          part.id
        );
      }
    );
    return name;
  }

  /**
   * Refuses a plan while an app it `needs` is one an admin hid since
   * (`connect.not_offered`: connecting it wouldn't help), or has none of
   * the person's active connections, shared or their own.
   */
  async #requireNeeds(
    person: Identity,
    needs: readonly ChatPlanNeed[]
  ): Promise<void> {
    const asked = await personOf(this.#env, person);
    const [hidden, listed] = await Promise.all([
      hiddenEntries(this.#env),
      this.#env.CONNECT.listConnections(asked),
    ]);
    if (
      needs.some((need) => hidden.has(entryKey(need.source, need.provider)))
    ) {
      throw connectErrors.create("connect.not_offered");
    }
    if (unmetNeeds(needs, listed).length > 0) {
      throw agentErrors.create("agent.plan_needs_connection");
    }
  }

  /** The person's own writable chat, once any start in progress finishes. */
  async #ownChat(userId: string, chatId: unknown): Promise<ChatRef> {
    return {
      workspaceId: personalWorkspaceId(userId),
      chatId: await this.#chatsOf(userId).requireChat(
        await this.#idOf(chatId),
        userId
      ),
    };
  }

  async submitSecret(
    chatId: string,
    callId: string,
    target: string,
    values: Record<string, string>
  ): Promise<Record<string, string>> {
    return await withPerson(this.#check, async (person) => {
      const ref = await this.#ownChat(person.userId, chatId);
      const session = chatSession(this.#env, ref);
      const taken = await session.takeSecretRequest(
        person.userId,
        callId,
        target,
        "saved"
      );
      let { pending } = taken;
      if (taken.id !== undefined) {
        const binding = {
          userId: person.userId,
          chatId: ref.chatId,
          callId,
          target,
        };
        let saved;
        try {
          saved = await this.#env.CONNECT.sealChatSecret({
            ...binding,
            staff: person.staff,
            fields: taken.fields,
            values,
          });
        } catch {
          try {
            saved = await this.#env.CONNECT.sealedChatSecret(binding);
          } catch {
            // A lost seal reply is safe to retry. Connect admits one seal per call.
            await session.releaseSecret(person.userId, callId);
            throw agentErrors.create("agent.secret_failed");
          }
          if (!saved) {
            await session.releaseSecret(person.userId, callId);
            if (!sealChatSecretSchema.shape.values.safeParse(values).success) {
              throw agentErrors.create(
                taken.fields.length === 1 && taken.fields[0]?.name === "key"
                  ? "agent.secret_key_invalid"
                  : "agent.secret_login_invalid"
              );
            }
            throw agentErrors.create("agent.secret_failed");
          }
        }
        pending = await session.stageSecret(
          person.userId,
          callId,
          taken.id,
          saved
        );
      }
      if (pending?.answer.status !== "saved") {
        throw agentErrors.create("agent.secret_not_found");
      }
      await this.#chatsOf(person.userId).send(
        ref.chatId,
        person.userId,
        { text: JSON.stringify(pending.answer) },
        pending.key
      );
      await session.settleSecret(person.userId, callId, pending.key);
      return pending.answer.masks;
    });
  }

  async declineSecret(
    chatId: string,
    callId: string,
    target: string
  ): Promise<void> {
    await withPerson(this.#check, async (person) => {
      const ref = await this.#ownChat(person.userId, chatId);
      const session = chatSession(this.#env, ref);
      const { pending } = await session.takeSecretRequest(
        person.userId,
        callId,
        target,
        "declined"
      );
      if (pending?.answer.status !== "declined") {
        throw agentErrors.create("agent.secret_not_found");
      }
      await this.#chatsOf(person.userId).send(
        ref.chatId,
        person.userId,
        { text: JSON.stringify(pending.answer) },
        pending.key
      );
      await session.settleSecret(person.userId, callId, pending.key);
    });
  }

  async grantConnection(chatId: string, id: string): Promise<void> {
    await withPerson(this.#check, async (person) => {
      await decideInChat(
        this.#env,
        person,
        await this.#ownChat(person.userId, chatId),
        id,
        "granted"
      );
    });
  }

  async declineConnection(chatId: string, id: string): Promise<void> {
    await withPerson(this.#check, async (person) => {
      await decideInChat(
        this.#env,
        person,
        await this.#ownChat(person.userId, chatId),
        id,
        "denied"
      );
    });
  }

  // Grasp's own chats' held App calls alone: a chat app's are shown and
  // decided on its card there (channels/held.ts), and its conversation is
  // no chat here (GRA-1919).
  async confirmHeldCall(
    chatId: string,
    id: string,
    requestHash: string
  ): Promise<void> {
    await withPerson(this.#check, async (person) => {
      await this.#ownChat(person.userId, chatId);
      await confirmHeldAppCall(
        this.#env,
        person,
        { chatId, via: "web" },
        id,
        requestHash
      );
    });
  }

  async declineHeldCall(chatId: string, id: string): Promise<void> {
    await withPerson(this.#check, async (person) => {
      await this.#ownChat(person.userId, chatId);
      await declineHeldAppCall(this.#env, person, { chatId, via: "web" }, id);
    });
  }

  async continueTurn(
    chatId: string,
    model: Pick<ChatQuestion, "model" | "effort" | "credential">
  ): Promise<void> {
    await withPerson(this.#check, async (person) => {
      // Its model, effort and explicit payer only: whatever else the page
      // passed goes no further.
      const parsed = continuedSchema().safeParse(model);
      if (!parsed.success) {
        throw agentErrors.create("agent.invalid_request");
      }
      await this.#chatsOf(person.userId).continueTurn(
        await this.#idOf(chatId),
        person.userId,
        parsed.data
      );
    });
  }

  async askAgain(
    chatId: string,
    model: Pick<ChatQuestion, "model" | "effort" | "credential">
  ): Promise<void> {
    await withPerson(this.#check, async (person) => {
      const parsed = continuedSchema().safeParse(model);
      if (!parsed.success) {
        throw agentErrors.create("agent.invalid_request");
      }
      await this.#chatsOf(person.userId).askAgain(
        await this.#idOf(chatId),
        person.userId,
        parsed.data
      );
    });
  }

  async setMode(chatId: string, mode: ChatMode): Promise<void> {
    await withPerson(this.#check, async ({ userId }) => {
      const parsed = modeSchema.safeParse(mode);
      if (!parsed.success) {
        throw agentErrors.create("agent.invalid_request");
      }
      await chatSession(this.#env, await this.#ownChat(userId, chatId)).setMode(
        userId,
        parsed.data
      );
    });
  }

  async approvePlan(chatId: string, approval: ChatPlanApproval): Promise<void> {
    await withPerson(this.#check, async (person) => {
      const parsed = approvalSchema().safeParse(approval);
      if (!parsed.success) {
        throw agentErrors.create("agent.invalid_request");
      }
      await chatSession(
        this.#env,
        await this.#ownChat(person.userId, chatId)
      ).approvePlan(person.userId, parsed.data, actorOf(person));
    });
  }

  async sendNow(chatId: string): Promise<void> {
    await withPerson(this.#check, async ({ userId }) => {
      await chatSession(this.#env, await this.#ownChat(userId, chatId)).sendNow(
        userId
      );
    });
  }

  async decideWebSearch(
    chatId: string,
    id: string,
    approve: boolean
  ): Promise<void> {
    await withPerson(this.#check, async ({ userId }) => {
      if (!z.uuid().safeParse(id).success || typeof approve !== "boolean") {
        throw agentErrors.create("agent.invalid_request");
      }
      const chat = await this.#ownChat(userId, chatId);
      await chatSession(this.#env, chat).decideWebSearch(userId, id, approve);
    });
  }

  async decideRoutine(
    chatId: string,
    id: string,
    approve: boolean,
    timeZone: string
  ): Promise<void> {
    await withPerson(this.#check, async (person) => {
      const said = routineDecisionSchema.safeParse({ id, approve, timeZone });
      if (!said.success) {
        throw agentErrors.create("agent.invalid_request");
      }
      const chat = await this.#ownChat(person.userId, chatId);
      await chatSession(this.#env, chat).decideRoutine(
        person,
        id,
        approve,
        timeZone
      );
    });
  }

  async makeSoul(chatId: string, yes: SoulYes): Promise<SoulMade> {
    return await withPerson(this.#check, async (person) => {
      const said = soulYesSchema.safeParse(yes);
      if (!said.success) {
        throw agentErrors.create("agent.invalid_request");
      }
      await requireSoulMaker(this.#env, person);
      const chat = await this.#ownChat(person.userId, chatId);
      // Safe to ask again: one message makes one Soul.
      return await callObject(
        async () =>
          await chatSession(this.#env, chat).makeSoul(person, said.data)
      );
    });
  }

  // The chat's card decides a write it waits on exactly as the Inbox
  // does: with connect, which takes it once whoever decides it, and tells
  // the chat (connections/held-actions/pending-actions.ts `tellChat`).
  async decide(
    chatId: string,
    decisions: ChatHeldDecision[]
  ): Promise<ChatHeldAnswer> {
    return await withPerson(this.#check, async (person) => {
      const parsed = z
        .array(chatHeldDecisionSchema)
        .min(1)
        .max(heldDecisionsMax)
        .safeParse(decisions);
      if (!parsed.success) {
        throw agentErrors.create("agent.invalid_request");
      }
      // Only the person's own chat, and in it only what it holds: never
      // another chat's write, an App's, or one through a chat being deleted.
      const chat = await this.#ownChat(person.userId, chatId);
      const decided: ChatHeldDecided[] = [];
      for (const decision of parsed.data) {
        // oxlint-disable-next-line no-await-in-loop -- one after another, as pressed
        const one = await decidedWithConnect(this.#env, person, chat, decision);
        decided.push(one);
      }
      // Asked after should connect's word to the chat have been lost. What
      // connect carried out stands should the ask fail: the chat asks
      // again as it opens and as its person writes, and a read shows it;
      // the page then has no change to read it from (`at` null).
      let at: number | null = null;
      try {
        at = await chatSession(this.#env, chat).heldAt(person.userId);
      } catch (error) {
        log.warn("chat.held_unhealed", {
          chatId: chat.chatId,
          ...errorFields(error),
        });
      }
      return { decided, at };
    });
  }

  async cancel(chatId: string): Promise<boolean> {
    return await withPerson(
      this.#check,
      async ({ userId }) =>
        await chatSession(
          this.#env,
          refOf(userId, await this.#idOf(chatId))
        ).cancel(userId)
    );
  }

  /**
   * Follows the person's own chat for the page: its first page (or what
   * came after `after`, the last message the page has) and the chat as it
   * is now, then what changes, over a socket to the chat's own object
   * that hibernates with it (sockets.ts, rpc/upstream.ts), followed again
   * from where the page got to. One of the connection's few watches.
   */
  async watch(
    chatId: string,
    after: number | null,
    onUpdate: (update: ChatUpdate) => void
  ): Promise<Subscription> {
    return await withPerson(this.#check, async ({ userId }) => {
      // A chat this connection is starting is followed once it is made,
      // not once its first question is in pi (`#made`): its page sees the
      // question set up and answered from the start.
      await this.#made(chatId);
      const id = chatIdOf(chatId);
      const since = watchAfterSchema.safeParse(after);
      if (!since.success) {
        throw agentErrors.create("agent.invalid_request");
      }
      // Where the page got to: followed again from there.
      let from = since.data;
      return await this.#follows.follow(onUpdate, {
        stillOpen: this.#stillOpen,
        refusals,
        open: async () => {
          const query = new URLSearchParams({
            person: userId,
            after: from === null ? "" : String(from),
          });
          // From the start, it opens where the person stopped reading,
          // which their own object keeps.
          if (from === null) {
            const seen = await this.#chatsOf(userId).readUpTo(id, userId);
            query.set("seen", seen === null ? "" : String(seen));
          }
          // Only the signed-in person's own chat: its object is named
          // after them, and checks the chat is theirs.
          return await chatSession(this.#env, refOf(userId, id)).fetch(
            `https://chat/watch?${query.toString()}`,
            { headers: { Upgrade: "websocket" } }
          );
        },
        parse: (frame) => chatUpdateSchema.parse(frame),
        delivered: (update) => {
          from = lastMessageOf(update) ?? from;
        },
        maxQueued: maxQueuedChat,
        logged: { purpose: "chat", chatId: id },
      });
    });
  }

  /**
   * A page of the person's own chat before message `before`
   * (`ChatSession.history`), as its watch shows them: only theirs, in the
   * chat's own object, as every read of a chat.
   */
  async history(chatId: string, before: number): Promise<ChatHistoryPage> {
    return await withPerson(
      this.#check,
      async ({ userId }) =>
        await chatSession(
          this.#env,
          refOf(userId, await this.#idOf(chatId))
        ).history(userId, before)
    );
  }

  /**
   * Follows the person's list of chats for the page: its first page, then
   * each change in it, over a socket to their object that hibernates
   * with it (rpc/person-connections.ts, rpc/upstream.ts). Each push is checked
   * against the connection's session before it reaches the page; one of
   * the connection's few watches.
   */
  async watchList(
    onUpdate: (update: ChatListUpdate) => void
  ): Promise<Subscription> {
    return await withPerson(
      this.#check,
      async ({ userId }) =>
        await this.#follows.follow(onUpdate, {
          stillOpen: this.#stillOpen,
          refusals,
          // Only the signed-in person's own object, and only their list in it.
          open: async () =>
            await this.#chatsOf(userId).fetch("https://person/list", {
              headers: { Upgrade: "websocket" },
            }),
          parse: (frame) => listUpdateSchema.parse(frame),
          maxQueued: maxQueuedList,
          logged: { purpose: "chat list" },
        })
    );
  }
}
