import type { Message } from "@earendil-works/pi-ai";
import { agentErrors } from "@grasp-os/shared/agent";
import { auditEventSchema } from "@grasp-os/shared/audit";
import type { AuditActor } from "@grasp-os/shared/audit";
import { chatSavedMemorySchema } from "@grasp-os/shared/brain-memories";
import { chatChannelSchema } from "@grasp-os/shared/chat";
import type { ConnectionPerson } from "@grasp-os/shared/connect";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { errorFields, log } from "@grasp-os/shared/log";
import { modelErrors } from "@grasp-os/shared/models";
import { DurableObject } from "cloudflare:workers";
import { z } from "zod";

import { AgentConversation } from "./agent-conversation.ts";
import type { ConversationSurface } from "./agent-conversation.ts";
import { uuidFromHash } from "./audit-outbox.ts";
import { channelTurnSource, eraseChannel } from "./brain-next-origins.ts";
import { channelThreadAt } from "./channel-threads.ts";
import type { ChannelThread } from "./channel-threads.ts";
import {
  channelPoster,
  endOfLine,
  lineFor,
  postHeld,
  signalOfLine,
} from "./channels/answer.ts";
import { answerCards, draftCard, lineCard } from "./channels/cards.tsx";
import { offerConnectOwn } from "./channels/connect-own.ts";
import { inTeams } from "./channels/inert.ts";
import { postRemembered } from "./channels/remembered.ts";
import { sortRequest } from "./channels/request-sorting.ts";
import { countAnswered, countSignal } from "./channels/signals.ts";
import {
  answerDecides,
  heardFrom,
  heardRequest,
  settleRequest,
  takeRequest,
} from "./channels/stephen-requests.ts";
import { turnCheckOf } from "./channels/stephen-rules.ts";
import { channelLocales, say } from "./channels/words.ts";
import { revokeChatPermissions } from "./chat-connections.ts";
import { savedOf } from "./chat-messages.ts";
import { answersAlone, mayTakeTurn } from "./chat-turn.ts";
import { dropHeldStarts } from "./held-starts.ts";
import { modelSettings } from "./models.ts";
import { personOfChannel } from "./personal-workspace.ts";
import { retireUnseen } from "./unseen-memories.ts";

// A person's conversation with the platform's assistant in a chat app
// thread (Teams today; any channel of the Chat SDK later): their direct
// message, or their own one for a group chat or channel thread, never a
// chat in Grasp (no list, search or address shows it). It runs the same
// assistant on pi as a chat does (agent-conversation.ts), and adds only
// how it is reached and answered: the messages the door hands it
// (`receive`), one turn at a time, and what it posts back, through the
// Chat SDK's adapter for the platform.
//
// What it keeps beside the conversation's own tables, in its key-value
// store: one record per message (`turn:<the platform's message ID>`, which
// is its turn's ID and pi's request ID), the messages waiting behind the
// turn under way (`queue`, first in first out), the message whose turn is
// under way or being posted (`current`), and the last message of the
// transcript posted (`postedThrough`). Whose and where it is, is its row's
// (channel-threads.ts).
//
// Posting, at least once per post:
// - In a direct message on Teams the answer is written into one card as
//   the model writes it: posted at the first words, its ID kept right
//   after Teams took it, then edited in place at most every 500 ms, and
//   last made the answer. Elsewhere the answer is posted once, whole.
// - A step that waits on its person: what the turn said since the last
//   post, then the card of the writes it held.
// - The turn's end: the answer (or a line), the notices of the memories
//   it saved, the card of the writes it held, its offers, and the offer to
//   connect their own Microsoft 365; then the request is settled.
// Each is marked posted right after the platform took it; a post that
// fails is tried again by the alarm. A post can go twice only when the
// object stops between the platform taking it and that mark: a partial
// card in a direct message (later edits go to the one kept), or in a
// group chat the post itself.

/** What a chat app conversation's turn shows the model of a picture: none. */
const noPicture = undefined;

/** How often typing is shown again while the turn runs. */
const typingEveryMs = 3000;

/** The Chat SDK's own interval for streaming by edits. */
const updateEveryMs = 500;

/** The longest a refused update holds back the next one, doubling to it. */
const longestBackOffMs = 8000;

/** How often a post is tried before what it would say is given up. */
const postTriesMost = 5;

/** The first pause before a post is tried again, doubling. */
const postRetryMs = 2000;

const turnKey = (id: string): string => `turn:${id}`;
const queueKey = "queue";
const currentKey = "current";
const postedKey = "postedThrough";
/** When the alarm goes on with what waits: a post to try again, a message to take. */
const wakeKey = "wakeAt";
/** Kept once its person forgot it (`forget`): the steps still to finish. */
const forgetKey = "forget";

const endSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("answer"),
    /** The last transcript message the answer runs to. */
    through: z.int(),
  }),
  z.strictObject({
    kind: z.literal("line"),
    line: z.enum(["busy", "removed", "failed"]),
    through: z.int(),
  }),
]);

