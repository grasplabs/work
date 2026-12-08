import { agentErrors } from "@grasp-os/shared/agent";
import type { AuditActor } from "@grasp-os/shared/audit";
import type { ChatSavedMemory } from "@grasp-os/shared/brain-memories";
import type { ChatChannel } from "@grasp-os/shared/chat";
import { connectErrors } from "@grasp-os/shared/connect";
import type { ConnectionPerson } from "@grasp-os/shared/connect";
import { errorFields, log } from "@grasp-os/shared/log";
import type { PostableCard } from "chat";
import { z } from "zod";

import { heldCallOf } from "./agent-connections.ts";
import { AgentConversation, deleteOutside } from "./agent-conversation.ts";
import type {
  ConversationSurface,
  Said,
  TurnOver,
} from "./agent-conversation.ts";
import { chatAgentId } from "./agent-scope.ts";
import { doublingMs } from "./backoff.ts";
import { turnNotedEvent } from "./brain-next-origins.ts";
import { channelThreadAt } from "./channel-threads.ts";
import {
  afterAnswers,
  channelPoster,
  heldCards,
  lineFor,
  lineForFailure,
  refusalOf,
  typingIn,
} from "./channels/answer.ts";
import type {
  ChannelPoster,
  PostedAnswer,
  RefusedLine,
} from "./channels/answer.ts";
import {
  answerCards,
  heldWritesCard,
  rememberedCard,
} from "./channels/cards.tsx";
import type { HeldWritesCard } from "./channels/cards.tsx";
import { chatState } from "./channels/connect-own.ts";
import type { Conversation } from "./channels/connect-own.ts";
import { endedCard, pressedKey } from "./channels/press.ts";
import { countSignal } from "./channels/signals.ts";
import { takeRequest } from "./channels/stephen-requests.ts";
import { channelLocales, say } from "./channels/words.ts";
import type { ChannelLocale } from "./channels/words.ts";
import type { ToolCall } from "./chat-tool-events.ts";
import { answersAlone } from "./chat-turn.ts";
import { ConversationObject } from "./conversation-object.ts";
import { modelFailureOf } from "./models.ts";
import { packagesDecidedNote } from "./packages/requests.ts";
import { personOfChannel } from "./personal-workspace.ts";
import { retireUnseen } from "./unseen-memories.ts";

// A person's conversation with the platform's assistant in a chat app
// thread (Teams, Slack): their direct message, or their own one for a
// group chat or channel thread, never a chat in Grasp. Its agent runs on
// pi as a chat's does (`AgentConversation`), which keeps the conversation
// and whether a turn works; a message sent while a turn works joins it
// (`ask`).
//
// Posting is the object's, as the Chat SDK keeps no message's ID past a
// request and retries no post, and neither platform can be asked what a
// bot posted. What was said is the outbox: the object keeps only how far
// it posted it, and posts what the conversation said after that
// (`#deliver`), so a restart, a retry or a second call goes on from there
// and nothing it keeps can disagree with pi. What it keeps:
// - `posted`: the transcript's message up to which what was said, and the
//   notices of the memories saved there, are posted, and the cards of a
//   long answer posted so far. Moved only once the platform took a post:
//   a post that failed in a way that may still have reached it is sent
//   again, a rare card twice rather than one lost.
// - `heldShown`: the held writes already on a card of the turn, by their
//   IDs, and the turn.
// - `heldCards`: each card of a connection's writes posted, by the
//   platform's ID for its message, with what it shows, until it shows how
//   they ended (`#editEnded`).
// - `heldEnded`: the writes the conversation waited on that ended since,
//   by their IDs, whose cards are still to show it.
// - its delivery mark (delivery-marks.ts, `postsDestination`): that
//   delivery is due, and since when posts fail: one alarm at it. A post
//   refused for a while makes it the time to try again, and nothing is
//   posted before then; else delivery goes at once, and the alarm, a
//   minute on, only for an object that stopped first.
// Each is written behind one check that the conversation is still there
// (`#write`), by one delivery at a time. Offers, counts and settling a
// request follow an answer once, best effort: a restart in between loses
// them.

/**
 * A post refused for a while (a rate limit, a network error, a 5xx) is
 * tried again after its `retryAfter`, else after 2 s, doubling to 60 s,
 * each spread by up to half, for ten minutes: Teams refusing that long is
 * the one way its person hears nothing back, so they get the line that
 * something went wrong, where it can still be posted.
 */
const retryFirstMs = 2000;
const retryMostMs = 60_000;
const retryWindowMs = 10 * 60_000;

const postedKey = "posted";
const heldShownKey = "heldShown";
const heldCardsKey = "heldCards";
const heldEndedKey = "heldEnded";
/**
 * The line owed for what a stop dropped unanswered (`#droppedLine`): its
 * language, and the last message of the turn that stopped (`at`), once
 * that turn settled. It goes after that turn's own words and before any
 * newer turn's.
 */
const droppedLineKey = "droppedLine";

const droppedLineSchema = z.strictObject({
  locale: z.enum(channelLocales),
  at: z.int().nonnegative().optional(),
});
const forgetKey = "forget";

/** The thread as the object posts to it (`DeliveryMarks`). */
const postsDestination = "posts";

/**
 * The memories saved in the conversation whose notices were never posted,
 * as it was marked gone (`#markGone`): retired as it is erased.
 */
const unseenKey = "unseen";
const unseenSchema = z.array(z.string());

const postedSchema = z.strictObject({
  after: z.int().optional(),
  /** A long answer half posted: where what it answers ends, and its cards posted. */
  part: z.strictObject({ upTo: z.int(), sent: z.int().positive() }).optional(),
});
type Posted = z.infer<typeof postedSchema>;

