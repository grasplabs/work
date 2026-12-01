import { agentErrors } from "@grasp-os/shared/agent";
import type { AuditActor } from "@grasp-os/shared/audit";
import type { ChatChannel } from "@grasp-os/shared/chat";
import type { ConnectionPerson } from "@grasp-os/shared/connect";
import { errorFields, log } from "@grasp-os/shared/log";
import { modelErrors } from "@grasp-os/shared/models";
import type { PostableCard } from "chat";
import { z } from "zod";

import {
  AgentConversation,
  deleteOutside,
  saidCursorSchema,
} from "./agent-conversation.ts";
import type {
  ConversationSurface,
  Said,
  TurnOver,
} from "./agent-conversation.ts";
import { turnNotedEvent } from "./brain-next-origins.ts";
import { channelThreadAt } from "./channel-threads.ts";
import {
  afterAnswers,
  channelPoster,
  heldCards,
  lineFor,
  refusalOf,
  typingIn,
} from "./channels/answer.ts";
import type { PostedAnswer, RefusedLine } from "./channels/answer.ts";
import { answerCards, rememberedCard } from "./channels/cards.tsx";
import type { Conversation } from "./channels/connect-own.ts";
import { countSignal } from "./channels/signals.ts";
import { takeRequest } from "./channels/stephen-requests.ts";
import { channelLocales, say } from "./channels/words.ts";
import type { ChannelLocale } from "./channels/words.ts";
import type { ToolCall } from "./chat-tool-events.ts";
import { answersAlone } from "./chat-turn.ts";
import { ConversationObject, holding } from "./conversation-object.ts";
import { modelSettings } from "./models.ts";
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
// - `posted`: what was said up to where is posted, and the cards of a
//   long answer posted so far. Moved only once the platform took a post:
//   a post that failed in a way that may still have reached it is sent
//   again, a rare answer twice rather than one lost.
// - `noticed`: the memories saved up to where have their notices posted.
// - `heldShown`: the held writes already on a card of the turn, by their
//   IDs, and the turn.
// - `deliverAt`: that delivery is due, and since when posts fail: one
//   alarm at it. A post refused for a while makes it the time to try
//   again, and nothing is posted before then; else delivery goes at once,
//   and the alarm, a minute on, only for an object that stopped first.
// Each moves forward only, written behind one check that the
// conversation is still there (`#write`), by one delivery at a time. The object never reads the
// transcript or its IDs: a point in what was said (`SaidCursor`) is the
// conversation's, kept and handed back as it is. Once the transcript is
// pi's own log, a point kept from before names nothing there, and the
// conversation goes on from the log's end: no answer is posted twice.
// Offers, counts and settling a request follow an answer once, best
// effort: a restart in between loses them.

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
const noticedKey = "noticed";
const heldShownKey = "heldShown";
const deliverAtKey = "deliverAt";
const forgetKey = "forget";

const postedSchema = z.strictObject({
  after: saidCursorSchema.optional(),
  /** A long answer half posted: where what it answers ends, and its cards posted. */
  part: z
    .strictObject({ upTo: saidCursorSchema, sent: z.int().positive() })
    .optional(),
});
type Posted = z.infer<typeof postedSchema>;

const deliverAtSchema = z.strictObject({
  at: z.number(),
  /** Since when posts fail, and how many tries failed. */
  failing: z.strictObject({ since: z.number(), tries: z.int() }).optional(),
});
type DeliverAt = z.infer<typeof deliverAtSchema>;

const heldShownSchema = z.strictObject({
  /** The turn, by its ID (`ChatCodeRuns.latestTurn`). */
  turn: z.string(),
  ids: z.array(z.string()),
});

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
 * take, a rating on a Teams answer whose turn ended, then `line`.
 */
