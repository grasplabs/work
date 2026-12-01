import type { Message } from "@earendil-works/pi-ai";
import { agentErrors } from "@grasp-os/shared/agent";
import type { AuditActor } from "@grasp-os/shared/audit";
import { isChatPictureType, seedTitleOf } from "@grasp-os/shared/chat";
import type {
  ChatChannel,
  ChatFile,
  ChatMessage,
  ChatPictureType,
  ChatPlan,
  ChatSearchSnippet,
  ChatRating,
  ChatStopped,
  ChatToolEvent,
} from "@grasp-os/shared/chat";
import { errorFields, log } from "@grasp-os/shared/log";
import { DurableObject } from "cloudflare:workers";
import { drizzle } from "drizzle-orm/durable-sqlite";
import { z } from "zod";

import { AgentConversation } from "./agent-conversation.ts";
import type { ConversationSurface, TurnOver } from "./agent-conversation.ts";
import type { AgentScope } from "./agent-scope.ts";
import { builtNoteText } from "./agent.ts";
import type { QuestionBuilt } from "./agent.ts";
import { channelText, turnCheckOf } from "./channels/stephen-rules.ts";
import type { TurnCheck } from "./channels/stephen-rules.ts";
import { outputOf } from "./chat-code-runs.ts";
import { ChatFileRecords } from "./chat-file-records.ts";
import type { FileCard } from "./chat-file-records.ts";
import {
  deleteChatFile,
  eraseChatFiles,
  readChatFile,
  storedAs,
} from "./chat-file-store.ts";
import type { QueuedQuestion } from "./chat-harness.ts";
import { savedOf, withFiles } from "./chat-messages.ts";
import { ChatReplies } from "./chat-replies.ts";
import type { ChannelReply } from "./chat-replies.ts";
import { saidOf, snippetOf } from "./chat-search.ts";
import {
  acceptChatWatcher,
  chatFollowers,
  chatFollowersAt,
  endChatWatches,
  pushChatUpdates,
} from "./chat-sockets.ts";
import { ChatTakenCalls, takenSchemas } from "./chat-taken-calls.ts";
import type { Taken, TakenTool } from "./chat-taken-calls.ts";
import type { ToolCall } from "./chat-tool-events.ts";
import { turnToldSchema } from "./chat-transcript.ts";
import type { TurnTold } from "./chat-transcript.ts";
import {
  answerOf,
  askerOf,
  liveTurnOf,
  mayTakeTurn,
  proposedTitle,
  questionSchema,
  stopReason,
  turnStopError,
} from "./chat-turn.ts";
import type {
  Answer,
  LiveTurn,
  Question,
  QueuedAs,
  TurnAsker,
  TurnChat,
  TurnListed,
} from "./chat-turn.ts";
import { ChatUpdates } from "./chat-updates.ts";
import type { ChatState } from "./chat-updates.ts";
import { withOwnChat, workspace } from "./durable-objects.ts";
import { watcherHandlers } from "./socket-watchers.ts";
import { retireUnseen } from "./unseen-memories.ts";

// One chat's agent: the object that runs its turns on pi-durable
// (chat-harness.ts), named by its Workspace and chat (`chatSession` in
// durable-objects.ts), in the EU. Its storage is the chat's transcript as
// the model reads it, so deleting the chat deletes it whole (`erase`).
// Each chat its own object, as pi-durable's tables take room of their own:
// a Workspace with hundreds of chats isn't made to load them all, and one
// chat's turn never waits on another's. It is the chat's one host
// (`ChatHost`): pi's storage on the object's SQLite, pi's wake on its
// alarm, as pi's README keeps a Durable Object's, and its `waitUntil`.
// What it runs and keeps of its agent is the conversation's
// (agent-conversation.ts); what is here is how the chat is shown and
// reached: its files, its followers, its list, Build it.

/** How a page's key for an attached file is kept: the file it attached, and when. */
const attachKeyPrefix = "attach:";
const attachedSchema = z.strictObject({ fileId: z.string(), at: z.int() });

/** How long a page's key for a file holds: a repeat comes within seconds. */
const attachKeyMs = 24 * 60 * 60 * 1000;

/**
 * The last message the chat's person's list was told of, what it said
 * with it (`#tellList`), when the alarm tells it again, and how many
 * tries failed in a row.
 */
const listedKey = "listedThrough";
const listRetryKey = "listRetryAt";

/** What the list was last told of the chat's turn (`#turnTold`), as JSON. */
const turnToldKey = "turnTold";

/**
 * The title the small model proposed for the chat (`#nameChat`), with the
 * seed it replaces, until its list is told it (`#tellListNow`).
 */
const titledKey = "titled";

const listTriesKey = "listTries";

/** The first pause before the list is told again, doubling, and the longest. */
const listRetryMs = 500;
const listRetryMostMs = 5 * 60 * 1000;

/** The pause before try `tries` of what failed in a row (the list, a reply). */
const retryPauseOf = (tries: number): number =>
  Math.min(listRetryMs * 2 ** (tries - 1), listRetryMostMs);

/**
 * A message's position as a watch names it in its socket's address: a
 * message ID, or none (an empty or missing value).
 */
const watchPositionSchema = z.preprocess(
  (value) => (value === null || value === "" ? null : Number(value)),
  z.int().nonnegative().nullable()
);

/** How often a chat's followers are sent what changed at most, after the first change goes at once. */
const followFlushMs = 50;

/**
 * Most of a follow's first frame the calls of the chat's code take, in
 * characters of JSON (each a few hundred: no content, chat.ts
 * `ChatToolEvent`): the newest kept, as they go with the steps a page
 * shows first. Past it, a step of the chat's earliest shows no calls.
 */
const toolFrameChars = 1024 * 1024;

/** Of `events`, oldest first, the newest that fit `toolFrameChars`. */
const toolsShown = (events: readonly ChatToolEvent[]): ChatToolEvent[] => {
  const kept: ChatToolEvent[] = [];
  let total = 0;
  for (const event of events.toReversed()) {
    total += JSON.stringify(event).length;
    if (total > toolFrameChars) {
      break;
    }
    kept.push(event);
  }
  return kept.toReversed();
};

/**
 * What the asker of a turn that ended as `end` is handed (`ask`): its
 * answer, labelled, with the calls its code made, as its chat's object
 * kept them for it.
 */
const handedOf = (
  { end, channel }: TurnOver,
  via: ChatChannel
): { answer: Answer; calls: ToolCall[] } => ({
  answer: answerOf(end, via, channel),
  calls: end.calls,
});

export class ChatSession extends DurableObject<Env> {
  readonly #db = drizzle(this.ctx.storage);

  /**
   * The object's env for everything it does, its turns above all: its own
   * chat answered by the object itself, never through a stub back into it
   * (`withOwnChat`).
   */
  readonly #env = withOwnChat(this.env, this.ctx.id.name ?? "", this);

  /** The records of the chat's files (chat-file-records.ts). */
  readonly #files = new ChatFileRecords(this.#db);