/** One message, and its turn while it is under way or being posted. */
const turnSchema = z.strictObject({
  id: z.string(),
  text: z.string(),
  locale: z.enum(channelLocales),
  /** Whether it is one of Stephen's requests (stephen-requests.ts). */
  request: z.boolean(),
  state: z.enum(["queued", "running", "ending", "done", "joined"]),
  /** Its request, once taken; and those of the messages queued into its turn. */
  requests: z.array(z.string()),
  /** When its turn began: writes held from then on are its. */
  since: z.number().optional(),
  /** The card its answer is written into, in a Teams direct message. */
  card: z.string().optional(),
  /** The memories its turn saved, for their notices after its answer. */
  saved: z.array(chatSavedMemorySchema),
  /** The steps whose card was posted. */
  parked: z.array(z.string()),
  /** A step whose card is still to post. */
  park: z.string().optional(),
  end: endSchema.optional(),
  /** How far the end was posted, in order (`#finish`). */
  posted: z.int(),
  tries: z.int(),
});
type ChannelTurn = z.infer<typeof turnSchema>;

const queueSchema = z.array(z.string());

const forgetSchema = z.strictObject({
  person: z.custom<ConnectionPerson>(),
  by: z.custom<AuditActor>(),
});

/** A member's message as the door hands it over (channels/answer.ts). */
export const channelMessageSchema = z.strictObject({
  personId: z.string().min(1),
  platform: chatChannelSchema,
  threadId: z.string().min(1),
  direct: z.boolean(),
  /** The platform's ID for it: its turn's ID, so a repeat is the same. */
  messageId: z.string().min(1).max(512),
  text: z.string().min(1),
  locale: z.enum(channelLocales),
  /** Whether it is one of Stephen's requests (no: a question asked again). */
  request: z.boolean(),
});
export type ChannelMessage = z.infer<typeof channelMessageSchema>;

export class ChannelConversation extends DurableObject<Env> {
  /** Where it is, as its row says (channel-threads.ts), once read. */
  #where: ChannelThread | undefined;

  /** The run of `#advanceNow` under way, which the next waits for. */
  #advancing: Promise<void> = Promise.resolve();

  /** Stops typing, while it shows. */
  #typing: (() => void) | undefined;