const heldShownSchema = z.strictObject({
  /** The turn, by its ID (`ChatCodeRuns.latestTurn`). */
  turn: z.string(),
  ids: z.array(z.string()),
});

const heldCardsSchema = z.array(
  z.strictObject({
    messageId: z.string().min(1),
    /** What it shows (cards.tsx `heldWritesCards`), as it was posted. */
    shows: z.custom<HeldWritesCard>(),
  })
);
type HeldCards = z.infer<typeof heldCardsSchema>;

const heldEndedSchema = z.array(z.string());

/** A member's message as the door hands it over (channels/answer.ts). */
export const channelMessageSchema = z.strictObject({
  personId: z.string().min(1),
  /** The platform's ID for it: its question's ID in its turn. */
  messageId: z.string().min(1).max(512),
  text: z.string().min(1),
  locale: z.enum(channelLocales),
  /** Whether it is one of Stephen's requests (no: a question asked again). */
  request: z.boolean(),
});

/**
 * A question's key in its conversation: the language it was asked in and
 * its request (stephen-requests.ts), kept with it by pi.
 */
const keyOf = (locale: ChannelLocale, request: string | null): string =>
  request === null ? locale : `${locale} ${request}`;

/** What `key` (`keyOf`) says: its language, and its request. */
const askedBy = (
  key: string | null
): { locale: ChannelLocale; request: string | null } => {
  const [locale, ...request] = (key ?? "").split(" ");
  return {
    locale: channelLocales.find((each) => each === locale) ?? "en",
    request: request.length === 0 ? null : request.join(" "),
  };
};

/** A spread of 0 to 1 for `seed`, the same each time: no clock or chance a test can't hold. */
const spreadOf = (seed: string): number => {
  const modulus = 1_000_003;
  let hash = 0;
  for (const char of seed) {
    hash = (hash * 31 + (char.codePointAt(0) ?? 0)) % modulus;
  }
  return hash / modulus;
};

/**
 * What `said` posts on `platform`, in the language its first answer's
 * question was asked in: its answers' words, on as many cards as they
 * take, a rating on a Teams answer whose turn ended, then `line`, then
 * the notice of each memory saved there, with Undo (each with its memory).
 */
const partsOf = (
  said: Said,
  line: RefusedLine | undefined,
  platform: ChatChannel
): {
  locale: ChannelLocale;
  parts: { part: string | PostableCard; saved?: ChatSavedMemory }[];
} => {
  const { locale } = askedBy(said.answers[0]?.key ?? said.asking?.key ?? null);
  const text = said.answers
    .map((answer) => answer.text)
    .filter((each) => each !== "")
    .join("\n\n");
  const rated = said.answers.find((answer) => answer.ended);
  const rate =
    platform === "teams" && rated !== undefined
      ? askedBy(rated.key).request
      : null;
  return {
    locale,
    parts: [
      ...(text === ""
        ? []
        : answerCards({
            locale,
            text,
            platform,
            ...(rate === null ? {} : { rate }),
          })
      ).map((part) => ({ part })),
      ...(line === undefined ? [] : [{ part: say(line, locale) }]),
      ...said.saved.map(({ memory }) => ({
        part: rememberedCard({ locale, platform, saved: memory }),
        saved: memory,
      })),
    ],
  };
};

const forgetSchema = z.strictObject({
  person: z.custom<ConnectionPerson>(),
  by: z.custom<AuditActor>(),
});

type Row = NonNullable<Awaited<ReturnType<typeof channelThreadAt>>>;

export class ChannelConversation extends ConversationObject {
  #row: Row | undefined;

  /** The delivery under way (`#deliverNow`), which the next waits for. */
  #delivering: Promise<void> = Promise.resolve();

  /**
   * Forgetting's steps under way (`#forgetSteps`), which any other ask of
   * them waits for. In memory: after a restart the alarm runs them again.
   */
  #forgetting: Promise<void> | undefined;

  #typing: (() => void) | undefined;

  /**
   * How this object's turns ended, by their question's key, until their
   * answers are posted: what their code did, all of it, and the last one's
   * line other than that something went wrong. In memory: a restart loses
   * only these; what was posted is kept in the message's request.
   */
  readonly #ends = new Map<string, { calls: ToolCall[]; line?: RefusedLine }>();

  /** Answers posted whose offers, counts and requests are still to go (`#afterAnswers`). */
  #owed: (PostedAnswer & { key: string | null; reached: boolean })[] = [];