const partsOf = (
  said: Said,
  line: RefusedLine | undefined,
  platform: ChatChannel
): { locale: ChannelLocale; parts: (string | PostableCard)[] } => {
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
          })),
      ...(line === undefined ? [] : [say(line, locale)]),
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
   * Whether delivery was asked for in this life since the last pass
   * began: the next pass goes then, as one whose `deliverAt` storage
   * didn't keep, and keeps `deliverAt`.
   */
  #asked = false;

  #typing: (() => void) | undefined;

  /**
   * How this object's turns ended, by their question's key, until their
   * answers are posted: what their code did, and a line other than that
   * something went wrong. In memory: a restart loses only these.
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
      this.#deliver();
    },
    parked: () => {
      this.#stopTyping();
      this.#deliver();
    },
    factsOf: async (ref) => {
      this.#row = await channelThreadAt(this.env, ref);
      return this.#row?.facts;
    },
    captured: async ({ outcome, answerId, answeredAt }) => {
      // Only a direct message's, for its person's own Brain.
      const facts = await this.#conversation.factsOrNone();
      if (
        facts === undefined ||
        !answersAlone(facts) ||
        outcome !== "answered" ||
        answerId === null
      ) {
        return;
      }
      const { chatId, workspaceId } = this.#conversation.ref();
      this.#conversation.keepEvent(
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
    choresAt: () => this.#deliverAt()?.at,
    chores: async () => {
      await this.#deliverNow();
    },
    erasing: async () => {
      // Saved, their notices never posted: nobody will see them now.
      const personId = personOfChannel(this.#conversation.ref().workspaceId);
      if (personId !== undefined) {
        const { saved } = this.#conversation.said(
          this.ctx.storage.kv.get(noticedKey),
          undefined,
          true
        );
        await retireUnseen(
          this.env,
          personId,
          "no_asker",
          saved.map(({ memory }) => memory.memory)
        );
      }
    },
    ended: () => {
      this.#stopTyping();
    },
  };

  readonly #conversation = holding(
    this,
    new AgentConversation(this.ctx, this.env, this.#surface)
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
    if ((await this.#conversation.factsOrNone()) === undefined) {
      throw agentErrors.create("agent.chat_not_found");
    }
    const { platform, userId } = await this.#place();
    const request = message.request
      ? await takeRequest(this.env, {
          platform,
          messageId: message.messageId,
          userId,
        })
      : null;
    const {
      models: [model],
    } = await modelSettings(this.env);
    if (model === undefined) {
      throw modelErrors.create("model.no_provider");
    }
    const chat = await this.#conversation.turnChat(userId);
    const key = keyOf(message.locale, request);
    try {
      await this.#conversation.ask(
        chat,
        { title: "", make: null },
        { text: message.text, model },
        { id: message.messageId, key },
        (_turnId, end) => {
          this.#ended(key, end);
        }
      );
    } catch (error) {
      // A turn of its own that failed before pi had the question: its
      // typing stops, and the door says why.
      if (this.#conversation.live === undefined) {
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
   * person stops. It then deletes itself, again by the alarm until done.
   * False, with nothing written, for one already erased: nothing of it is
   * left to forget.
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
    if (this.#conversation.erased()) {
      return false;
    }
    // Checked again in the step that marks it: of two at once, one goes.
    await this.#markGone("agent.conversation_answering", () => {
      underWay();
      this.ctx.storage.kv.put(forgetKey, { person, by });
    });
    // At once, as a chat's deletion is; again by the alarm should it fail
    // or the object stop, never beside this call.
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
    if (!this.#conversation.erased()) {
      await this.#markGone("agent.busy");
    }
    await this.#conversation.erase();
  }

  override async alarm(): Promise<void> {
    await (this.ctx.storage.kv.get(forgetKey) === undefined
      ? this.#conversation.alarm()
      : this.#forgetSteps());
  }

  /** A turn this object started ended, or its step waits on its person. */
  #ended(key: string, end: TurnOver | { stopped: unknown }): void {
    let line: RefusedLine | undefined;
    if ("stopped" in end) {
      line = lineFor(end.stopped);
    } else if (end.end.outcome === "failed") {
      line = end.end.error === "model.rate_limited" ? "busy" : undefined;
    }
    this.#ends.set(key, {
      calls: "stopped" in end ? [] : end.end.calls,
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
    if (this.#conversation.erased()) {
      return;
    }
    this.#asked = true;
    try {
      this.#write(() => {
        if (this.#deliverAt() === undefined) {
          this.ctx.storage.kv.put(deliverAtKey, {
            at: Date.now() + retryMostMs,
          });
        }
      });
    } catch (error) {
      // Delivered all the same, as asked in this life (`#asked`).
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
        await this.#conversation.armChores();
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
   * Posts what is due (asked for, or kept in `deliverAt`), never before
   * the time a refused post waits for, as far as the turn has gone:
   * nothing while it works; what it said, the cards of the writes it holds
   * and the notices of what it saved while its step waits on its person or
   * once it settled. Done, the next delivery is due only when asked for. A
   * post refused for a while is tried again later (`#later`).
   */
  async #pass(): Promise<void> {
    const due = this.#deliverAt();
    if (
      (due === undefined && !this.#asked) ||
      (due?.failing !== undefined && due.at > Date.now()) ||
      this.#conversation.erased()
    ) {
      return;
    }
    this.#asked = false;
    try {
      const state = await this.#conversation.settled();
      if (state !== "running") {
        const where = await this.#place();
        const thread = await this.#poster();
        await this.#postSaid(state === "settled", where, thread);
        // Cards that can't go now hold back neither the notices nor what
        // follows the answer: tried again after them.
        let held: { error: unknown } | undefined;
        try {
          await this.#postHeld(where, thread);
        } catch (error) {
          held = { error };
        }
        await this.#postNotices(where, thread);
        await this.#afterAnswers(where, thread);
        if (held !== undefined) {
          throw held.error;
        }
      }
      // Done: due again only when asked for since, and failing no more.
      this.#write(() => {
        if (this.#asked) {
          this.ctx.storage.kv.put(deliverAtKey, {
            at: Date.now() + retryMostMs,
          });
        } else {
          this.ctx.storage.kv.delete(deliverAtKey);
        }
      });
    } catch (error) {
      // Asked again, should keeping the next try fail too (`#later`).
      this.#asked = true;
      if (!this.#conversation.erased()) {
        await this.#later(error);
      }
    }
  }

  /**
   * Posts what the conversation said after `posted` that is final now
   * (`AgentConversation.said`): each question's answer once its turn has
   * `ended`, else what its step said before it waits on its person, on as
   * many cards as it takes; then the line for a question its ended turn
   * gave no words. `posted` moves past each card the platform took.
   */
  async #postSaid(
    ended: boolean,
    where: Row,
    thread: Conversation
  ): Promise<void> {
    let posted = this.#posted();
    const said = this.#conversation.said(
      posted.after,
      posted.part?.upTo,
      ended
    );
    const last = said.answers.at(-1);
    const line = said.unanswered
      ? (this.#ends.get(last?.key ?? "")?.line ?? "failed")
      : undefined;
    const { locale, parts } = partsOf(said, line, where.platform);
    let reached = true;
    for (let at = posted.part?.sent ?? 0; at < parts.length; at += 1) {
      const part = parts[at];
      if (part !== undefined) {
        // oxlint-disable-next-line no-await-in-loop -- in order
        reached = (await this.#sent(thread, part, locale, true)) && reached;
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
   * shown once the platform took it. A write still waiting from before is
   * on the next turn's card again (`heldCards`), so it is never left
   * without one. A card warns of mail its writes were held after
   * (`ChatCodeRuns.mailed`), whichever turn's card it is.
   */
  async #postHeld(where: Row, thread: Conversation): Promise<void> {
    const { runs } = this.#conversation;
    const turn = runs.latestTurn();
    if (turn === undefined) {
      return;
    }
    const { asking } = this.#conversation.said(
      this.#posted().after,
      undefined,
      false
    );
    const { locale, request } = askedBy(asking?.key ?? null);
    const { cards, waiting } = await heldCards(
      this.env,
      {
        chat: this.#conversation.ref(),
        userId: where.userId,
        platform: where.platform,
        locale,
        requestId: request,
        mailed: runs.mailed(),
      },
      turn.since,
      this.#heldShown(turn.turnId)
    );
    for (const { card, writes } of cards) {
      // oxlint-disable-next-line no-await-in-loop -- in order: the card to confirm first
      if (await this.#sent(thread, card, locale, true)) {
        this.#write(() => {
          const shown = this.#heldShown(turn.turnId).filter((id) =>
            waiting.includes(id)
          );
          this.ctx.storage.kv.put(heldShownKey, {
            turn: turn.turnId,
            ids: [...shown, ...writes],
          });
          runs.keepMailed(waiting);
        });
      }
    }
  }

  /**
   * Posts the notice of each memory saved in what is posted (`posted`)
   * whose notice isn't (`noticed`), each with Undo: one the platform
   * refuses is retired, as nobody sees it to undo it (GRA-1920).
   */
  async #postNotices(where: Row, thread: Conversation): Promise<void> {
    const { after } = this.#posted();
    if (after === undefined) {
      return;
    }
    const { saved, asking } = this.#conversation.said(
      this.ctx.storage.kv.get(noticedKey),
      after,
      true
    );
    const { locale } = askedBy(asking?.key ?? null);
    for (const { memory, through } of saved) {
      const notice = rememberedCard({
        locale,
        platform: where.platform,
        saved: memory,
      });
      // oxlint-disable-next-line no-await-in-loop -- in the order saved
      if (!(await this.#sent(thread, notice, locale, false))) {
        // oxlint-disable-next-line no-await-in-loop -- once, for this one
        await retireUnseen(this.env, where.userId, "card_refused", [
          memory.memory,
        ]);
      }
      this.#keep(noticedKey, through);
    }
  }

  /** What follows the answers posted (`afterAnswers`), once, best effort. */
  async #afterAnswers(where: Row, thread: Conversation): Promise<void> {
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
      await afterAnswers(this.env, thread, {
        platform: where.platform,
        userId: where.userId,
        direct: where.direct,
        chat: this.#conversation.ref(),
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
   * Posts `message`: true once the platform took it, false when it never
   * will (`refusalOf`): nobody can read the conversation, or it refused
   * what the message says, and Stephen's line that something went wrong
   * goes instead when `line`, best effort. Throws what may pass later.
   */
  async #sent(
    thread: Conversation,
    message: string | PostableCard,
    locale: ChannelLocale,
    line: boolean
  ): Promise<boolean> {
    try {
      await thread.post(message);
      return true;
    } catch (error) {
      const refusal = refusalOf(error);
      // Once a message, not each time it is tried again.
      if (this.#deliverAt()?.failing === undefined) {
        const { platform } = await this.#place();
        await countSignal(this.env, platform, "send_failed");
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
        try {
          await thread.post(say("failed", locale));
        } catch (error_) {
          log.warn("channel.failed_line_refused", errorFields(error_));
        }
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
        const now = Date.now();
        const was = this.#deliverAt()?.failing;
        const failing = {
          since: was?.since ?? now,
          tries: (was?.tries ?? 0) + 1,
        };
        within = now - failing.since < retryWindowMs;
        const doubled = Math.min(
          retryFirstMs * 2 ** (failing.tries - 1),
          retryMostMs
        );
        const spread = spreadOf(`${this.ctx.id.toString()}:${failing.tries}`);
        const pause = Math.max(afterMs ?? 0, doubled * (0.5 + spread / 2));
        // Given up past its window (`#giveUp`): due again in a minute,
        // should that fail first, never at a time already past.
        this.ctx.storage.kv.put(deliverAtKey, {
          at: now + (within ? pause : retryMostMs),
          failing,
        });
        log.warn("channel.delivery_failed", {
          channelConversation: this.ctx.id.name,
          tries: failing.tries,
          ...errorFields(error),
        });
      });
      await (within ? this.#conversation.armChores() : this.#giveUp());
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
   * everything said so far marked posted, every memory saved whose notice
   * wasn't posted retired, and what waits on a card left to the Inbox in
   * Grasp.
   */
  async #giveUp(): Promise<void> {
    log.error("channel.delivery_given_up", {
      channelConversation: this.ctx.id.name,
    });
    const where = await this.#place();
    const noticed = this.ctx.storage.kv.get(noticedKey);
    const said = this.#conversation.said(noticed, undefined, true);
    const { locale } = askedBy(said.asking?.key ?? null);
    const posted = this.#posted();
    const unposted = this.#conversation.said(posted.after, undefined, true);
    if (
      posted.part !== undefined ||
      unposted.answers.length > 0 ||
      unposted.unanswered
    ) {
      try {
        const thread = await this.#poster();
        await thread.post(say("failed", locale));
      } catch (error) {
        log.warn("channel.failed_line_refused", errorFields(error));
      }
    }
    await retireUnseen(
      this.env,
      where.userId,
      "card_refused",
      said.saved.map(({ memory }) => memory.memory)
    );
    this.#write(() => {
      this.ctx.storage.kv.put(postedKey, { after: said.through });
      this.ctx.storage.kv.put(noticedKey, said.through);
      this.ctx.storage.kv.delete(deliverAtKey);
    });
    this.#owed = [];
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
    const mark = (works: boolean) => {
      if (works || this.#conversation.live !== undefined) {
        throw agentErrors.create(refusal);
      }
      this.ctx.storage.transactionSync(() => {
        also?.();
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
   * Forgetting's steps, each safe to repeat: what lives outside the
   * conversation (`deleteOutside`), then everything it kept.
   */
  async #forgetSteps(): Promise<void> {
    const kept = forgetSchema.safeParse(this.ctx.storage.kv.get(forgetKey));
    if (!kept.success) {
      return;
    }
    try {
      const ref = this.#conversation.ref();
      await deleteOutside(this.env, { ref, ...kept.data, producer: "channel" });
      await this.#conversation.erase();
    } catch (error) {
      log.warn("channel.forget_failed", {
        channelConversation: this.ctx.id.name,
        ...errorFields(error),
      });
      await this.ctx.storage.setAlarm(Date.now() + retryMostMs);
    }
  }

  /** Refuses anyone but the conversation's person, by its name. */
  #requireOf(personId: string): void {
    if (personOfChannel(this.#conversation.ref().workspaceId) !== personId) {
      throw agentErrors.create("agent.chat_not_found");
    }
  }

  /** Its row, read once a life: refused as no such chat once it has none. */
  async #place(): Promise<Row> {
    this.#row ??= await channelThreadAt(this.env, this.#conversation.ref());
    if (this.#row === undefined) {
      throw agentErrors.create("agent.chat_not_found");
    }
    return this.#row;
  }

  /** What posts in its thread. */
  async #poster(): Promise<Conversation> {
    const where = await this.#place();
    return await channelPoster(this.env, where.platform, where.threadId);
  }

  /**
   * Writes what delivery keeps, in one step, only while the conversation
   * is still there: nothing comes back into one forgotten or erased.
   */
  #write(change: () => void): void {
    this.ctx.storage.transactionSync(() => {
      this.#conversation.stillHere();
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

  /** The writes on a card of `turn` (its ID), by their IDs. */
  #heldShown(turn: string): string[] {
    const kept = heldShownSchema.safeParse(
      this.ctx.storage.kv.get(heldShownKey)
    ).data;
    return kept?.turn === turn ? kept.ids : [];
  }

  #deliverAt(): DeliverAt | undefined {
    return deliverAtSchema.safeParse(this.ctx.storage.kv.get(deliverAtKey))
      .data;
  }

  /**
   * Holds a write to an App (`ConversationObject.holdAppCall`), kept as
   * held after mail its turn read, if it was: what its card warns of.
   */
  override async holdAppCall(
    ...args: Parameters<AgentConversation["holdAppCall"]>
  ) {
    const held = await super.holdAppCall(...args);
    this.#conversation.runs.heldNow(held.id);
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
    await this.#conversation.note(
      packagesDecidedNote[decision],
      crypto.randomUUID()
    );
  }

  // Stephen's rules for its agent's code (agent-connections.ts), which a
  // chat in Grasp has none of; the rest it shares (`ConversationObject`).

  async keepRead(...args: Parameters<AgentConversation["keepRead"]>) {
    return await this.#conversation.keepRead(...args);
  }

  async heldWriteRefusal(
    ...args: Parameters<AgentConversation["heldWriteRefusal"]>
  ) {
    return await this.#conversation.heldWriteRefusal(...args);
  }
}