  /** How the chat is shown and reached, around its agent (`ConversationSurface`). */
  readonly #surface: ConversationSurface = {
    changed: () => {
      this.#watchChanged();
    },
    tellList: async () => {
      this.#tellList();
      await this.#listing;
    },
    kept: () => {
      this.#tellList();
      this.#watchChanged();
    },
    settled: () => {
      this.#postReply();
    },
    parked: (step) => {
      this.#parked(step);
    },
    said: (said) => {
      for (const message of said) {
        this.#saved(message);
      }
    },
    carried: (messageId, fileIds) => {
      this.#files.carry(messageId, fileIds);
    },
    picture: async (fileId, maxBytes) => await this.#picture(fileId, maxBytes),
    admitQuestion: async (personId, fileIds) =>
      await this.#admitQuestion(personId, fileIds),
    toolShown: (event) => {
      this.#toolShown(event);
    },
    resend: (ids) => {
      this.#resendReplaced(ids);
    },
    read: (check) => {
      this.#replies.read(check);
    },
    // A chat app's turn before it ended, though its end was never told
    // (`ChatHost.show`): what it ended in is what the chat holds now.
    turnClaimed: () => {
      this.#postReply();
    },
    turnStarted: (text, listed, scope, via) => {
      if (via === "web") {
        this.#nameChat(text, listed.title, scope);
      }
    },
    keepReply: (turnId, reply, waited) => {
      this.#keepReply(turnId, reply, waited);
    },
    choresAt: () => {
      const times = [this.#listRetryAt(), this.#replies.nextRetry()].filter(
        (at) => at !== undefined
      );
      return times.length === 0 ? undefined : Math.min(...times);
    },
    chores: async () => {
      const listRetry = this.#listRetryAt();
      if (listRetry !== undefined && listRetry <= Date.now()) {
        await this.#tellListNow();
      }
      for (const { turnId, step } of this.#replies.due(Date.now())) {
        // oxlint-disable-next-line no-await-in-loop -- one post after another
        await this.#post({ turnId, step });
      }
    },
    erasing: async () => {
      // The memories a chat app's turn saved after its step waited, kept for
      // notices nobody will post now (`#saved`): retired, as unseen.
      const { facts } = this.#conversation.transcript;
      if (facts !== undefined) {
        await retireUnseen(
          this.#env,
          facts.personId,
          "no_asker",
          this.#replies.remembered().map(({ memory }) => memory)
        );
      }
      await eraseChatFiles(this.#env, this.#conversation.ref());
    },
    ended: () => {
      endChatWatches(this.ctx);
    },
  };