  readonly #surface: ConversationSurface = {
    changed: () => {
      // Nothing is shown while it is written: each answer goes whole.
    },
    turnStarted: () => {
      this.#stopTyping();
      this.#typing = typingIn({
        startTyping: async () => {
          const thread = await this.#poster();
          await thread.startTyping();
        },
      });
    },
    settled: () => {
      this.#stopTyping();
      // Where the turn that stopped ended, read as it settles: its own
      // words go before the line owed for what it dropped.
      const owed = this.#droppedOwed();
      if (owed !== undefined && owed.at === undefined) {
        this.ctx.storage.kv.put(droppedLineKey, {
          ...owed,
          at: this.conversation.shownUpTo(),
        });
      }
      this.#deliver();
    },
    parked: () => {
      this.#stopTyping();
      this.#deliver();
    },
    heldEnded: (id) => {
      // Its card, if one shows it, is edited to how it ended: kept whether
      // or not one is kept yet, as a card on its way to the platform as
      // the change ends is kept only once the platform took it; the pass
      // that edits forgets it either way (`#editEnded`).
      if (this.conversation.erased()) {
        return;
      }
      const ended = this.#heldEnded();
      if (!ended.includes(id)) {
        this.ctx.storage.kv.put(heldEndedKey, [...ended, id]);
      }
      this.#deliver();
    },
    // What its person sent while the turn worked that a stop dropped goes
    // unanswered: they are told so once, in the language they sent it in
    // (`#droppedLine`).
    dropped: (questions) => {
      this.ctx.storage.kv.put(droppedLineKey, {
        locale: askedBy(questions[0]?.key ?? null).locale,
      });
      this.#deliver();
    },
    factsOf: async (ref) => {
      this.#row = await channelThreadAt(this.ownEnv, ref);
      return this.#row?.facts;
    },
    captured: async ({ outcome, answerId, answeredAt }) => {
      // Only a direct message's, for its person's own Brain.
      const facts = await this.conversation.factsOrNone();
      if (
        facts === undefined ||
        !answersAlone(facts) ||
        outcome !== "answered" ||
        answerId === null
      ) {
        return;
      }
      const { chatId, workspaceId } = this.conversation.ref();
      this.conversation.keepEvent(
        await turnNotedEvent({
          producer: "channel",
          personId: facts.personId,
          chatId,
          answerId,
          answeredAt,
          workspace: workspaceId,
        })
      );
    },
    turnLost: async () => {
      this.#deliver();
      await Promise.resolve();
    },
    chores: async () => {
      await this.#deliverNow();
    },
    erasing: async () => {
      // Saved, their notices never posted: nobody will see them now. Read
      // as it was marked gone (`#markGone`), as pi is closed by now.
      const personId = personOfChannel(this.conversation.ref().workspaceId);
      const unseen = unseenSchema.safeParse(this.ctx.storage.kv.get(unseenKey));
      if (personId !== undefined && unseen.success) {
        await retireUnseen(this.ownEnv, personId, "no_asker", unseen.data);
      }
    },
    ended: () => {
      this.#stopTyping();
    },
  };

  protected readonly conversation = new AgentConversation(
    this.ctx,
    this.ownEnv,
    this.#surface
  );

  /**
   * Asks `message`, from the person this conversation is (the door
   * verified who wrote and where), and returns once the conversation has
   * it: joined to the turn under way, or in pi as a turn of its own.
   * Refused with why a turn can't start; as no such chat for anyone else,
   * and once forgotten or erased.
   */
  async receive(sent: unknown): Promise<void> {
    const message = channelMessageSchema.parse(sent);
    this.#requireOf(message.personId);
    // Its facts kept, and its tables made, before anything of it is.
    if ((await this.conversation.factsOrNone()) === undefined) {
      throw agentErrors.create("agent.chat_not_found");
    }
    const { platform, userId } = await this.#place();
    const request = message.request
      ? await takeRequest(this.ownEnv, {
          platform,
          messageId: message.messageId,
          userId,
        })
      : null;
    const chat = await this.conversation.turnChat(userId);
    const key = keyOf(message.locale, request);
    try {
      await this.conversation.ask(
        chat,
        { title: "", make: null },
        { text: message.text },
        { id: message.messageId, key },
        (_turnId, end) => {
          this.#ended(key, end);
        }
      );
    } catch (error) {
      // A turn of its own that failed before pi had the question: its
      // typing stops, and the door says why.
      if (this.conversation.live === undefined) {
        this.#stopTyping();
      }
      throw error;
    }
  }

  /**
   * Forgets the conversation for `personId`, its person, as `by` asked
   * (Settings › Forget chat apps, channel-threads.ts): refused while its
   * turn works (`agent.conversation_answering`), and while it is being
   * forgotten already (`agent.delete_under_way`); one that waits on its
   * person stops. It then deletes itself, again by the alarm until done:
   * refused with why should that fail now, so its row stays for its
   * person's erasure to find. False, with nothing written, for one
   * already erased: nothing of it is left to forget.
   */
  async forget(
    personId: string,
    person: ConnectionPerson,
    by: AuditActor
  ): Promise<boolean> {
    this.#requireOf(personId);
    const underWay = () => {
      if (this.ctx.storage.kv.get(forgetKey) !== undefined) {
        throw agentErrors.create("agent.delete_under_way");
      }
    };
    underWay();
    if (this.conversation.erased()) {
      return false;
    }
    // Checked again in the step that marks it: of two at once, one goes.
    await this.#markGone("agent.conversation_answering", () => {
      underWay();
      this.ctx.storage.kv.put(forgetKey, { person, by });
    });
    // At once, as a chat's deletion is; again by the alarm should it fail
    // or the object stop, never beside this call (`#forgetSteps`).
    await this.ctx.storage.setAlarm(Date.now() + retryMostMs);
    await this.#forgetSteps();
    return true;
  }

  /**
   * Erases the conversation for its person's erasure (person-erasure.ts,
   * whose own steps take what lives outside it): refused while its turn
   * works (`agent.busy`); one that waits on its person stops.
   */
  async eraseFor(personId: string): Promise<void> {
    this.#requireOf(personId);
    if (!this.conversation.erased()) {
      await this.#markGone("agent.busy");
    }
    await this.conversation.erase();
  }

  override async alarm(): Promise<void> {
    if (this.ctx.storage.kv.get(forgetKey) === undefined) {
      await this.conversation.alarm();
      return;
    }
    try {
      // The steps under way, if they are: waited for, never run beside.
      await this.#forgetSteps();
    } catch {
      // Tried again by the alarm its steps set.
    }
  }

  /** A turn this object started ended, or its step waits on its person. */
  #ended(key: string, end: TurnOver | { stopped: unknown }): void {
    let line: RefusedLine | undefined;
    if ("stopped" in end) {
      line = lineFor(end.stopped);
    } else if (end.end.outcome === "failed") {
      // Its error is the gateway's sentence, which names the code it failed with.
      line = lineForFailure(modelFailureOf(end.end.error));
    }
    // Every turn that answers the message adds what it did, until its
    // answers are posted: a turn after one whose answer is still to go
    // never takes that one's calls from its request (`heardRequest`).
    const before = this.#ends.get(key)?.calls ?? [];
    this.#ends.set(key, {
      calls: "stopped" in end ? before : [...before, ...end.end.calls],
      ...(line === undefined || line === "failed" ? {} : { line }),
    });
    this.#stopTyping();
    this.#deliver();
  }

  #stopTyping(): void {
    this.#typing?.();
    this.#typing = undefined;
  }

  /**
   * Asks for delivery: at once, unless a refused post waits for a later
   * time, which stands; kept due, with the alarm a minute on, should the
   * object stop first. Never throws.
   */
  #deliver(): void {
    if (this.conversation.erased()) {
      return;
    }
    try {
      // Changed every time, so a pass under way keeps it (`#pass`).
      this.#write(() => {
        this.conversation.marks.due(postsDestination, Date.now() + retryMostMs);
      });
    } catch (error) {
      // Delivered all the same: only the alarm, should it stop, is lost.
      log.warn("channel.delivery_unmarked", {
        channelConversation: this.ctx.id.name,
        ...errorFields(error),
      });
    }
    this.ctx.waitUntil(this.#deliverNow());
  }

  /** Delivers what is due, after the delivery under way. Never rejects. */
  async #deliverNow(): Promise<void> {
    const before = this.#delivering;
    const run = (async () => {
      await before;
      try {
        await this.conversation.armChores();
        await this.#pass();
      } catch (error) {
        log.error("channel.delivery_unkept", {
          channelConversation: this.ctx.id.name,
          ...errorFields(error),
        });
      }
    })();
    this.#delivering = run;
    await run;
  }

  /**
   * Posts what is due (asked for, or kept in its mark, `postsDestination`), never before
   * the time a refused post waits for, as far as the turn has gone:
   * nothing while it works; what it said, the cards of the writes it holds
   * and the notices of what it saved while its step waits on its person or
   * once it settled; and, whatever the turn does, each card of writes that
   * ended edited to how they did. Done, the next delivery is due only when
   * asked for since it began, or when it stopped short of all that was
   * said. A post refused for a while is tried again later (`#later`).
   */
  async #pass(): Promise<void> {
    const due = this.conversation.marks.of(postsDestination);
    if (
      due === undefined ||
      (due.failing !== undefined && due.at > Date.now()) ||
      this.conversation.erased()
    ) {
      return;
    }
    try {
      const where = await this.#place();
      const thread = await this.#poster();
      const state = await this.conversation.settled();
      // Read with nothing awaited before how far the transcript went is: a
      // turn that started meanwhile is never taken as ended.
      const upTo = this.conversation.shownUpTo();
      let more = false;
      if (state !== "running") {
        const from = this.#posted().after;
        // The line owed for what a stop dropped goes after the stopped
        // turn's own words, and before a newer turn's answer in this pass.
        const owed = this.#droppedOwed();
        if (owed?.at !== undefined && owed.at < upTo) {
          await this.#postSaid(true, owed.at, where, thread);
          await this.#droppedLine(thread);
        }
        await this.#postSaid(state === "settled", upTo, where, thread);
        // Moved on, short of all that was said (the rest of a long answer
        // cut short, or a failed question's line): what follows is due
        // next. One stopped before a question of a turn that goes on waits
        // for that turn's end.
        const posted = this.#posted().after;
        more =
          posted !== from &&
          (posted ?? 0) < (await this.conversation.transcript.lastId());
        // Cards that can't go now hold back nothing that follows the
        // answer: tried again after it.
        let held: { error: unknown } | undefined;
        try {
          await this.#postHeld(where, thread);
        } catch (error) {
          held = { error };
        }
        await this.#afterAnswers(where, thread);
        // Owed for the turn that ended last: after all it said.
        await this.#droppedLine(thread);
        if (held !== undefined) {
          throw held.error;
        }
      }
      // Whatever the turn does now: a write it held ended.
      await this.#editEnded(where, thread);
      // Done, and failing no more: due again only if asked for since.
      this.#write(() => {
        this.conversation.marks.done(postsDestination, due);
      });
      if (more) {
        this.#deliver();
      }
    } catch (error) {
      if (!this.conversation.erased()) {
        await this.#later(error);
      }
    }
  }

  /**
   * Posts what the conversation said after `posted`, up to message `upTo`,
   * that is final now (`AgentConversation.said`): each question's answer
   * once its turn has `ended`, else what its step said before it waits on
   * its person, on as many cards as it takes; then the line for a question
   * its ended turn gave no words. `posted` moves past each card the
   * platform took.
   */
  async #postSaid(
    ended: boolean,
    upTo: number,
    where: Row,
    thread: ChannelPoster
  ): Promise<void> {
    let posted = this.#posted();
    const said = await this.conversation.said(
      posted.after,
      posted.part?.upTo ?? upTo,
      ended
    );
    const last = said.answers.at(-1);
    const line = said.unanswered
      ? (this.#ends.get(last?.key ?? "")?.line ?? "failed")
      : undefined;
    const { locale, parts } = partsOf(said, line, where.platform);
    let reached = true;
    for (let at = posted.part?.sent ?? 0; at < parts.length; at += 1) {
      const { part, saved } = parts[at] ?? {};
      if (part !== undefined) {
        // oxlint-disable-next-line no-await-in-loop -- in order
        const took = await this.#sent(
          thread,
          part,
          locale,
          saved === undefined
        );
        if (saved === undefined) {
          reached &&= took !== false;
        } else if (took === false) {
          // Nobody sees it to undo it (GRA-1920).
          // oxlint-disable-next-line no-await-in-loop -- once, for this one
          await retireUnseen(this.ownEnv, where.userId, "card_refused", [
            saved.memory,
          ]);
        }
      }
      const next: Posted =
        at + 1 < parts.length
          ? { ...posted, part: { upTo: said.through, sent: at + 1 } }
          : { after: said.through };
      this.#keep(postedKey, next);
      posted = next;
    }
    if (parts.length === 0) {
      this.#keep(postedKey, { after: said.through });
    }
    this.#owed.push(
      ...said.answers
        .filter((answer) => answer.ended)
        .map((answer) => ({
          key: answer.key,
          request: askedBy(answer.key).request,
          question: answer.question,
          askedAt: answer.askedAt,
          text: answer.text,
          ...(answer === last && line !== undefined ? { line } : {}),
          reached,
        }))
    );
  }

  /**
   * Posts the cards of the writes the turn holds (the turn of its latest
   * code run, which holds them) that no card of it showed yet, each marked
   * shown once the platform took it, and a card of a connection's writes
   * kept, to show how they ended (`heldCards`). Of one it never will take, the
   * writes to an App are declined, and the turn that waits on the change
   * it shows stops. A write still waiting from before is
   * on the next turn's card again (`heldCards`), so it is never left
   * without one. A card warns of mail its writes were held after
   * (`ChatCodeRuns.mailed`), whichever turn's card it is.
   */
  async #postHeld(where: Row, thread: ChannelPoster): Promise<void> {
    const { runs } = this.conversation;
    const turn = runs.latestTurn();
    if (turn === undefined) {
      return;
    }
    const { asking } = await this.conversation.said(
      this.#posted().after,
      undefined,
      false
    );
    const { locale, request } = askedBy(asking?.key ?? null);
    // Read before what waits: only these can be known decided after it.
    const mailed = runs.mailed();
    const { cards, waiting, apps } = await heldCards(
      this.ownEnv,
      {
        chat: this.conversation.ref(),
        userId: where.userId,
        platform: where.platform,
        locale,
        requestId: request,
        mailed,
      },
      turn.since,
      this.#heldShown(turn.turnId)
    );
    for (const { card, shows, writes } of cards) {
      // Read as the card goes, nothing awaited between: whether it shows
      // the change a turn waits on now, whose end then says the line.
      const now = this.conversation.write.get();
      const parked = now !== undefined && writes.includes(now.id);
      // oxlint-disable-next-line no-await-in-loop -- in order: the card to confirm first
      const took = await this.#sent(thread, card, locale, !parked);
      if (took === false) {
        // Never taken, the same card refused again, and decided nowhere
        // else: its writes to an App declined; a change its turn still
        // waits on stops that turn, whose end declines it and says
        // something went wrong (`#giveUp`).
        // oxlint-disable-next-line no-await-in-loop -- once a card refused
        await this.#declineUnshown(
          where,
          writes.filter((id) => apps.includes(id))
        );
        const waits = this.conversation.write.get();
        if (waits !== undefined && writes.includes(waits.id)) {
          // Not its person's Stop: what it drops is said gone (`dropped`).
          // oxlint-disable-next-line no-await-in-loop -- once, then no card follows
          await this.conversation.abort(waits.turnId);
          return;
        }
      }
      this.#write(() => {
        // The turn as it is marked: its latest code run's.
        const marked = runs.latestTurn()?.turnId ?? turn.turnId;
        const shown = this.#heldShown(marked).filter((id) =>
          waiting.includes(id)
        );
        this.ctx.storage.kv.put(heldShownKey, {
          turn: marked,
          ids: [...shown, ...writes],
        });
        runs.forgetMailed(mailed.filter((id) => !waiting.includes(id)));
        // A card of writes to an App stays as it is: only a press edits it.
        if (
          took !== false &&
          took.id !== "" &&
          !writes.some((id) => apps.includes(id))
        ) {
          this.ctx.storage.kv.put(heldCardsKey, [
            ...this.#heldCards(),
            { messageId: took.id, shows },
          ]);
        }
      });
    }
  }

  /**
   * Edits in place each card kept (`heldCards`) that shows a write that
   * ended (`heldEnded`), once every write on it has, to how each did, as
   * connect's one record of it says, with no button left (press.ts
   * `endedCard`): decided in Grasp, declined as its turn stopped, or its
   * day over. A card its person pressed is its press's to edit, and is
   * left as that made it. A card shown so, pressed, or that the platform
   * or connect never will show so, is kept no more. Throws what may pass
   * later, the writes that ended kept to try again.
   */
  async #editEnded(where: Row, thread: ChannelPoster): Promise<void> {
    const ended = this.#heldEnded();
    if (ended.length === 0) {
      return;
    }
    const scope = {
      agentId: chatAgentId,
      personId: where.userId,
      ...this.conversation.ref(),
    };
    const cards = this.#heldCards().filter(({ shows }) =>
      shows.writes.some(({ id }) => ended.includes(id))
    );
    for (const { messageId, shows } of cards) {
      // oxlint-disable-next-line no-await-in-loop -- one card at a time
      const card = await this.#endedAs(scope, shows);
      if (card === null) {
        // One on it still waits: its own end edits it.
        continue;
      }
      // oxlint-disable-next-line no-await-in-loop -- see above
      const pressed = await chatState(this.ownEnv).get(
        pressedKey(where.platform, { threadId: where.threadId, messageId })
      );
      if (card !== undefined && pressed === null) {
        try {
          // oxlint-disable-next-line no-await-in-loop -- see above
          await thread.edit(messageId, heldWritesCard(card));
        } catch (error) {
          if (typeof refusalOf(error) === "object") {
            throw error;
          }
          log.warn("channel.card_edit_refused", {
            channelConversation: this.ctx.id.name,
            ...errorFields(error),
          });
        }
      }
      this.#write(() => {
        this.ctx.storage.kv.put(
          heldCardsKey,
          this.#heldCards().filter((each) => each.messageId !== messageId)
        );
      });
    }
    this.#write(() => {
      this.ctx.storage.kv.put(
        heldEndedKey,
        this.#heldEnded().filter((id) => !ended.includes(id))
      );
    });
  }

  /**
   * Card `shows` as it shows how its writes ended (press.ts `endedCard`):
   * null while one still waits; `undefined` for one connect has no record
   * of, which no card can show.
   */
  async #endedAs(
    scope: Parameters<typeof heldCallOf>[1],
    shows: HeldWritesCard
  ): Promise<HeldWritesCard | null | undefined> {
    try {
      const calls = await Promise.all(
        shows.writes.map(
          async ({ id }) => await heldCallOf(this.ownEnv, scope, id)
        )
      );
      return endedCard(shows, calls) ?? null;
    } catch (error) {
      if (connectErrors.codeOf(error) === "connect.pending_not_found") {
        return undefined;
      }
      throw error;
    }
  }

  /**
   * Declines the writes to an App `ids` of `where`'s person that no card
   * can show, as a Cancel would (held-app-calls.ts `declineHeldAppCall`),
   * each best effort.
   */
  async #declineUnshown(where: Row, ids: readonly string[]): Promise<void> {
    for (const id of ids) {
      try {
        // oxlint-disable-next-line no-await-in-loop -- one at a time, each recorded
        const row = await this.conversation.decideHeldAppCall(
          { userId: where.userId, staff: false },
          where.platform,
          id,
          { confirm: false },
          Date.now()
        );
        // oxlint-disable-next-line no-await-in-loop -- see above
        await this.conversation.heldAppCallDecided(
          where.userId,
          row,
          "declined"
        );
      } catch (error) {
        log.warn("channel.decline_failed", {
          channelConversation: this.ctx.id.name,
          ...errorFields(error),
        });
      }
    }
  }

  /** What follows the answers posted (`afterAnswers`), once, best effort. */
  async #afterAnswers(where: Row, thread: ChannelPoster): Promise<void> {
    const owed = this.#owed;
    this.#owed = [];
    if (owed.length === 0) {
      return;
    }
    const calls = owed.flatMap(({ key }) => {
      const end = this.#ends.get(key ?? "");
      this.#ends.delete(key ?? "");
      return end?.calls ?? [];
    });
    try {
      await afterAnswers(this.ownEnv, thread, {
        platform: where.platform,
        userId: where.userId,
        direct: where.direct,
        chat: this.conversation.ref(),
        locale: askedBy(owed[0]?.key ?? null).locale,
        answers: owed,
        calls,
        reached: owed.every(({ reached }) => reached),
      });
    } catch (error) {
      log.warn("channel.after_answers_failed", {
        channelConversation: this.ctx.id.name,
        ...errorFields(error),
      });
    }
  }

  /**
   * Posts `message`: the platform's ID for it once the platform took it,
   * false when it never will (`refusalOf`): nobody can read the
   * conversation, or it refused what the message says, and Stephen's line
   * that something went wrong goes instead when `line`, best effort.
   * Throws what may pass later.
   */
  async #sent(
    thread: ChannelPoster,
    message: string | PostableCard,
    locale: ChannelLocale,
    line: boolean
  ): Promise<{ id: string } | false> {
    try {
      const { id } = await thread.post(message);
      return { id };
    } catch (error) {
      const refusal = refusalOf(error);
      // Once a message, not each time it is tried again.
      if (this.conversation.marks.of(postsDestination)?.failing === undefined) {
        const { platform } = await this.#place();
        await countSignal(this.ownEnv, platform, "send_failed");
      }
      if (typeof refusal === "object") {
        throw error;
      }
      log.warn("channel.post_refused", {
        channelConversation: this.ctx.id.name,
        refusal,
        ...errorFields(error),
      });
      if (refusal === "refused" && line) {
        await this.#failedLine(locale, thread);
      }
      return false;
    }
  }

  /**
   * After a delivery that failed with `error` (a post refused for a while,
   * or what it reads out of reach): due again after the platform's
   * `retryAfter`, else after a pause that doubles. Past ten minutes of
   * failing, it gives up where its person can see it: the line that
   * something went wrong, where it can still be posted, and the rest
   * marked done, a memory whose notice wasn't posted retired.
   */
  async #later(error: unknown): Promise<void> {
    const refusal = refusalOf(error);
    const afterMs = typeof refusal === "object" ? refusal.afterMs : undefined;
    try {
      // How long it fails is read as it is kept, in the step that keeps
      // the next try: nothing written meanwhile is lost.
      let within = true;
      this.#write(() => {
        const failing = this.conversation.marks.failed(
          postsDestination,
          ({ since, tries }) => {
            within = Date.now() - since < retryWindowMs;
            const doubled = doublingMs(retryFirstMs, tries, retryMostMs);
            const spread = spreadOf(`${this.ctx.id.toString()}:${tries}`);
            // Given up past its window (`#giveUp`): due again in a minute,
            // should that fail first, never at a time already past.
            return within
              ? Math.max(afterMs ?? 0, doubled * (0.5 + spread / 2))
              : retryMostMs;
          }
        );
        log.warn("channel.delivery_failed", {
          channelConversation: this.ctx.id.name,
          tries: failing.tries,
          ...errorFields(error),
        });
      });
      await (within ? this.conversation.armChores() : this.#giveUp());
    } catch (error_) {
      // Its storage failed too, or it is gone: the alarm set before tries
      // again, in the object's own context.
      log.error("channel.delivery_stuck", {
        channelConversation: this.ctx.id.name,
        ...errorFields(error_),
      });
    }
  }

  /**
   * Gives delivery up after its window (`#later`): the line that something
   * went wrong, best effort, should anything said not be posted,
   * everything said so far marked posted, and every memory saved whose
   * notice wasn't posted retired. A change the turn waits on that no card
   * showed can be decided nowhere else (a chat app's isn't in the Inbox):
   * the turn stops, as its person's Stop would, and its end declines it
   * (`ChatHarness.#settle`) and says something went wrong. One its end
   * couldn't decline is declined by the next check of it.
   */
  async #giveUp(): Promise<void> {
    log.error("channel.delivery_given_up", {
      channelConversation: this.ctx.id.name,
    });
    // As it was as it gave up: one asked for since is still due.
    const seen = this.conversation.marks.of(postsDestination);
    const where = await this.#place();
    const unposted = await this.#unposted();
    // What a stop dropped is said no more after the turn's delivery is
    // given up: never after a later answer. A stop below says its own.
    this.#write(() => {
      this.ctx.storage.kv.delete(droppedLineKey);
    });
    const held = this.conversation.write.get();
    if (held !== undefined && !this.#heldShown(held.turnId).includes(held.id)) {
      await this.conversation.abort(held.turnId);
    } else if (this.#posted().part !== undefined || unposted.said) {
      await this.#failedLine(unposted.locale);
    }
    await retireUnseen(
      this.ownEnv,
      where.userId,
      "card_refused",
      unposted.saved.map(({ memory }) => memory.memory)
    );
    this.#write(() => {
      this.ctx.storage.kv.put(postedKey, { after: unposted.through });
      // Its cards of writes that ended stay as they were: no edit is tried
      // again, and they are kept no more.
      const ended = this.#heldEnded();
      this.ctx.storage.kv.put(
        heldCardsKey,
        this.#heldCards().filter(
          ({ shows }) => !shows.writes.some(({ id }) => ended.includes(id))
        )
      );
      this.ctx.storage.kv.delete(heldEndedKey);
      this.conversation.marks.done(postsDestination, seen);
    });
    this.#owed = [];
  }

  /**
   * All the conversation said after what is posted, past a failed question
   * too, where a pass stops (`answersAfter`): whether it said anything, the
   * memories saved, its last message, its first question's language, and
   * how far the transcript went as the read began.
   */
  async #unposted(): Promise<{
    said: boolean;
    saved: Said["saved"];
    through: number;
    locale: ChannelLocale;
    upTo: number;
  }> {
    const saved: Said["saved"] = [];
    let said = false;
    let locale: ChannelLocale | undefined;
    let { after } = this.#posted();
    // How far the transcript went as the read began (`shownUpTo`).
    const upTo = this.conversation.shownUpTo();
    const last = await this.conversation.transcript.lastId();
    do {
      // oxlint-disable-next-line no-await-in-loop -- a question after the other
      const part = await this.conversation.said(after, last, true);
      locale ??= askedBy(part.asking?.key ?? null).locale;
      said ||= part.answers.length > 0 || part.unanswered;
      saved.push(...part.saved);
      after = part.through;
    } while ((after ?? 0) < last);
    return { said, saved, through: after, locale, upTo };
  }

  /**
   * Posts the line owed for what its person sent while a turn worked that
   * the turn's stop dropped unanswered, once, best effort.
   */
  async #droppedLine(thread: ChannelPoster): Promise<void> {
    const locale = this.#droppedOwed()?.locale;
    if (locale === undefined) {
      return;
    }
    this.#write(() => {
      this.ctx.storage.kv.delete(droppedLineKey);
    });
    try {
      await thread.post(say("droppedUnanswered", locale));
    } catch (error) {
      log.warn("channel.dropped_line_refused", errorFields(error));
    }
  }

  /** The line owed for what a stop dropped (`droppedLineKey`), if one is. */
  #droppedOwed(): z.infer<typeof droppedLineSchema> | undefined {
    return droppedLineSchema.safeParse(this.ctx.storage.kv.get(droppedLineKey))
      .data;
  }

  /** Posts Stephen's line that something went wrong, best effort. */
  async #failedLine(
    locale: ChannelLocale,
    thread?: Conversation
  ): Promise<void> {
    try {
      await (thread ?? (await this.#poster())).post(say("failed", locale));
    } catch (error) {
      log.warn("channel.failed_line_refused", errorFields(error));
    }
  }

  /**
   * Marks the conversation gone, unless its turn works (`refusal`), with
   * `also` in the same step: pi's turn read and the mark kept with no
   * await between, so no turn starts after the check.
   */
  async #markGone(
    refusal: "agent.conversation_answering" | "agent.busy",
    also?: () => void
  ): Promise<void> {
    // A run parked on its person's decision works on nothing: it stops,
    // and what it waits on is declined (`#forgetOnce`, `deleteOutside`).
    const mark = (works: boolean, unseen: readonly string[]) => {
      if (works) {
        throw agentErrors.create(refusal);
      }
      this.ctx.storage.transactionSync(() => {
        also?.();
        this.ctx.storage.kv.put(unseenKey, unseen);
        this.conversation.markDeleting();
      });
    };
    if ((await this.conversation.factsOrNone()) === undefined) {
      mark(false, []);
      return;
    }
    for (;;) {
      // oxlint-disable-next-line no-await-in-loop -- again only when pi showed more meanwhile
      const { saved, upTo } = await this.#unposted();
      // oxlint-disable-next-line no-await-in-loop -- see above
      const marked = await this.conversation.work((harness) => {
        // What a turn showed meanwhile may hold a memory the read missed.
        if (this.conversation.shownUpTo() !== upTo) {
          return false;
        }
        mark(
          (harness.activeTurn() !== undefined ||
            this.conversation.live !== undefined) &&
            !harness.waitsOnPerson(),
          saved.map(({ memory }) => memory.memory)
        );
        return true;
      });
      if (marked) {
        return;
      }
    }
  }

  /**
   * Forgetting's steps, one run at a time: an ask while they run (the
   * alarm, due as `forget` marks it or after a minute of steps outside)
   * waits for that run and answers as it does. Two at once could both
   * decline the same held write at connect, the second recording a
   * refusal, and would both erase (`AgentConversation.erase`).
   */
  async #forgetSteps(): Promise<void> {
    this.#forgetting ??= (async () => {
      try {
        await this.#forgetOnce();
      } finally {
        this.#forgetting = undefined;
      }
    })();
    await this.#forgetting;
  }

  /**
   * Forgetting's steps, each safe to repeat: what lives outside the
   * conversation (`deleteOutside`), then everything it kept. Throws what
   * failed, once the alarm is set to try again.
   */
  async #forgetOnce(): Promise<void> {
    const kept = forgetSchema.safeParse(this.ctx.storage.kv.get(forgetKey));
    if (!kept.success) {
      return;
    }
    try {
      const ref = this.conversation.ref();
      await deleteOutside(this.ownEnv, {
        ref,
        ...kept.data,
        producer: "channel",
      });
      await this.conversation.erase();
    } catch (error) {
      log.warn("channel.forget_failed", {
        channelConversation: this.ctx.id.name,
        ...errorFields(error),
      });
      await this.ctx.storage.setAlarm(Date.now() + retryMostMs);
      throw error;
    }
  }

  /** Refuses anyone but the conversation's person, by its name. */
  #requireOf(personId: string): void {
    if (personOfChannel(this.conversation.ref().workspaceId) !== personId) {
      throw agentErrors.create("agent.chat_not_found");
    }
  }

  /** Its row, read once a life: refused as no such chat once it has none. */
  async #place(): Promise<Row> {
    this.#row ??= await channelThreadAt(this.ownEnv, this.conversation.ref());
    if (this.#row === undefined) {
      throw agentErrors.create("agent.chat_not_found");
    }
    return this.#row;
  }

  /** What posts in its thread. */
  async #poster(): Promise<ChannelPoster> {
    const where = await this.#place();
    return await channelPoster(this.ownEnv, where.platform, where.threadId);
  }

  /**
   * Writes what delivery keeps, in one step, only while the conversation
   * is still there: nothing comes back into one forgotten or erased.
   */
  #write(change: () => void): void {
    this.ctx.storage.transactionSync(() => {
      this.conversation.stillHere();
      change();
    });
  }

  /** Keeps `value` as `key` (`#write`): delivery goes one at a time (`#delivering`). */
  #keep(key: string, value: unknown): void {
    this.#write(() => {
      this.ctx.storage.kv.put(key, value);
    });
  }

  #posted(): Posted {
    return (
      postedSchema.safeParse(this.ctx.storage.kv.get(postedKey)).data ?? {}
    );
  }

  /** The cards of a connection's writes kept to show how they ended. */
  #heldCards(): HeldCards {
    return (
      heldCardsSchema.safeParse(this.ctx.storage.kv.get(heldCardsKey)).data ??
      []
    );
  }

  /** The writes that ended whose cards are still to show it, by their IDs. */
  #heldEnded(): string[] {
    return (
      heldEndedSchema.safeParse(this.ctx.storage.kv.get(heldEndedKey)).data ??
      []
    );
  }

  /** The writes on a card of `turn` (its ID), by their IDs. */
  #heldShown(turn: string): string[] {
    const kept = heldShownSchema.safeParse(
      this.ctx.storage.kv.get(heldShownKey)
    ).data;
    return kept?.turn === turn ? kept.ids : [];
  }

  /**
   * Holds a write to an App (`ConversationObject.holdAppCall`), kept as
   * held after mail its turn read, if it was: what its card warns of.
   */
  override async holdAppCall(
    ...args: Parameters<AgentConversation["holdAppCall"]>
  ) {
    const held = await super.holdAppCall(...args);
    this.conversation.runs.heldNow(held.id);
    return held;
  }

  /**
   * Tells its agent how the packages it asked for were decided
   * (packages/requests.ts), as a chat's Workspace tells a chat's: a notice
   * for its turn under way or its next. No turn starts.
   */
  async packagesDecided(
    personId: string,
    decision: "approved" | "denied"
  ): Promise<void> {
    this.#requireOf(personId);
    await this.conversation.note(
      packagesDecidedNote[decision],
      crypto.randomUUID()
    );
  }

  /**
   * Keeps card `messageId`, which shows `shows`, a card of a connection's
   * writes posted outside a delivery (press.ts `offerAgain`), as one
   * delivery posts (`heldCards`), so it is edited to how its writes ended
   * as any is; checked at once, should they have ended on its way.
   */
  cardShown(messageId: string, shows: HeldWritesCard): void {
    if (this.conversation.erased() || messageId === "") {
      return;
    }
    this.#write(() => {
      this.ctx.storage.kv.put(heldCardsKey, [
        ...this.#heldCards(),
        { messageId, shows },
      ]);
      const ended = this.#heldEnded();
      this.ctx.storage.kv.put(heldEndedKey, [
        ...ended,
        ...shows.writes.map(({ id }) => id).filter((id) => !ended.includes(id)),
      ]);
    });
    this.#deliver();
  }

  // Stephen's rules for its agent's code (agent-connections.ts), which a
  // chat in Grasp has none of; the rest it shares (`ConversationObject`).

  async keepRead(...args: Parameters<AgentConversation["keepRead"]>) {
    return await this.conversation.keepRead(...args);
  }

  async heldWriteRefusal(
    ...args: Parameters<AgentConversation["heldWriteRefusal"]>
  ) {
    return await this.conversation.heldWriteRefusal(...args);
  }
}