  /** The card being written as the model writes (`#stream`). */
  readonly #writer: {
    pending: string | undefined;
    updating: Promise<void> | undefined;
    shown: string;
    nextAt: number;
    backOff: number;
  } = {
    pending: undefined,
    updating: undefined,
    shown: "",
    nextAt: 0,
    backOff: updateEveryMs,
  };

  readonly #surface: ConversationSurface = {
    changed: () => {
      this.#stream();
    },
    tellList: async () => {
      await Promise.resolve();
    },
    kept: () => {
      // Nobody follows it: what it keeps is posted as its turn goes.
    },
    settled: () => {
      // A turn nobody here waits on (one a step's decision or a restart
      // left going) ended: posted from what the transcript holds.
      if (this.#conversation.live === undefined) {
        this.#decide();
        void this.#advance();
      }
    },
    parked: (step) => {
      this.#parked(step);
    },
    said: (messages) => {
      this.#said(messages);
    },
    carried: () => {
      // A chat app's message carries no files.
    },
    picture: async () => {
      await Promise.resolve();
      return noPicture;
    },
    // A chat app's message carries no files.
    admitQuestion: async (_personId, fileIds) => {
      this.#conversation.requireRoom();
      if (fileIds.length > 0) {
        throw agentErrors.create("agent.file_not_found");
      }
      return await Promise.resolve([]);
    },
    toolShown: () => {
      // Nobody follows its code's calls.
    },
    resend: () => {
      // Nothing it posted is posted again.
    },
    turnStarted: () => {
      // Named by nothing: no list shows it.
    },
    factsOf: async (ref) => {
      const row = await channelThreadAt(this.env, ref);
      return row?.facts;
    },
    captured: async (capture) => {
      await this.#captured(capture);
    },
    turnLost: async () => {
      this.#decide({ line: "failed" });
      await this.#advance();
    },
    choresAt: () =>
      z.number().optional().parse(this.ctx.storage.kv.get(wakeKey)),
    chores: async () => {
      const at = z.number().optional().parse(this.ctx.storage.kv.get(wakeKey));
      if (at !== undefined && at <= Date.now()) {
        this.ctx.storage.kv.delete(wakeKey);
      }
      await this.#advance();
    },
    erasing: async () => {
      // Memories whose notice nobody will see now: retired, as unseen.
      const personId = personOfChannel(this.#conversation.ref().workspaceId);
      const unposted = this.#turns().flatMap(({ saved }) =>
        saved.map(({ memory }) => memory)
      );
      if (personId !== undefined && unposted.length > 0) {
        await retireUnseen(this.env, personId, "no_asker", unposted);
      }
    },
    ended: () => {
      this.#typing?.();
    },
  };

  readonly #conversation = new AgentConversation(
    this.ctx,
    this.env,
    this.#surface
  );

  // What the door and core ask of it.

  /**
   * Keeps `message`, from the person this conversation is (the door
   * verified who wrote and where), and returns: a turn takes it as soon
   * as none works, in order (`#advance`). One the conversation has had
   * already does nothing. Refused as no such chat for anyone else's, for
   * another thread's, and once forgotten or erased.
   */
  async receive(sent: unknown): Promise<void> {
    const message = channelMessageSchema.parse(sent);
    const where = await this.#place(message.personId);
    // What it is, kept, and its tables made, before anything of it is.
    if ((await this.#conversation.factsOrNone()) === undefined) {
      throw agentErrors.create("agent.chat_not_found");
    }
    if (
      where.platform !== message.platform ||
      where.threadId !== message.threadId ||
      where.direct !== message.direct
    ) {
      throw agentErrors.create("agent.chat_not_found");
    }
    // Nothing awaited from here: of two at once, one keeps it.
    this.#conversation.stillHere();
    const { kv } = this.ctx.storage;
    if (kv.get(turnKey(message.messageId)) !== undefined) {
      return;
    }
    const turn: ChannelTurn = {
      id: message.messageId,
      text: message.text,
      locale: message.locale,
      request: message.request,
      state: "queued",
      requests: [],
      saved: [],
      parked: [],
      posted: 0,
      tries: 0,
    };
    this.ctx.storage.transactionSync(() => {
      kv.put(turnKey(turn.id), turn);
      kv.put(queueKey, [...this.#queue(), turn.id]);
      kv.put(wakeKey, Date.now());
    });
    await this.#conversation.armChores();
    this.ctx.waitUntil(this.#advance());
  }

  /**
   * What `personId` asked in the turn that ended with answer `answerId`,
   * for their own Brain (brain-sources.ts): their words alone, as the
   * transcript holds them; skipped as `deleted` for anyone else's, or a
   * conversation gone.
   */
  async turnForBrain(
    personId: string,
    answerId: number
  ): Promise<
    | { kind: "question"; question: string }
    | { kind: "skipped"; reason: "deleted" | "no_text" }
  > {
    const facts = await this.#conversation.factsOrNone();
    if (facts?.personId !== personId || !this.#isOf(personId)) {
      return { kind: "skipped", reason: "deleted" };
    }
    return this.#conversation.transcript.questionBefore(answerId);
  }

  /**
   * Forgets the conversation for `personId`, its person, as `by` asked
   * (Settings › Forget chat apps, channel-threads.ts): refused while its
   * turn works (`agent.conversation_answering`), checked in the write that
   * marks it gone, so no turn starts after; one that waits on its person
   * stops, declining what waits. It then erases by itself, again by the
   * alarm until it has (`#forgetSteps`). Asked again, it says yes.
   */
  async forget(
    personId: string,
    person: ConnectionPerson,
    by: AuditActor
  ): Promise<void> {
    this.#requireOf(personId);
    if (this.ctx.storage.kv.get(forgetKey) !== undefined) {
      return;
    }
    await this.#markGone("agent.conversation_answering", () => {
      this.ctx.storage.kv.put(forgetKey, { person, by });
    });
    await this.ctx.storage.setAlarm(Date.now());
    this.ctx.waitUntil(this.#forgetSteps());
  }

  /**
   * Erases the conversation for its person's erasure (person-erasure.ts):
   * refused while its turn works (`agent.busy`); one that waits on its
   * person stops. Asking again erases again.
   */
  async eraseFor(personId: string): Promise<void> {
    this.#requireOf(personId);
    if (!this.#conversation.erased()) {
      await this.#markGone("agent.busy", () => {
        // The erasure itself follows.
      });
    }
    await this.#conversation.erase();
  }

  override async alarm(): Promise<void> {
    if (this.ctx.storage.kv.get(forgetKey) !== undefined) {
      await this.#forgetSteps();
      return;
    }
    await this.#conversation.alarm();
  }

  // Turns, one at a time, in the order their messages came.

  /** Goes on with what waits, one run after the other. Never rejects. */
  async #advance(): Promise<void> {
    const before = this.#advancing;
    const run = (async () => {
      await before;
      try {
        await this.#advanceNow();
      } catch (error) {
        log.warn("channel.advance_failed", {
          channelConversation: this.ctx.id.name,
          ...errorFields(error),
        });
      }
    })();
    this.#advancing = run;
    await run;
  }

  /**
   * Posts what a turn ended in, and starts the next message's turn once
   * none works. A message that comes while the turn's step waits on its
   * person is queued into that turn, which declines what waits and
   * answers it (chat-harness.ts `queueQuestion`).
   */
  async #advanceNow(): Promise<void> {
    for (;;) {
      if (this.#conversation.erased()) {
        return;
      }
      const current = this.#current();
      if (current?.park !== undefined) {
        // oxlint-disable-next-line no-await-in-loop -- one post at a time
        if (!(await this.#postParked(current))) {
          return;
        }
        continue;
      }
      if (current?.state === "ending") {
        // oxlint-disable-next-line no-await-in-loop -- one post at a time
        if (!(await this.#finish(current))) {
          return;
        }
        continue;
      }
      if (current !== undefined) {
        // oxlint-disable-next-line no-await-in-loop -- once a pass
        if (!(await this.#joinWaiting(current))) {
          return;
        }
        continue;
      }
      const [head, ...rest] = this.#queue();
      const turn = head === undefined ? undefined : this.#turn(head);
      if (turn === undefined) {
        return;
      }
      const started: ChannelTurn = {
        ...turn,
        state: "running",
        since: Date.now(),
      };
      this.ctx.storage.transactionSync(() => {
        this.#keep(started);
        this.ctx.storage.kv.put(queueKey, rest);
        this.ctx.storage.kv.put(currentKey, started.id);
      });
      this.ctx.waitUntil(this.#run(started));
      return;
    }
  }

  /**
   * With turn `current` under way, nobody here waiting on it: the next
   * message is queued into it while its step waits on its person; it is
   * posted when it settled meanwhile. Whether to look again.
   */
  async #joinWaiting(current: ChannelTurn): Promise<boolean> {
    if (this.#conversation.live !== undefined) {
      return false;
    }
    const state = await this.#conversation.work((harness) => {
      const active = harness.activeTurn();
      if (active === undefined) {
        return { kind: "settled" } as const;
      }
      return harness.waitsOnPerson()
        ? ({ kind: "waits", active } as const)
        : ({ kind: "works" } as const);
    });
    if (state.kind === "settled") {
      this.#decide();
      return true;
    }
    const [head, ...rest] = this.#queue();
    const next = head === undefined ? undefined : this.#turn(head);
    if (state.kind === "works" || next === undefined) {
      return false;
    }
    const where = await this.#place();
    await mayTakeTurn(this.env, where.userId);
    this.#conversation.requireRoom();
    const joined = await this.#conversation.queueQuestion(state.active, {
      id: next.id,
      text: next.text,
      files: [],
    });
    if (!joined) {
      return false;
    }
    const requestId = next.request
      ? await takeRequest(this.env, {
          platform: where.platform,
          messageId: next.id,
          userId: where.userId,
        })
      : null;
    this.ctx.storage.transactionSync(() => {
      this.#keep({ ...next, state: "joined" });
      this.#keep({
        ...current,
        requests:
          requestId === null
            ? current.requests
            : [...current.requests, requestId],
      });
      this.ctx.storage.kv.put(queueKey, rest);
    });
    return true;
  }

  /**
   * Runs `turn`'s question to its end, or until its step waits on its
   * person, which posts its card (`#parked`); then what it ended in is
   * posted. One refused before it began ends in Stephen's line for why.
   */
  async #run(turn: ChannelTurn): Promise<void> {
    this.#startTyping();
    let end: { line: "busy" | "removed" | "failed" } | undefined;
    try {
      const where = await this.#place();
      if (turn.request) {
        const requestId = await takeRequest(this.env, {
          platform: where.platform,
          messageId: turn.id,
          userId: where.userId,
        });
        if (requestId !== null) {
          const now = this.#turn(turn.id) ?? turn;
          this.#keep({ ...now, requests: [requestId, ...now.requests] });
        }
      }
      const {
        models: [model],
      } = await modelSettings(this.env);
      if (model === undefined) {
        throw modelErrors.create("model.no_provider");
      }
      const chat = await this.#conversation.turnChat(where.userId);
      const over = await this.#conversation.turn(
        chat,
        { title: "", make: null },
        { text: turn.text, model },
        { turnId: turn.id }
      );
      if (over.end.outcome === "waiting") {
        return;
      }
      if (over.end.outcome !== "answered") {
        end = { line: "failed" };
      }
    } catch (error) {
      const line = lineFor(error);
      log.warn("channel.turn_refused", { line, ...errorFields(error) });
      end = { line };
    } finally {
      this.#typing?.();
    }
    this.#decide(end);
    await this.#advance();
  }

  /**
   * Decides what the turn under way ended in, once: `end`'s line, or the
   * answer the transcript holds since the last post, or the line that
   * something went wrong when it holds none. Posted next (`#finish`).
   */
  #decide(end?: { line: "busy" | "removed" | "failed" }): void {
    const current = this.#current();
    if (
      current === undefined ||
      current.state !== "running" ||
      this.#conversation.erased()
    ) {
      return;
    }
    const { transcript } = this.#conversation;
    const through = transcript.lastId;
    const said = transcript.saidSince(this.#postedThrough(), through).trim();
    this.#keep({
      ...current,
      state: "ending",
      end:
        end === undefined && said !== ""
          ? { kind: "answer", through }
          : { kind: "line", line: end?.line ?? "failed", through },
    });
  }

  /**
   * Posts what turn `turn` ended in, each part once it is the next one
   * (`posted`), marked right after the platform took it; the turn is done
   * then. Whether it is: a post that failed is tried again by the alarm,
   * at most `postTriesMost` times, after which what it would say is given
   * up, so the conversation goes on.
   */
  async #finish(turn: ChannelTurn): Promise<boolean> {
    const { end } = turn;
    if (end === undefined) {
      return false;
    }
    // The card's last update goes before its end.
    await this.#writer.updating;
    const where = await this.#place();
    const poster = await channelPoster(
      this.env,
      where.platform,
      where.threadId
    );
    const ref = this.#conversation.ref();
    const answered = end.kind === "answer";
    const requestId = turn.requests[0] ?? null;
    const said = answered
      ? this.#conversation.transcript
          .saidSince(this.#postedThrough(), end.through)
          .trim()
      : "";
    const steps: (() => Promise<void>)[] = [
      // The answer, or the line, as the card it was written into where
      // there is one.
      async () => {
        if (answered) {
          await this.#postSaid(turn, said, {
            rate:
              requestId !== null && where.platform === "teams"
                ? requestId
                : undefined,
          });
          return;
        }
        const line = say(end.line, turn.locale);
        await this.#postSaid(turn, "", { line });
      },
      // The memories it saved, each on its notice with Undo, however it
      // ended: one the platform refuses is retired (remembered.ts).
      async () => {
        await postRemembered(
          this.env,
          {
            platform: where.platform,
            userId: where.userId,
            locale: turn.locale,
            remembered: turn.saved,
          },
          async (notice) => {
            await poster.post(notice);
          }
        );
        this.#keep({ ...(this.#turn(turn.id) ?? turn), saved: [] });
      },
      // The writes it held and still wait, on one card.
      async () => {
        await postHeld(
          this.env,
          {
            chat: ref,
            userId: where.userId,
            platform: where.platform,
            locale: turn.locale,
            requestId,
            check: turnCheckOf(this.#conversation.runs.gathered(turn.id).reads),
          },
          poster.conversation,
          turn.since ?? 0
        );
      },
      // The starts it offered, and, in their direct message alone, the
      // offer to connect their own Microsoft 365, once a day.
      async () => {
        if (!answered) {
          return;
        }
        const { postOffers } = await import("./channels/workflow-offers.ts");
        await postOffers(
          this.env,
          poster.conversation,
          { chat: ref, requestId, platform: where.platform },
          turn.locale
        );
        if (where.direct) {
          await offerConnectOwn(this.env, poster.conversation, {
            userId: where.userId,
            platform: where.platform,
            question: turn.text,
            locale: turn.locale,
          });
        }
      },
      // Its requests settled, sorted first when it answered.
      async () => {
        const { calls } = this.#conversation.runs.gathered(turn.id);
        const ended = answered
          ? "answered"
          : endOfLine[end.kind === "line" ? end.line : "failed"];
        if (answered) {
          await countAnswered(
            this.env,
            where.platform,
            Date.now() - (turn.since ?? Date.now())
          );
        } else {
          const signal =
            signalOfLine[end.kind === "line" ? end.line : "failed"];
          if (signal !== null) {
            await countSignal(this.env, where.platform, signal);
          }
        }
        for (const id of turn.requests) {
          // oxlint-disable-next-line no-await-in-loop -- few, in order
          await heardRequest(this.env, id, { calls });
          const sorted =
            answered && said !== ""
              ? // oxlint-disable-next-line no-await-in-loop -- few, in order
                await sortRequest(this.env, {
                  userId: where.userId,
                  platform: where.platform,
                  message: turn.text,
                  answer: said,
                  judge: answerDecides(ended, heardFrom(calls)),
                })
              : null;
          // oxlint-disable-next-line no-await-in-loop -- few, in order
          await settleRequest(this.env, id, { ended, calls, sorted });
        }
      },
    ];
    for (let at = turn.posted; at < steps.length; at += 1) {
      try {
        // oxlint-disable-next-line no-await-in-loop -- in order
        await steps[at]?.();
      } catch (error) {
        log.warn("channel.post_failed", {
          channelConversation: this.ctx.id.name,
          step: at,
          ...errorFields(error),
        });
        // oxlint-disable-next-line no-await-in-loop -- once, then the alarm
        if (await this.#later(turn.id)) {
          return false;
        }
      }
      this.#conversation.stillHere();
      const now = this.#turn(turn.id) ?? turn;
      this.#keep({ ...now, posted: at + 1, tries: 0 });
    }
    this.ctx.storage.transactionSync(() => {
      // Kept as done, so a repeat of its message does nothing; its words
      // are the transcript's.
      this.#keep({ ...(this.#turn(turn.id) ?? turn), state: "done", text: "" });
      this.ctx.storage.kv.delete(currentKey);
    });
    return true;
  }

  /**
   * Posts `said`, what the turn said since the last post, whole and inert
   * on as many cards as it takes (or `line`), the first as the card it was
   * written into where there is one, and moves the cursor past it.
   */
  async #postSaid(
    turn: ChannelTurn,
    said: string,
    { rate, line }: { rate?: string | undefined; line?: string }
  ): Promise<void> {
    const where = await this.#place();
    const poster = await channelPoster(
      this.env,
      where.platform,
      where.threadId
    );
    // A line goes on a card only where it ends the card written into.
    const card = this.#turn(turn.id)?.card;
    let parts: Parameters<typeof poster.post>[0][] = [];
    if (line !== undefined) {
      parts = [card === undefined ? line : lineCard(line)];
    }
    if (line === undefined && said !== "") {
      parts = answerCards({
        locale: turn.locale,
        text: said,
        platform: where.platform,
        rate,
      });
    }
    const [first, ...rest] = parts;
    if (first !== undefined) {
      let edited = false;
      if (card !== undefined) {
        try {
          await poster.edit(card, first);
          edited = true;
        } catch (error) {
          // Posted whole instead: never a card left half written.
          log.warn("channel.card_update_refused", errorFields(error));
        }
      }
      if (!edited) {
        await poster.post(first);
      }
    }
    for (const part of rest) {
      // oxlint-disable-next-line no-await-in-loop -- in order
      await poster.post(part);
    }
    this.#conversation.stillHere();
    const now = this.#turn(turn.id) ?? turn;
    const { card: _done, ...without } = now;
    this.ctx.storage.transactionSync(() => {
      this.#keep(without);
      this.ctx.storage.kv.put(
        postedKey,
        now.end?.through ?? this.#conversation.transcript.lastId
      );
    });
    this.#writer.shown = "";
  }

  /**
   * The step `step` of the turn under way waits on its person
   * (`ChatHost.parked`): what it said since the last post, then the card
   * of the writes it held, once a step (`#postParked`).
   */
  #parked(step: string): void {
    const current = this.#current();
    if (current === undefined || current.parked.includes(step)) {
      return;
    }
    this.#typing?.();
    this.#keep({ ...current, park: step });
    void this.#advance();
  }

  /** Posts the card of `turn`'s step that waits. Whether it went up. */
  async #postParked(turn: ChannelTurn): Promise<boolean> {
    const step = turn.park;
    if (step === undefined) {
      return true;
    }
    try {
      await this.#writer.updating;
      const where = await this.#place();
      const poster = await channelPoster(
        this.env,
        where.platform,
        where.threadId
      );
      const { transcript } = this.#conversation;
      await this.#postSaid(
        turn,
        transcript.saidSince(this.#postedThrough(), transcript.lastId).trim(),
        {}
      );
      // The card whatever became of the words: the step waits on it.
      await postHeld(
        this.env,
        {
          chat: this.#conversation.ref(),
          userId: where.userId,
          platform: where.platform,
          locale: turn.locale,
          requestId: turn.requests[0] ?? null,
          check: turnCheckOf(this.#conversation.runs.gathered(turn.id).reads),
        },
        poster.conversation,
        turn.since ?? 0
      );
    } catch (error) {
      log.warn("channel.parked_unposted", errorFields(error));
      if (await this.#later(turn.id)) {
        return false;
      }
    }
    this.#conversation.stillHere();
    const now = this.#turn(turn.id) ?? turn;
    const { park: _posted, ...without } = now;
    this.#keep({ ...without, parked: [...now.parked, step], tries: 0 });
    return true;
  }

  /**
   * Has the alarm try turn `id`'s post again, later each time: false once
   * it was tried its most, and what it would say is given up.
   */
  async #later(id: string): Promise<boolean> {
    const turn = this.#turn(id);
    if (turn === undefined || this.#conversation.erased()) {
      return true;
    }
    const tries = turn.tries + 1;
    if (tries >= postTriesMost) {
      return false;
    }
    this.ctx.storage.transactionSync(() => {
      this.#keep({ ...turn, tries });
      this.ctx.storage.kv.put(
        wakeKey,
        Date.now() + postRetryMs * 2 ** (tries - 1)
      );
    });
    await this.#conversation.armChores();
    return true;
  }

  /**
   * The answer being written, as the turn shows it now: in a Teams direct
   * message, into the turn's card, posted at the first words, its ID kept
   * right after Teams took it, and edited with the latest words at most
   * every {@link updateEveryMs}; an update Teams refuses holds the next
   * one back, longer each time.
   */
  #stream(): void {
    const text = this.#conversation.shown.partial?.text ?? "";
    const current = this.#current();
    const where = this.#where;
    if (
      text === "" ||
      current?.state !== "running" ||
      current.park !== undefined ||
      where === undefined ||
      where.platform !== "teams" ||
      !where.direct
    ) {
      return;
    }
    this.#writer.pending = text;
    this.#writer.updating ??= this.#update(current.id, where);
  }

  /** Sends the card's updates, one at a time, while words wait. */
  async #update(id: string, where: ChannelThread): Promise<void> {
    const writer = this.#writer;
    try {
      const poster = await channelPoster(
        this.env,
        where.platform,
        where.threadId
      );
      while (writer.pending !== undefined) {
        const wait = writer.nextAt - Date.now();
        if (wait > 0) {
          // oxlint-disable-next-line no-await-in-loop -- one update at a time
          await scheduler.wait(wait);
        }
        const text = writer.pending;
        writer.pending = undefined;
        const turn = this.#turn(id);
        if (turn?.state !== "running" || turn.park !== undefined) {
          return;
        }
        const draft = draftCard(inTeams(text));
        if (draft.shown === writer.shown) {
          continue;
        }
        try {
          if (turn.card === undefined) {
            // oxlint-disable-next-line no-await-in-loop -- one update at a time
            const card = await poster.post(draft.posted);
            this.#keep({ ...(this.#turn(id) ?? turn), card });
            this.#typing?.();
          } else {
            // oxlint-disable-next-line no-await-in-loop -- one update at a time
            await poster.edit(turn.card, draft.posted);
          }
          writer.shown = draft.shown;
          writer.backOff = updateEveryMs;
          writer.nextAt = Date.now() + updateEveryMs;
        } catch (error) {
          log.warn("channel.card_update_refused", errorFields(error));
          writer.nextAt = Date.now() + writer.backOff;
          writer.backOff = Math.min(writer.backOff * 2, longestBackOffMs);
        }
      }
    } finally {
      writer.updating = undefined;
    }
  }

  /** Shows typing while the turn under way runs, until stopped. */
  #startTyping(): void {
    this.#typing?.();
    const show = async () => {
      try {
        const where = await this.#place();
        const poster = await channelPoster(
          this.env,
          where.platform,
          where.threadId
        );
        await poster.conversation.startTyping();
      } catch (error) {
        log.warn("channel.typing_failed", errorFields(error));
      }
    };
    void show();
    const timer = setInterval(() => {
      void show();
    }, typingEveryMs);
    this.#typing = () => {
      clearInterval(timer);
      this.#typing = undefined;
    };
  }

  /** The memories the turn under way saved, kept for their notices after its answer. */
  #said(messages: readonly Message[]): void {
    const saved = messages.flatMap((message) => {
      const memory =
        message.role === "toolResult" ? savedOf(message) : undefined;
      return memory === undefined ? [] : [memory];
    });
    if (saved.length === 0) {
      return;
    }
    const current = this.#current();
    if (current === undefined || this.#conversation.erased()) {
      const personId = personOfChannel(this.#conversation.ref().workspaceId);
      if (personId !== undefined) {
        this.ctx.waitUntil(
          retireUnseen(
            this.env,
            personId,
            "no_asker",
            saved.map(({ memory }) => memory)
          )
        );
      }
      return;
    }
    this.#keep({ ...current, saved: [...current.saved, ...saved] });
  }

  /**
   * Notes an answered turn of a direct message for its person's own Brain
   * (the `channel` producer, brain-sources.ts), once by its source:
   * never a thread others read.
   */
  async #captured(capture: {
    outcome: string;
    answerId: number | null;
    answeredAt: number;
  }): Promise<void> {
    const facts = await this.#conversation.factsOrNone();
    if (
      facts === undefined ||
      !answersAlone(facts) ||
      capture.outcome !== "answered" ||
      capture.answerId === null
    ) {
      return;
    }
    const { chatId } = this.#conversation.ref();
    const source = channelTurnSource(
      facts.personId,
      chatId,
      capture.answerId
    ).id;
    const id = uuidFromHash(
      await sha256Hex(`chat.channel_turn_noted:${source}`)
    );
    this.#conversation.keepEvent(
      auditEventSchema.parse({
        actor: { type: "system" },
        action: "chat.channel_turn_noted",
        target: { type: "channel_turn", id: source },
        detail: { workspace: this.#conversation.ref().workspaceId },
        id,
        at: new Date(capture.answeredAt).toISOString(),
        source: "core",
      })
    );
  }

  // Forgetting and erasing.

  /**
   * Marks the conversation gone, unless its turn works (`refusal`), with
   * `also` in the same step: pi's turn read and the mark kept with no
   * await between, so no turn starts after the check.
   */
  async #markGone(
    refusal: "agent.conversation_answering" | "agent.busy",
    also: () => void
  ): Promise<void> {
    const mark = (works: boolean) => {
      if (works || this.#conversation.live !== undefined) {
        throw agentErrors.create(refusal);
      }
      this.ctx.storage.transactionSync(() => {
        also();
        this.#conversation.markDeleting();
      });
    };
    if ((await this.#conversation.factsOrNone()) === undefined) {
      mark(false);
      return;
    }
    await this.#conversation.work((harness) => {
      mark(harness.activeTurn() !== undefined && !harness.waitsOnPerson());
    });
  }

  /**
   * Each step of forgetting the conversation, every one safe to repeat:
   * its turns erased from its person's own Brain, the writes held in it
   * declined at connect, what was granted or asked for in it revoked,
   * then everything it kept. The alarm tries again until it has.
   */
  async #forgetSteps(): Promise<void> {
    const kept = forgetSchema.safeParse(this.ctx.storage.kv.get(forgetKey));
    if (!kept.success) {
      return;
    }
    const { person, by } = kept.data;
    const ref = this.#conversation.ref();
    try {
      await eraseChannel(this.env, person.userId, ref.chatId);
      await this.env.CONNECT.declineChatActions({ person, ...ref });
      await revokeChatPermissions(
        this.env,
        { chat: ref },
        { userId: person.userId, actor: by },
        "chat_deleted"
      );
      await dropHeldStarts(this.env, { chat: ref });
      await this.#conversation.erase();
    } catch (error) {
      log.warn("channel.forget_failed", {
        channelConversation: this.ctx.id.name,
        ...errorFields(error),
      });
      await this.ctx.storage.setAlarm(Date.now() + postRetryMs * 30);
    }
  }

  // What it keeps.

  /** Whether this conversation is `personId`'s, by its name. */
  #isOf(personId: string): boolean {
    return personOfChannel(this.#conversation.ref().workspaceId) === personId;
  }

  /** Refuses anyone but the conversation's person, as no such chat. */
  #requireOf(personId: string): void {
    if (!this.#isOf(personId)) {
      throw agentErrors.create("agent.chat_not_found");
    }
  }

  /**
   * Where the conversation is, as its row says, read once a life;
   * refused as no such chat once it has none, or for anyone but its
   * person, when given.
   */
  async #place(personId?: string): Promise<ChannelThread> {
    if (personId !== undefined) {
      this.#requireOf(personId);
    }
    if (this.#where === undefined) {
      const row = await channelThreadAt(this.env, this.#conversation.ref());
      if (row === undefined) {
        throw agentErrors.create("agent.chat_not_found");
      }
      const { facts: _facts, ...where } = row;
      this.#where = where;
    }
    return this.#where;
  }

  #turn(id: string): ChannelTurn | undefined {
    const kept = turnSchema.safeParse(this.ctx.storage.kv.get(turnKey(id)));
    return kept.success ? kept.data : undefined;
  }

  #turns(): ChannelTurn[] {
    return [...this.ctx.storage.kv.list({ prefix: "turn:" })].flatMap(
      ([, value]) => {
        const kept = turnSchema.safeParse(value);
        return kept.success ? [kept.data] : [];
      }
    );
  }

  #keep(turn: ChannelTurn): void {
    this.ctx.storage.kv.put(turnKey(turn.id), turn);
  }

  #queue(): string[] {
    return queueSchema.safeParse(this.ctx.storage.kv.get(queueKey)).data ?? [];
  }

  #current(): ChannelTurn | undefined {
    const id = z.string().safeParse(this.ctx.storage.kv.get(currentKey)).data;
    return id === undefined ? undefined : this.#turn(id);
  }

  #postedThrough(): number {
    return z.int().safeParse(this.ctx.storage.kv.get(postedKey)).data ?? 0;
  }

  // What the conversation's agent and core ask of it through its tool
  // stubs (agent-conversation.ts), each the conversation's own, which
  // checks its person first (`ownedBy`) where it takes one: what is
  // reachable over RPC is what this class declares.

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

  async keepHeld(...args: Parameters<AgentConversation["keepHeld"]>) {
    return await this.#conversation.keepHeld(...args);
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

  async worked(...args: Parameters<AgentConversation["worked"]>) {
    return await this.#conversation.worked(...args);
  }

  async turnWorked(...args: Parameters<AgentConversation["turnWorked"]>) {
    return await this.#conversation.turnWorked(...args);
  }

  async heldSourcesOf(...args: Parameters<AgentConversation["heldSourcesOf"]>) {
    return await this.#conversation.heldSourcesOf(...args);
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

  async heldDecided(...args: Parameters<AgentConversation["heldDecided"]>) {
    await this.#conversation.heldDecided(...args);
  }

  async draftWritten(...args: Parameters<AgentConversation["draftWritten"]>) {
    await this.#conversation.draftWritten(...args);
  }

  async turnChecking(...args: Parameters<AgentConversation["turnChecking"]>) {
    await this.#conversation.turnChecking(...args);
  }
}