  /** The chat's agent and what it keeps (agent-conversation.ts). */
  readonly #conversation = new AgentConversation(
    this.ctx,
    this.#env,
    this.#surface
  );

  /** Each `ask` this object answers now, by its turn's ID (`ask`). */
  readonly #asking = new Map<
    string,
    Promise<{ answer: Answer; calls: ToolCall[] }>
  >();

  /**
   * Each follower's next update, by its socket, as far as this object
   * followed it since it woke: one it lost track of is sent whole again.
   */
  readonly #follows = new WeakMap<WebSocket, ChatUpdates>();

  /** While set, what changed waits for it, then goes at once (`#watchChanged`). */
  #flushTimer: ReturnType<typeof setTimeout> | undefined;

  /** Whether something changed while the flush timer ran. */
  #flushAgain = false;

  /** The list's last call (`#tellList`), which the next waits for. */
  #listing: Promise<void> | undefined;

  /** The calls a press took: Build it, Make it, Change it (chat-taken-calls.ts). */
  readonly #taken = new ChatTakenCalls(
    this.ctx.storage.kv,
    this.#conversation.transcript
  );

  /** Where a chat app's turn that waited posts what it says (chat-replies.ts). */
  readonly #replies = new ChatReplies(
    this.ctx.storage.kv,
    this.#conversation.transcript
  );

  /**
   * Begins attaching a file to `personId`'s own chat: a pending record of
   * `card`, by a new ID, which its bytes are stored under next
   * (chat-file-store.ts), then `fileStored`. With the page's `key`, a
   * repeat within a day answers the same file: `ready` when it was
   * finished. A repeat whose file isn't that one (another name, type,
   * size or checksum) is refused (`agent.invalid_request`), so its bytes
   * never land under that file. Refused past the chat's most files, and
   * once its storage holds its most (`#requireRoom`). A pending file
   * past its day goes first, its bytes with it.
   */
  async beginFile(
    personId: string,
    card: FileCard,
    key?: string
  ): Promise<{ id: string; ready?: ChatFile }> {
    await this.#conversation.ownChat(personId);
    const now = Date.now();
    const stale = this.#files.sweepable(now);
    for (const id of stale) {
      // oxlint-disable-next-line no-await-in-loop -- few, and rare
      await deleteChatFile(this.#env, this.#conversation.ref(), id);
    }
    this.#conversation.stillHere();
    this.#files.drop(stale);
    // No await from here on: of two calls with one key, one begins the file.
    const kept = key === undefined ? undefined : this.#attachedWith(key, now);
    if (kept !== undefined) {
      const record = this.#files.get(kept);
      if (
        record === undefined ||
        record.name !== card.name ||
        record.type !== card.type ||
        record.bytes !== card.bytes ||
        record.storedBytes !== card.storedBytes ||
        record.sha256 !== card.sha256
      ) {
        throw agentErrors.create("agent.invalid_request");
      }
      const ready = this.#files.card(kept);
      return ready === undefined ? { id: kept } : { id: kept, ready };
    }
    this.#conversation.requireRoom();
    return this.ctx.storage.transactionSync(() => {
      const id = this.#files.begin(card, now);
      if (id === undefined) {
        throw agentErrors.create("agent.too_many_files");
      }
      if (key !== undefined) {
        this.ctx.storage.kv.put(`${attachKeyPrefix}${key}`, {
          fileId: id,
          at: now,
        });
      }
      return { id };
    });
  }

  /**
   * The file `personId`'s chat began attaching with the page's `key`
   * within a day, once it is ready: what a repeat of the attach answers,
   * asked before its bytes are read again (chats-rpc.ts).
   */
  async attachedWith(
    personId: string,
    key: string
  ): Promise<ChatFile | undefined> {
    await this.#conversation.ownChat(personId);
    const kept = this.#attachedWith(key, Date.now());
    return kept === undefined ? undefined : this.#files.card(kept);
  }

  /** The ID of the file begun with `key` within a day, if the chat still has it. */
  #attachedWith(key: string, now: number): string | undefined {
    const before = attachedSchema.safeParse(
      this.ctx.storage.kv.get(`${attachKeyPrefix}${key}`)
    );
    return before.success &&
      now - before.data.at < attachKeyMs &&
      (this.#files.get(before.data.fileId)?.state ?? "removed") !== "removed"
      ? before.data.fileId
      : undefined;
  }

  /**
   * Admits a question of `personId`'s chat before anything of it is kept:
   * refused once the chat holds its most (`#requireRoom`); else the files
   * it names, as it carries them, each ready and carried by no question
   * yet in their own chat in Grasp, else refused with
   * `agent.file_not_found`.
   */
  async #admitQuestion(
    personId: string,
    fileIds: readonly string[]
  ): Promise<{ id: string; type: string }[]> {
    this.#conversation.requireRoom();
    if (fileIds.length === 0) {
      return [];
    }
    await this.#conversation.ownChat(personId);
    return this.#files.unsent(fileIds);
  }

  /**
   * Finishes attaching file `fileId` once its bytes are stored: checked
   * against its record, then ready, audited as `by`'s with its ID, type
   * and size, never its name or what it holds. Its card.
   */
  async fileStored(
    personId: string,
    fileId: string,
    by: AuditActor
  ): Promise<ChatFile> {
    await this.#conversation.ownChat(personId);
    const kept = this.#files.get(fileId);
    if (kept === undefined) {
      throw agentErrors.create("agent.file_not_found");
    }
    // Checked again for one ready already: its bytes are answered only as
    // its record names them.
    if (
      !(await storedAs(this.#env, this.#conversation.ref(), fileId, {
        bytes: kept.storedBytes,
        sha256: kept.sha256,
      }))
    ) {
      throw agentErrors.create("agent.file_not_found");
    }
    this.#conversation.stillHere();
    // Audited only by the call that made it ready: one removed meanwhile
    // was never attached, and one a call made ready meanwhile is that
    // call's.
    const { card, attached } = this.ctx.storage.transactionSync(() => {
      const ready = this.#files.ready(fileId);
      if (ready === undefined) {
        return { card: this.#files.card(fileId), attached: false };
      }
      this.#conversation.outbox(by, "chat.file_attached", {
        file: fileId,
        type: kept.type,
        bytes: kept.bytes,
      });
      return { card: ready, attached: true };
    });
    if (attached) {
      this.#conversation.deliverAudit();
    }
    if (card === undefined) {
      throw agentErrors.create("agent.file_not_found");
    }
    return card;
  }

  /**
   * Removes a file `personId` attached that no question carried yet,
   * audited as `by`'s with its ID: marked removed first, so nothing shows
   * or carries it, then its bytes, then its record, so a removal that
   * failed on the way is finished by the next (or by the next attach's
   * sweep, `ChatFileRecords.sweepable`), audited once. One a question
   * carried stays with it (`agent.file_not_found`), and none goes while
   * the chat has a turn (`agent.busy`).
   */
  async removeFile(
    personId: string,
    fileId: string,
    by: AuditActor
  ): Promise<void> {
    await this.#conversation.ownChat(personId);
    // pi's turn, or a question being prepared that may carry it, which
    // holds the turn from before its first await (`#turn`).
    if (
      (await this.activeTurn()) !== undefined ||
      this.#conversation.live !== undefined
    ) {
      throw agentErrors.create("agent.busy");
    }
    this.#conversation.stillHere();
    const removed = this.ctx.storage.transactionSync(() => {
      const marked = this.#files.remove(fileId);
      if (marked === true) {
        this.#conversation.outbox(by, "chat.file_removed", { file: fileId });
      }
      return marked;
    });
    if (removed === undefined) {
      throw agentErrors.create("agent.file_not_found");
    }
    if (removed) {
      this.#conversation.deliverAudit();
    }
    await deleteChatFile(this.#env, this.#conversation.ref(), fileId);
    this.#files.drop([fileId]);
  }

  /**
   * Where search `query` was said in message `messageId`, as a short
   * stretch around it (chat-search.ts `snippetOf`); null when it isn't,
   * or none is named. Its person's object asks, for its own search.
   */
  async saidAround(
    messageId: number | null,
    query: string
  ): Promise<ChatSearchSnippet | null> {
    if ((await this.#conversation.factsOrNone()) === undefined) {
      throw agentErrors.create("agent.chat_not_found");
    }
    const message =
      messageId === null
        ? undefined
        : this.#conversation.transcript.message(messageId);
    return message === undefined ? null : snippetOf(saidOf(message), query);
  }

  // Build it (chats-rpc.ts): takes a call of the chat's agent once, for its person in their own chat in Grasp,
  // never while its agent works, as its question would be refused; given
  // back when nothing was made of it. What the chat was started to make is
  // its person's list's (`ChatSummary.make`).

  /**
   * The plan the call `callId` proposed (`proposePlan`), taken for Build
   * it: `agent.plan_not_found` for a call the chat doesn't hold, one the
   * tool refused, or a plan taken already; `agent.busy` while the chat's
   * agent works.
   */
  async takePlan(personId: string, callId: unknown): Promise<ChatPlan> {
    const { args } = await this.#take(
      personId,
      "proposePlan",
      callId,
      "agent.plan_not_found"
    );
    return takenSchemas.proposePlan.parse(args);
  }

  /** Gives back the call `callId` to `tool` a press took, of which nothing was made. */
  async releaseCall(
    personId: string,
    tool: TakenTool,
    callId: string
  ): Promise<void> {
    await this.#conversation.ownChat(personId);
    this.#taken.release(tool, callId);
  }

  /**
   * Takes the call `callId` to `tool` for `personId`'s press
   * (`ChatTakenCalls.take`), never while the chat's agent works.
   */
  async #take(
    personId: string,
    tool: TakenTool,
    callId: unknown,
    notFound: "agent.plan_not_found"
  ): Promise<Taken> {
    await this.#conversation.ownChat(personId);
    if (
      this.#conversation.live !== undefined ||
      (await this.activeTurn()) !== undefined
    ) {
      throw agentErrors.create("agent.busy");
    }
    return this.#taken.take(tool, callId, notFound);
  }

  /**
   * What `personId` asked in the turn of their chat that ended with
   * answer `answerId`, for their own Brain (`ChatTranscript.questionBefore`),
   * as their Workspace hands it over once it found the chat still one
   * whose turns go there (workspace.ts `turnForBrain`): skipped as
   * `deleted` for a chat gone or someone else's.
   */
  async turnForBrain(
    personId: string,
    answerId: number
  ): Promise<
    | { kind: "question"; question: string }
    | { kind: "skipped"; reason: "deleted" | "no_text" }
  > {
    const facts = await this.#conversation.factsOrNone();
    if (facts?.personId !== personId) {
      return { kind: "skipped", reason: "deleted" };
    }
    return this.#conversation.transcript.questionBefore(answerId);
  }

  /**
   * The files of `personId`'s chat, as its agent lists them
   * (`env.chat.files()`): never what they hold.
   */
  async files(
    personId: string
  ): Promise<(ChatFile & { question: number | null })[]> {
    await this.#conversation.ownedBy(personId);
    return this.#files.list();
  }

  /**
   * One of the files of `personId`'s chat with its text, for its agent
   * (`env.chat.readFile`); `undefined` for none the chat has.
   */
  async file(
    personId: string,
    fileId: string
  ): Promise<(ChatFile & { text: string }) | undefined> {
    await this.#conversation.ownedBy(personId);
    const card = this.#files.card(fileId);
    if (card === undefined || isChatPictureType(card.type)) {
      return card === undefined ? undefined : { ...card, text: "" };
    }
    const bytes = await readChatFile(
      this.#env,
      this.#conversation.ref(),
      fileId
    );
    return bytes === null
      ? undefined
      : { ...card, text: new TextDecoder().decode(bytes) };
  }

  /**
   * One of the chat's pictures whole, for its turn to show the model;
   * `undefined` for none, and for one larger than `maxBytes`, unread.
   */
  async #picture(
    fileId: string,
    maxBytes: number
  ): Promise<{ type: ChatPictureType; bytes: Uint8Array } | undefined> {
    const type = this.#files.picture(fileId);
    const kept = this.#files.get(fileId);
    if (
      type === undefined ||
      kept === undefined ||
      kept.storedBytes > maxBytes
    ) {
      return undefined;
    }
    const bytes = await readChatFile(
      this.#env,
      this.#conversation.ref(),
      fileId
    );
    return bytes === null ? undefined : { type, bytes };
  }

  /**
   * The type of `personId`'s own picture `fileId`, for its page to show
   * it again, streamed by the caller from the bucket; `undefined` for any
   * other chat's, a file that isn't a picture, and one the chat lacks.
   */
  async ownPicture(
    personId: string,
    fileId: string
  ): Promise<ChatPictureType | undefined> {
    try {
      await this.#conversation.ownChat(personId);
    } catch {
      return undefined;
    }
    return this.#files.picture(fileId);
  }

  /**
   * Keeps what `personId` thought of answer `messageId` of their own chat
   * (`null`: none), audited as `by`'s: anything but an answer of the chat
   * is refused.
   */
  async rate(
    personId: string,
    messageId: number,
    rating: ChatRating | null,
    by: AuditActor
  ): Promise<void> {
    await this.#conversation.ownChat(personId);
    const rated = this.ctx.storage.transactionSync(() => {
      if (!this.#conversation.transcript.rate(messageId, rating)) {
        return false;
      }
      this.#conversation.outbox(by, "chat.answer_rated", {});
      return true;
    });
    if (!rated) {
      throw agentErrors.create("agent.invalid_request");
    }
    this.#conversation.deliverAudit();
  }

  /**
   * A memory the chat's agent saved (`message`, a call of `remember`), for
   * the asker of the live turn who shows its notice; or, in a chat app's
   * turn that went on after its step waited, for its notice after what
   * the turn ends in (`#postReply`). In a chat app's conversation with
   * nobody to post it (the turn was cut short, or its result came after
   * the turn ended), nobody ever will: retired (unseen-memories.ts).
   * Grasp's own chat shows it from the message.
   */
  #saved(message: Message): void {
    const saved = message.role === "toolResult" ? savedOf(message) : undefined;
    const { facts } = this.#conversation.transcript;
    if (saved === undefined || facts === undefined) {
      return;
    }
    const { live } = this.#conversation;
    if (live?.remembers === true) {
      // To its asker through its person's object as it is now, never back
      // through the asker's own call, which a restart of that object
      // leaves running a moment with nobody to return to: retired as
      // nobody's once no ask there waits on this turn.
      const { workspaceId } = this.#conversation.ref();
      const told = (async () => {
        let taken = false;
        try {
          taken = await workspace(this.#env, workspaceId).memorySaved(
            live.id,
            saved
          );
        } catch (error) {
          log.warn("chat.memory_untold", {
            chatSession: this.ctx.id.name,
            ...errorFields(error),
          });
        }
        if (!taken) {
          await retireUnseen(this.#env, facts.personId, "no_asker", [
            saved.memory,
          ]);
        }
      })();
      live.saving.push(told);
      this.ctx.waitUntil(told);
    } else if (this.#replies.remember(saved)) {
      // Its notice follows what the turn that waited ends in (`#postReply`).
    } else if (facts.via !== "web") {
      this.ctx.waitUntil(
        retireUnseen(this.#env, facts.personId, "no_asker", [saved.memory])
      );
    }
  }

  /**
   * Tells the chat's person's object where the chat stands now
   * (`Workspace.chatChanged`), after anything kept: one call after the
   * other, each of the latest, in the background.
   */
  #tellList(): void {
    const before = this.#listing;
    const told = (async () => {
      await before;
      await this.#tellListNow();
    })();
    this.#listing = told;
    this.ctx.waitUntil(told);
  }

  /**
   * Tells the list where the chat stands, with what its messages said
   * since it was last told, a page a call: never rejects. A call that
   * fails is made again by the alarm, later each time, so the list lags
   * and is never lost; a chat its person's object no longer holds tells
   * it nothing more. With each, its turn as it is now (`#turnTold`), told also when only
   * that changed.
   */
  async #tellListNow(): Promise<void> {
    const { transcript } = this.#conversation;
    const listed = transcript.listed();
    const told = z.int().safeParse(this.ctx.storage.kv.get(listedKey));
    let through = told.success ? told.data : 0;
    const turn = this.#turnTold();
    const turnNow = JSON.stringify(turn);
    const titled = turnToldSchema.shape.title.safeParse(
      this.ctx.storage.kv.get(titledKey)
    ).data;
    const newer = listed !== undefined && listed.lastMessageId > through;
    if (
      !newer &&
      titled === undefined &&
      (turn === undefined || this.ctx.storage.kv.get(turnToldKey) === turnNow)
    ) {
      return;
    }
    const turnNowTold =
      titled === undefined ? turn : { ...turn, title: titled };
    try {
      const ref = this.#conversation.ref();
      const person = workspace(this.#env, ref.workspaceId);
      for (;;) {
        const page = newer
          ? transcript.saidAfter(through)
          : { said: [], through };
        // oxlint-disable-next-line no-await-in-loop -- a page after the other
        await person.chatChanged(ref, listed ?? null, page.said, turnNowTold);
        // Erased meanwhile: refused into the catch, which keeps nothing.
        this.#conversation.stillHere();
        this.ctx.storage.kv.put(turnToldKey, turnNow);
        if (
          listed === undefined ||
          page.through <= through ||
          page.through >= listed.lastMessageId
        ) {
          if (page.through > through) {
            this.ctx.storage.kv.put(listedKey, page.through);
          }
          break;
        }
        ({ through } = page);
        this.ctx.storage.kv.put(listedKey, through);
      }
      if (listed?.named !== undefined) {
        transcript.namedTold(listed.named);
      }
      if (titled !== undefined) {
        this.#titleTold(titled);
      }
      this.ctx.storage.kv.delete(listRetryKey);
      this.ctx.storage.kv.delete(listTriesKey);
    } catch (error) {
      log.warn("chat.changed_failed", {
        chatSession: this.ctx.id.name,
        ...errorFields(error),
      });
      await this.#tellListLater();
    }
  }

  /** Notes the list was told title `titled` (`titledKey`), unless another came since. */
  #titleTold(titled: NonNullable<TurnTold["title"]>): void {
    if (
      JSON.stringify(this.ctx.storage.kv.get(titledKey)) ===
      JSON.stringify(titled)
    ) {
      this.ctx.storage.kv.delete(titledKey);
    }
  }

  /** Has the alarm tell the list again, later each time a tell fails in a row. */
  async #tellListLater(): Promise<void> {
    if (this.#conversation.erased()) {
      return;
    }
    const kept = z.int().safeParse(this.ctx.storage.kv.get(listTriesKey));
    const tries = (kept.success ? kept.data : 0) + 1;
    this.ctx.storage.kv.put(listTriesKey, tries);
    this.ctx.storage.kv.put(listRetryKey, Date.now() + retryPauseOf(tries));
    try {
      await this.#conversation.armChores();
    } catch {
      // Told again with the next message kept.
    }
  }

  /**
   * The chat's turn as its person's list shows it: whether one runs, from
   * under way (`#turn`) to its end in pi. None before the chat knows what
   * it is (`#factsOrNone`).
   */
  #turnTold(): TurnTold | undefined {
    return this.#conversation.transcript.facts === undefined
      ? undefined
      : {
          running:
            this.#conversation.live?.started === true ||
            this.#conversation.shown.running,
        };
  }

  /** When the alarm tells the list again; `undefined` while it is told. */
  #listRetryAt(): number | undefined {
    const kept = z.int().safeParse(this.ctx.storage.kv.get(listRetryKey));
    return kept.success ? kept.data : undefined;
  }

  /**
   * The newest page of `personId`'s own chat as they open it (or, with
   * `readUpTo` behind it, from the first message they haven't seen), and
   * whether there is more before it.
   */
  async firstPage(
    personId: string,
    readUpTo: number | null
  ): Promise<{ messages: ChatMessage[]; older: boolean }> {
    await this.#conversation.ownChat(personId);
    // What an erasure took is replaced before anything of the chat is shown.
    await this.#conversation.replaceErased();
    // Its list shows its turn as it is now: one a restart ended too.
    this.#tellList();
    const { transcript } = this.#conversation;
    const { after, older } = transcript.firstPage(readUpTo);
    return { messages: this.#frameAfter(after).messages, older };
  }

  /**
   * The page of `personId`'s own chat before the message with ID `before`,
   * as its follow shows messages: refused as no such chat for anyone else.
   */
  async history(
    personId: string,
    before: unknown
  ): Promise<{ messages: ChatMessage[]; older: boolean }> {
    const upTo = z.int().positive().safeParse(before);
    if (!upTo.success) {
      throw agentErrors.create("agent.invalid_request");
    }
    await this.#conversation.ownChat(personId);
    await this.#conversation.replaceErased();
    const { transcript } = this.#conversation;
    const { after, older } = transcript.pageBefore(upTo.data);
    return { messages: this.#shownAfter(after, upTo.data), older };
  }

  /**
   * A full check of what an erasure took, asked for by a flush before any
   * in this object's life (`#flush`), then that flush: never rejects. One
   * that fails leaves every result of the chat withheld (`#maskedRuns`).
   */
  async #checkForFollowers(): Promise<void> {
    try {
      await this.#conversation.replaceErased();
    } catch (error) {
      log.warn("chat.follow_unchecked", {
        chatSession: this.ctx.id.name,
        ...errorFields(error),
      });
      this.#conversation.unchecked ??= this.#conversation.maskedRuns();
    } finally {
      this.#conversation.checking = undefined;
    }
    this.#watchChanged();
  }

  /**
   * Has each follower sent again those of `ids`, messages that read
   * otherwise now (an erasure replaced them, or a result shown withheld
   * is readable again), that it was sent already: never one it hasn't
   * reached, which its catch-up sends as it reads now, so none moves how
   * far it got (chat-sockets.ts `chatFollowersAt`). By ID: each is read
   * as it goes, as every frame is (`#shownAfter`), never as it read now.
   */
  #resendReplaced(ids: readonly number[]): void {
    for (const { socket, after } of chatFollowersAt(this.ctx)) {
      this.#followOf(socket).sendAgain(ids.filter((id) => id <= after));
    }
  }

  /** Messages `ids` as every frame shows them now (`#shownAfter`). */
  readonly #shownAgain = (ids: readonly number[]): ChatMessage[] =>
    ids.length === 0 ? [] : this.#shownAfter(0, undefined, ids);

  /**
   * The messages after the one with ID `after` that fit one frame
   * (`ChatTranscript.frameEnd`), as `#shownAfter` shows them; the last
   * message it went through, and whether more follow.
   */
  #frameAfter(after: number): {
    messages: ChatMessage[];
    through: number;
    more: boolean;
  } {
    const end = this.#conversation.transcript.frameEnd(after);
    return {
      messages: this.#shownAfter(after, end),
      through: end === undefined ? after : end - 1,
      more: end !== undefined,
    };
  }

  /**
   * The messages after the one with ID `after` (and before `before`; only
   * `only` of them, when given) as the person is shown them, each question
   * with the files it carried, and each result the last check of what an
   * erasure took couldn't clear withheld (`#maskedRuns`): every frame of
   * the chat's is made here, so none shows one unchecked.
   */
  #shownAfter(
    after: number,
    before?: number,
    only?: readonly number[]
  ): ChatMessage[] {
    const carried = this.#files.carriedAfter(after, before);
    return this.#conversation.transcript
      .shownAfter(after, before, this.#conversation.maskedRuns(), only)
      .flatMap((message) => {
        const shown = withFiles(message, carried);
        return shown === undefined ? [] : [shown];
      });
  }

  /**
   * Keeps Build it on `personId`'s own chat when what it made can't go on
   * in a turn (chats-rpc.ts): their `text` with what was made (`built`),
   * shown as a question is, so the plan waits no more; the chat stopped
   * for `stopped`, to try again; and its agent told what was made.
   */
  async keepBuilt(
    personId: string,
    {
      text,
      built,
      stopped,
    }: { text: string; built: QuestionBuilt; stopped: string }
  ): Promise<void> {
    await this.#conversation.ownChat(personId);
    const { plan, app, workflow } = built;
    this.#conversation.transcript.keepAlone(
      { role: "user", content: text, timestamp: Date.now() },
      {
        plan,
        ...(app === undefined ? {} : { app }),
        ...(workflow === undefined ? {} : { workflow }),
      }
    );
    this.#conversation.shown.stopped = stopped;
    this.#tellList();
    this.#watchChanged();
    try {
      await this.note(builtNoteText(built), crypto.randomUUID());
    } catch (error) {
      // Kept and shown all the same.
      log.warn("agent.built_untold", {
        chatSession: this.ctx.id.name,
        ...errorFields(error),
      });
    }
  }

  /**
   * Asks the chat's agent `question` for `personId`, the chat's person,
   * and waits for its answer and the calls its code made: what its
   * Workspace hands over (workspace.ts `ask`, `askThrough`), with what its
   * list keeps of the chat (`listed`), as turn `turnId`. Its `asker`
   * hears the answer's text so far,
   * at most every `textEveryMs`, and each memory saved for the person.
   * Asked again with the same `turnId`, as its Workspace asks when the
   * way here broke (a restart of this object included), it waits for that
   * turn's end rather than ask again (`ChatHarness.rejoin`). Answers
   * `waiting` once the turn's code step waits on its person: with
   * `replyTo`, a chat app's conversation, what the turn says from then on
   * is posted there (`#keepReply`), and a question asked there while it
   * waits is queued into it (`#queuedIntoWaiting`).
   */
  async ask(
    personId: string,
    listed: TurnListed,
    question: Question,
    {
      turnId,
      replyTo,
      ...asker
    }: TurnAsker & {
      turnId: string;
      replyTo?: ChannelReply;
    }
  ): Promise<{ answer: Answer; calls: ToolCall[] }> {
    const chat = await this.#conversation.turnChat(personId);
    // Asked again while this object still has it, being prepared or under
    // way: this asker waits for that turn's end, and hears it from now on.
    const asking = this.#asking.get(turnId);
    if (asking !== undefined) {
      if (this.#conversation.live?.id === turnId) {
        Object.assign(this.#conversation.live, askerOf(asker));
      }
      return await asking;
    }
    const turn = (async () => {
      const rejoined = await this.#rejoined(chat, turnId, asker, replyTo);
      if (rejoined !== undefined) {
        return handedOf(rejoined, chat.via);
      }
      const queued =
        replyTo === undefined
          ? undefined
          : await this.#queuedIntoWaiting(chat, turnId, question, replyTo);
      return (
        queued ??
        handedOf(
          await this.#conversation.turn(chat, listed, question, {
            turnId,
            ...asker,
            ...(replyTo === undefined ? {} : { replyTo }),
          }),
          chat.via
        )
      );
    })();
    this.#asking.set(turnId, turn);
    try {
      return await turn;
    } finally {
      if (this.#asking.get(turnId) === turn) {
        this.#asking.delete(turnId);
      }
    }
  }

  /**
   * Turn `turnId` to its end, when the chat holds it already: its asker
   * asked again as the way here broke. Told what the turn does as it goes
   * on, as the first ask was. None when the chat holds no such turn, or
   * takes another one here now (which `#turn` refuses).
   */
  async #rejoined(
    chat: TurnChat,
    turnId: string,
    asker: TurnAsker,
    replyTo: ChannelReply | undefined
  ): Promise<TurnOver | undefined> {
    if (
      !(await this.#conversation.work(
        async (harness) => await harness.holds(turnId)
      ))
    ) {
      return undefined;
    }
    const taking = this.#conversation.live;
    if (taking !== undefined && taking.id !== turnId) {
      return undefined;
    }
    // The first ask's record went with a restart: this asker hears it now.
    const live = taking ?? liveTurnOf(turnId, askerOf(asker));
    this.#conversation.live = live;
    this.#conversation.lastTurn = turnId;
    try {
      const end = await this.#conversation.work(
        async (harness) => await harness.rejoin(turnId)
      );
      if (end === undefined) {
        return undefined;
      }
      // Where what it says is posted from now on.
      if (end.outcome === "waiting" && replyTo !== undefined) {
        this.#keepReply(turnId, replyTo, {
          step: end.step,
          check: turnCheckOf(this.#conversation.runs.gathered(turnId).reads),
        });
      }
      if (end.outcome !== "waiting" && end.stopped !== undefined) {
        throw turnStopError(end.stopped);
      }
      return {
        end: {
          ...end,
          ...this.#conversation.runs.gathered(turnId),
          provenance: this.#conversation.provenance(),
        },
        channel: chat.via === "web" ? undefined : await channelText(),
      };
    } finally {
      if (taking === undefined) {
        await this.#conversation.endLive(live);
      }
    }
  }

  /**
   * `question`, asked in a chat app's conversation `replyTo` while the
   * chat's turn there goes on with nobody waiting on it (its code step
   * waited on its person): queued into that turn as its own ID `turnId`,
   * which declines what still waits with it and answers it, posting what
   * it says there (`#keepReply`). None when no such turn takes it.
   */
  async #queuedIntoWaiting(
    chat: TurnChat,
    turnId: string,
    question: Question,
    replyTo: ChannelReply
  ): Promise<{ answer: Answer; calls: ToolCall[] } | undefined> {
    if (this.#conversation.live !== undefined) {
      return undefined;
    }
    const waiting = await this.#queueIntoLeft(
      chat,
      { id: turnId, key: undefined },
      question
    );
    if (waiting === undefined) {
      return undefined;
    }
    // The reply of the turn it was queued into, which answers it.
    this.#keepReply(waiting, replyTo, {});
    return {
      answer: {
        outcome: "waiting",
        answer: "",
        provenance: this.#conversation.provenance(),
        check: null,
        channelText: null,
      },
      calls: [],
    };
  }

  /**
   * Keeps where the chat app's turn `turnId`, whose code step waits on
   * its person, posts what it says from then on (`ChatReplies.keep`),
   * with `step`, the step whose card was posted, and `check`, what the
   * turn read so far: posted now should the turn have ended meanwhile.
   */
  #keepReply(
    turnId: string,
    reply: ChannelReply,
    waited: { step?: string; check?: TurnCheck | null }
  ): void {
    if (this.#conversation.erased()) {
      return;
    }
    this.#replies.keep(turnId, reply, waited);
    if (!this.#conversation.shown.running) {
      this.#postReply();
    }
  }

  /**
   * The turn's code step `step` waits on its person (`ChatHost.parked`):
   * in a chat app's chat whose turn nobody here waits on (it went on after
   * an earlier step waited), what it said since and the card of the
   * writes it held go to their conversation, once a step. A step its
   * asker waits on is theirs to post (channels/answer.ts `answerOne`).
   */
  #parked(step: string): void {
    const turnId =
      this.#conversation.live !== undefined ||
      this.#conversation.erasing ||
      this.#conversation.erased()
        ? undefined
        : this.#replies.owes(step);
    if (turnId !== undefined) {
      this.ctx.waitUntil(this.#post({ turnId, step }));
    }
  }

  /**
   * Posts what the chat app's turn that waited ended in where its reply
   * is kept (`ChatReplies.take`), at most once.
   */
  #postReply(): void {
    const turnId = this.#replies.ended();
    if (turnId !== undefined) {
      this.ctx.waitUntil(this.#post({ turnId }));
    }
  }

  /**
   * Posts in the conversation where turn `turnId`'s reply is kept: what
   * the turn ended in once it ended (`postReply`), with what the agent
   * said since it last posted there up to that end, else with `step`,
   * that step's card and what the agent said before it (`postParked`),
   * which the alarm posts again should Teams not take it
   * (`ChatReplies.later`), later each time. A turn's reply is its own: a
   * post for one that is gone, posted already, posts nothing; nor does
   * any for a chat being erased. Never rejects.
   */
  async #post(sent: { turnId: string; step?: string }): Promise<void> {
    const { turnId, step } = sent;
    const { facts } = this.#conversation.transcript;
    if (facts === undefined || this.#conversation.erased()) {
      return;
    }
    const posting = {
      platform: facts.via,
      userId: facts.personId,
      chat: this.#conversation.ref(),
    };
    try {
      const { postParked, postReply } = await import("./channels/answer.ts");
      if (this.#conversation.erased()) {
        return;
      }
      const ended = this.#replies.take(turnId);
      if (ended !== undefined) {
        await postReply(this.#env, {
          ...ended,
          ...posting,
          text: this.#conversation.transcript.saidSince(
            ended.after,
            ended.upTo
          ),
        });
        return;
      }
      if (step === undefined) {
        return;
      }
      const parked = this.#replies.parked(turnId, step);
      if (parked === undefined) {
        return;
      }
      const through = this.#conversation.transcript.lastId;
      const posted = await postParked(this.#env, {
        ...parked,
        ...posting,
        text: this.#conversation.transcript.saidSince(parked.after),
      });
      if (this.#conversation.erased()) {
        return;
      }
      // Marked posted only once its card went up: the alarm posts one
      // Teams didn't take again, so its person can still decide there.
      if (posted) {
        this.#replies.cardPosted(turnId, step, through);
        return;
      }
      this.#replies.saidThrough(turnId, through);
      this.#replies.later(turnId, step, Date.now(), retryPauseOf);
      await this.#conversation.armChores();
    } catch (error) {
      log.warn("chat.reply_unposted", {
        chatSession: this.ctx.id.name,
        ...errorFields(error),
      });
    }
  }

  /**
   * Asks `personId`'s own chat's agent `question` (`ask`), and resolves
   * once the turn is under way; refused as `ask` refuses one that can't
   * start. The turn goes on with nobody waiting: its messages go to the
   * chat's followers as they come, and why it stopped, if it stopped
   * short of an answer (`ChatUpdate.stopped`). With the page's `key`,
   * the question's ID in its turn (workspace.ts `send` keeps the key).
   */
  async send(
    personId: string,
    listed: TurnListed,
    question: Question,
    key?: string
  ): Promise<void> {
    await this.#conversation.ownChat(personId);
    const chat = await this.#conversation.turnChat(personId);
    const started = Promise.withResolvers<boolean>();
    void this.#takeQuestion(chat, listed, question, started, key);
    await started.promise;
  }

  /**
   * Whether the question `personId`'s chat took at `at` (ms) is still
   * there: its turn under way, or something of it kept. A key outlives a
   * restart, and a turn that had only just started may not: its question
   * was kept nowhere yet, so a repeat asks it again rather than answer for
   * it (workspace.ts `sentBefore`).
   */
  async questionStands(personId: string, at: number): Promise<boolean> {
    await this.#conversation.ownChat(personId);
    if (this.#conversation.live !== undefined) {
      return true;
    }
    const listed = this.#conversation.transcript.listed();
    return (
      (listed !== undefined && listed.lastAt >= at) ||
      (await this.activeTurn()) !== undefined
    );
  }

  /**
   * Stops `personId`'s own chat's running turn, if there is one: the model
   * request or code run in flight ends, and the turn answers `cancelled`;
   * the questions queued into it are dropped (pi withdraws them), as Codex
   * hands queued messages back on an interrupt rather than send them. The
   * page puts them back in its box. Answered once pi has the stop, kept
   * (`abort`): a stop that can't reach it fails, for its person to try
   * again.
   */
  async cancel(personId: string): Promise<ChatStopped | false> {
    await this.#conversation.ownChat(personId);
    // pi's turn; or the question being prepared, whose stop is kept for it
    // as it is claimed.
    const turnId = (await this.activeTurn()) ?? this.#conversation.live?.id;
    if (turnId === undefined) {
      return false;
    }
    return { dropped: await this.abort(turnId) };
  }

  /**
   * Has `personId`'s own chat's running turn take the questions queued
   * into it now (`ChatHarness.sendNow`), stopping the answer being
   * written; nothing when no turn runs, or none is queued.
   */
  async sendNow(personId: string): Promise<void> {
    await this.#conversation.ownChat(personId);
    const turnId = await this.activeTurn();
    if (turnId === undefined) {
      return;
    }
    await this.#conversation.work(async (harness) => {
      await harness.sendNow(turnId);
    });
  }

  /**
   * Names the chat from `question` in the background, as its first turn
   * begins: asked once, when nothing was said in it yet and it is still
   * called after that question (`seedTitleOf`), never for a later
   * question, whether this one's title came or not. Nothing waits on it:
   * the title lands once the small model answers (chat-titles.ts), and
   * its list keeps it only if the chat is still called so then
   * (`Workspace.chatChanged`), so a rename or a plan's name that came
   * first stays. Never rejects.
   */
  #nameChat(
    question: string,
    title: string,
    scope: Omit<AgentScope, "runId">
  ): void {
    if (
      this.#conversation.transcript.listed() !== undefined ||
      title !== seedTitleOf(question)
    ) {
      return;
    }
    this.ctx.waitUntil(
      (async () => {
        try {
          const proposed = await proposedTitle(this.#env, scope, question);
          if (proposed === undefined) {
            return;
          }
          // Told as the rest of the list is, again until it is.
          if (this.#conversation.erased()) {
            return;
          }
          this.ctx.storage.kv.put(titledKey, proposed);
          this.#tellList();
        } catch (error) {
          // Never expected: the chat keeps its seed.
          log.error("chat.title_unsaved", errorFields(error));
        }
      })()
    );
  }

  /**
   * Takes the question `send` was asked, and tells `started` once it is
   * taken, or why it wasn't: queued into the chat's turn while one runs
   * here (`#queueInto`), or into the one a restart left running in pi
   * (`#queueIntoLeft`), else asked in a turn of its own (`#sentTurn`), as
   * it is once the turn it was meant for takes no more. Whether a turn
   * runs is decided with nothing awaited before the new one claims the
   * chat, so of two questions at once one starts it and the other queues.
   */
  async #takeQuestion(
    chat: TurnChat,
    listed: TurnListed,
    question: Question,
    started: PromiseWithResolvers<boolean>,
    /** The page's key for it (`send`): its ID in the turn too, where given. */
    key: string | undefined
  ): Promise<void> {
    // The question's own ID in its turn: the same however often it is sent
    // there, as the page's key is.
    const id = key ?? crypto.randomUUID();
    // Whether pi was asked for a turn a restart left running there: once.
    let askedLeft = false;
    try {
      for (;;) {
        const { live } = this.#conversation;
        if (live === undefined && !askedLeft) {
          askedLeft = true;
          // oxlint-disable-next-line no-await-in-loop -- once, see above
          const left = await this.#queueIntoLeft(chat, { id, key }, question);
          if (left !== undefined) {
            started.resolve(true);
            return;
          }
          // A turn may have started here meanwhile: looked for again.
          continue;
        }
        if (live === undefined) {
          this.ctx.waitUntil(
            this.#sentTurn(chat, listed, question, started, key)
          );
          return;
        }
        if (
          // oxlint-disable-next-line no-await-in-loop -- once more only when that turn ended meanwhile
          await this.#queueInto(
            chat,
            { id: live.id, underWay: live.underWay.promise },
            { id, key },
            question
          )
        ) {
          started.resolve(true);
          return;
        }
        // oxlint-disable-next-line no-await-in-loop -- see above
        await live.ended.promise;
      }
    } catch (error) {
      started.reject(error);
    }
  }

  /**
   * Queues `question`, a person's question to their chat's agent sent
   * while its turn `live` runs, into that turn (`ChatHarness.queueQuestion`),
   * as Claude Code, Codex and T3 Code take a message sent while their
   * agent works: shown queued until the agent takes it as its current step
   * ends, then answered in order, in the same turn, by the same model.
   * Checked as a question of a turn of its own is, for what still holds of
   * it (its person, the chat's room, its files). pi refuses one sent while
   * a turn nobody asked for runs, which only reads, so never answers in
   * the person's own scope. False when the turn takes no more.
   */
  async #queueInto(
    chat: TurnChat,
    live: Pick<LiveTurn, "id"> & { underWay: Promise<boolean> },
    /** Its own ID in the turn, and the page's key, which goes with it. */
    { id, key }: QueuedAs,
    question: Question
  ): Promise<boolean> {
    const parsed = questionSchema.safeParse(question);
    if (!parsed.success) {
      throw agentErrors.create("agent.invalid_question");
    }
    const { text, files = [], subject, mentions, built } = parsed.data;
    if (!(await live.underWay)) {
      return false;
    }
    // Being deleted: its erasure is under way, and it takes no more.
    if (this.#conversation.erasing || this.#conversation.erased()) {
      throw agentErrors.create("agent.chat_not_found");
    }
    // Its person still a member, checked as a turn's is; the chat with
    // room as it admits the question (`#admitQuestion`).
    await mayTakeTurn(this.#env, chat.personId);
    const carried = await this.#admitQuestion(chat.personId, files);
    const queued: QueuedQuestion = {
      id,
      ...(key === undefined ? {} : { key }),
      text,
      files: carried,
      ...(subject === undefined ? {} : { subject }),
      ...(mentions === undefined ? {} : { mentions }),
      ...(built === undefined ? {} : { built }),
    };
    return await this.queueQuestion(live.id, queued);
  }

  /**
   * Queues `question` into the chat's turn that runs in pi though this
   * object holds none (`#live`): one a restart left there, which goes on
   * answering. As `#queueInto` does, the turn under way. That turn's ID;
   * `undefined` when there is none, or it takes no more: the question is
   * then asked in a turn of its own, refused while that one settles
   * (`agent.busy`), as before.
   */
  async #queueIntoLeft(
    chat: TurnChat,
    as: QueuedAs,
    question: Question
  ): Promise<string | undefined> {
    const turnId = await this.activeTurn();
    if (turnId === undefined || this.#conversation.live !== undefined) {
      return undefined;
    }
    const queued = await this.#queueInto(
      chat,
      { id: turnId, underWay: Promise.resolve(true) },
      as,
      question
    );
    return queued ? turnId : undefined;
  }

  /**
   * The turn `send` started: `started` resolves once it is under way, or
   * rejects with why it couldn't start. Why one under way stopped short
   * goes to the chat's followers.
   */
  async #sentTurn(
    chat: TurnChat,
    listed: TurnListed,
    question: Question,
    started: PromiseWithResolvers<boolean>,
    /** The page's key for the question (`send`). */
    key: string | undefined
  ): Promise<void> {
    let underWay = false;
    const turnId = crypto.randomUUID();
    try {
      await this.#conversation.turn(chat, listed, question, {
        turnId,
        started: () => {
          underWay = true;
          started.resolve(true);
        },
        ...(key === undefined ? {} : { key }),
      });
    } catch (error) {
      if (!underWay) {
        started.reject(error);
        return;
      }
      // Shown only while no later turn took the chat, as one may have as
      // this one ended (`#endLive`): that one's stop is the chat's now.
      if (this.#conversation.lastTurn === turnId) {
        this.#conversation.shown.stopped = stopReason(chat.ref.chatId, error);
        this.#watchChanged();
      }
    }
  }

  /**
   * A page of `person`'s follows the chat (chat-sockets.ts): core's
   * Worker's socket, which names the person its connection's session is,
   * and the last message the page has (`after`; none to follow from the
   * start, where it opens at what they hadn't read by `seen`). Refused as
   * no such chat (404, which ends the watch) for anyone but its person in
   * Grasp, and for a chat erased. What an erasure took is replaced first.
   */
  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const personId = url.searchParams.get("person") ?? "";
    const after = watchPositionSchema.safeParse(url.searchParams.get("after"));
    const seen = watchPositionSchema.safeParse(url.searchParams.get("seen"));
    if (
      request.headers.get("Upgrade")?.toLowerCase() !== "websocket" ||
      url.pathname !== "/watch" ||
      personId === "" ||
      !after.success ||
      !seen.success
    ) {
      return new Response(null, { status: 400 });
    }
    try {
      await this.#conversation.ownChat(personId);
    } catch (error) {
      if (agentErrors.codeOf(error) === "agent.chat_not_found") {
        return new Response(null, { status: 404 });
      }
      throw error;
    }
    await this.#conversation.replaceErased();
    if (this.#conversation.erased()) {
      return new Response(null, { status: 404 });
    }
    // Its list shows its turn as it is now: one a restart ended too.
    this.#tellList();
    // Read with no await after the accept below: a message kept meanwhile
    // is in this read or pushed after it.
    const { transcript } = this.#conversation;
    const page =
      after.data === null ? transcript.firstPage(seen.data) : undefined;
    const from = page?.after ?? after.data ?? 0;
    const updates = new ChatUpdates(
      page === undefined
        ? {}
        : {
            older: page.older,
            seenUpTo: seen.data,
            answeredBuilds: transcript.answeredBuilds(),
          }
    );
    // A frame at a time: what doesn't fit follows in the next ones.
    const frame = this.#frameAfter(from);
    updates.add(
      frame.messages,
      toolsShown(this.#conversation.runs.toolEvents())
    );
    const { socket, response } = acceptChatWatcher(
      this.ctx,
      personId,
      frame.through,
      updates.next(
        this.#watchState(),
        () => this.#conversation.provenance(),
        this.#shownAgain
      )
    );
    this.#follows.set(socket, updates);
    if (frame.more) {
      this.#watchChanged();
    }
    return response;
  }

  /** The chat as its followers see it now, besides its messages. */
  #watchState(): ChatState {
    return {
      ...this.#conversation.shown,
      output: outputOf(this.#conversation.runs.output),
    };
  }

  /**
   * Sends the chat's followers what changed: at once, then at most every
   * {@link followFlushMs} while it goes on changing, so an answer
   * streaming in costs a few frames a second, its last change never held
   * back.
   */
  #watchChanged(): void {
    if (chatFollowers(this.ctx).length === 0) {
      return;
    }
    if (this.#flushTimer !== undefined) {
      this.#flushAgain = true;
      return;
    }
    this.#flush();
    this.#flushTimer = setTimeout(() => {
      this.#flushTimer = undefined;
      if (this.#flushAgain) {
        this.#flushAgain = false;
        this.#watchChanged();
      }
    }, followFlushMs);
  }

  /**
   * Sends each follower its next update, with the messages kept after the
   * last it was sent, a frame of them (`#frameAfter`): one with more to
   * come gets them in the next flush.
   */
  #flush(): void {
    // Before any check in this object's life (its followers outlived a
    // restart) none is sent stored messages, only what the turn shows now:
    // one is made first, and the flush after it sends them as it left them
    // (`#maskedRuns`).
    const checked = this.#conversation.unchecked !== undefined;
    if (!checked && this.#conversation.checking === undefined) {
      this.#conversation.checking = this.#checkForFollowers();
      this.ctx.waitUntil(this.#conversation.checking);
    }
    const state = this.#watchState();
    pushChatUpdates(this.ctx, (socket, after) => {
      const updates = this.#followOf(socket);
      const frame = checked
        ? this.#frameAfter(after)
        : { messages: [], through: after, more: false };
      updates.add(frame.messages);
      const update = updates.next(
        state,
        () => this.#conversation.provenance(),
        this.#shownAgain
      );
      if (frame.more || updates.againLeft) {
        this.#flushAgain = true;
      }
      return { update, through: frame.through };
    });
  }

  /** Socket `socket`'s next update, begun anew for one this object lost track of. */
  #followOf(socket: WebSocket): ChatUpdates {
    const known = this.#follows.get(socket);
    if (known !== undefined) {
      return known;
    }
    const updates = new ChatUpdates();
    this.#follows.set(socket, updates);
    return updates;
  }

  /** Has every follower sent the call of the chat's code `event` next. */
  #toolShown(event: ChatToolEvent): void {
    for (const socket of chatFollowers(this.ctx)) {
      this.#followOf(socket).add([], [event]);
    }
    this.#watchChanged();
  }

  // oxlint-disable-next-line class-methods-use-this -- the Hibernation API's handler
  override webSocketMessage(socket: WebSocket): void {
    watcherHandlers.message(socket);
  }

  // oxlint-disable-next-line class-methods-use-this -- the Hibernation API's handler
  override webSocketClose(socket: WebSocket, code: number): void {
    watcherHandlers.close(socket, code);
  }

  // oxlint-disable-next-line class-methods-use-this -- the Hibernation API's handler
  override webSocketError(socket: WebSocket): void {
    watcherHandlers.error(socket);
  }

  // What the chat's agent and core ask of it (agent-conversation.ts), each
  // the conversation's own, as this object declares it: what is reachable
  // over RPC is what this class declares, never the conversation's other
  // members.

  async holdAppCall(...args: Parameters<AgentConversation["holdAppCall"]>) {
    return await this.#conversation.holdAppCall(...args);
  }

  async heldAppCalls(...args: Parameters<AgentConversation["heldAppCalls"]>) {
    return await this.#conversation.heldAppCalls(...args);
  }

  async decideHeldAppCall(
    ...args: Parameters<AgentConversation["decideHeldAppCall"]>
  ) {
    return await this.#conversation.decideHeldAppCall(...args);
  }

  async heldAppCallDecided(
    ...args: Parameters<AgentConversation["heldAppCallDecided"]>
  ) {
    await this.#conversation.heldAppCallDecided(...args);
  }

  async openCodeRun(...args: Parameters<AgentConversation["openCodeRun"]>) {
    return await this.#conversation.openCodeRun(...args);
  }

  async closeCodeRun(...args: Parameters<AgentConversation["closeCodeRun"]>) {
    return await this.#conversation.closeCodeRun(...args);
  }

  async endTurnRun(...args: Parameters<AgentConversation["endTurnRun"]>) {
    return await this.#conversation.endTurnRun(...args);
  }

  async keepHeld(...args: Parameters<AgentConversation["keepHeld"]>) {
    return await this.#conversation.keepHeld(...args);
  }

  async codeRunOutput(...args: Parameters<AgentConversation["codeRunOutput"]>) {
    await this.#conversation.codeRunOutput(...args);
  }

  async runOutput(...args: Parameters<AgentConversation["runOutput"]>) {
    return await this.#conversation.runOutput(...args);
  }

  async revokeCodeRun(...args: Parameters<AgentConversation["revokeCodeRun"]>) {
    return await this.#conversation.revokeCodeRun(...args);
  }

  async recordToolCall(
    ...args: Parameters<AgentConversation["recordToolCall"]>
  ) {
    await this.#conversation.recordToolCall(...args);
  }

  async admitFromCodeRun(
    ...args: Parameters<AgentConversation["admitFromCodeRun"]>
  ) {
    return await this.#conversation.admitFromCodeRun(...args);
  }

  async callFromCodeRun(
    ...args: Parameters<AgentConversation["callFromCodeRun"]>
  ) {
    return await this.#conversation.callFromCodeRun(...args);
  }

  async recordSources(...args: Parameters<AgentConversation["recordSources"]>) {
    return await this.#conversation.recordSources(...args);
  }

  async recordRunReads(
    ...args: Parameters<AgentConversation["recordRunReads"]>
  ) {
    return await this.#conversation.recordRunReads(...args);
  }

  async keepRead(...args: Parameters<AgentConversation["keepRead"]>) {
    return await this.#conversation.keepRead(...args);
  }

  async noteOutsideText(
    ...args: Parameters<AgentConversation["noteOutsideText"]>
  ) {
    return await this.#conversation.noteOutsideText(...args);
  }

  async codeRunOf(...args: Parameters<AgentConversation["codeRunOf"]>) {
    return await this.#conversation.codeRunOf(...args);
  }

  async keepMade(...args: Parameters<AgentConversation["keepMade"]>) {
    await this.#conversation.keepMade(...args);
  }

  async worked(...args: Parameters<AgentConversation["worked"]>) {
    return await this.#conversation.worked(...args);
  }

  async turnWorked(...args: Parameters<AgentConversation["turnWorked"]>) {
    return await this.#conversation.turnWorked(...args);
  }

  async heldSourcesOf(...args: Parameters<AgentConversation["heldSourcesOf"]>) {
    return await this.#conversation.heldSourcesOf(...args);
  }

  codeRunRetention(...args: Parameters<AgentConversation["codeRunRetention"]>) {
    return this.#conversation.codeRunRetention(...args);
  }

  async turnGuard(...args: Parameters<AgentConversation["turnGuard"]>) {
    return await this.#conversation.turnGuard(...args);
  }

  async heldWriteRefusal(
    ...args: Parameters<AgentConversation["heldWriteRefusal"]>
  ) {
    return await this.#conversation.heldWriteRefusal(...args);
  }

  async typedAddresses(
    ...args: Parameters<AgentConversation["typedAddresses"]>
  ) {
    return await this.#conversation.typedAddresses(...args);
  }

  async holdsChat(...args: Parameters<AgentConversation["holdsChat"]>) {
    return await this.#conversation.holdsChat(...args);
  }

  async isPrivateRead(...args: Parameters<AgentConversation["isPrivateRead"]>) {
    return await this.#conversation.isPrivateRead(...args);
  }

  async markPrivateRead(
    ...args: Parameters<AgentConversation["markPrivateRead"]>
  ) {
    return await this.#conversation.markPrivateRead(...args);
  }

  markDeleting(...args: Parameters<AgentConversation["markDeleting"]>) {
    this.#conversation.markDeleting(...args);
  }

  async run(...args: Parameters<AgentConversation["run"]>) {
    return await this.#conversation.run(...args);
  }

  async queueQuestion(...args: Parameters<AgentConversation["queueQuestion"]>) {
    return await this.#conversation.queueQuestion(...args);
  }

  async note(...args: Parameters<AgentConversation["note"]>) {
    await this.#conversation.note(...args);
  }

  async decide(...args: Parameters<AgentConversation["decide"]>) {
    return await this.#conversation.decide(...args);
  }

  async heldDecided(...args: Parameters<AgentConversation["heldDecided"]>) {
    await this.#conversation.heldDecided(...args);
  }

  async heldStep(...args: Parameters<AgentConversation["heldStep"]>) {
    return await this.#conversation.heldStep(...args);
  }

  async activeTurn(...args: Parameters<AgentConversation["activeTurn"]>) {
    return await this.#conversation.activeTurn(...args);
  }

  async turnUnderWay(...args: Parameters<AgentConversation["turnUnderWay"]>) {
    return await this.#conversation.turnUnderWay(...args);
  }

  async abort(...args: Parameters<AgentConversation["abort"]>) {
    return await this.#conversation.abort(...args);
  }

  async erase(...args: Parameters<AgentConversation["erase"]>) {
    await this.#conversation.erase(...args);
  }

  async heldChanged(...args: Parameters<AgentConversation["heldChanged"]>) {
    await this.#conversation.heldChanged(...args);
  }

  async draftWritten(...args: Parameters<AgentConversation["draftWritten"]>) {
    await this.#conversation.draftWritten(...args);
  }

  async turnChecking(...args: Parameters<AgentConversation["turnChecking"]>) {
    await this.#conversation.turnChecking(...args);
  }

  override async alarm(): Promise<void> {
    await this.#conversation.alarm();
  }
}
