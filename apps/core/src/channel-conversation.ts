import { agentErrors } from "@grasp-os/shared/agent";
import type { AuditActor } from "@grasp-os/shared/audit";
import type { ConnectionPerson } from "@grasp-os/shared/connect";
import { errorFields, log } from "@grasp-os/shared/log";
import { modelErrors } from "@grasp-os/shared/models";
import { z } from "zod";

import { AgentConversation, deleteOutside } from "./agent-conversation.ts";
import type { ConversationSurface } from "./agent-conversation.ts";
import { turnNotedEvent } from "./brain-next-origins.ts";
import { channelThreadAt } from "./channel-threads.ts";
import {
  CardWriter,
  channelPoster,
  lineFor,
  postHeld,
  refusalOf,
  afterTurn,
  quietly,
  typingIn,
} from "./channels/answer.ts";
import type { RefusedLine } from "./channels/answer.ts";
import { answerCards, lineCard } from "./channels/cards.tsx";
import { takeRequest } from "./channels/stephen-requests.ts";
import { turnCheckOf } from "./channels/stephen-rules.ts";
import type { TurnCheck } from "./channels/stephen-rules.ts";
import { channelLocales, say } from "./channels/words.ts";
import type { ToolCall } from "./chat-tool-events.ts";
import { answersAlone } from "./chat-turn.ts";
import type { TurnChat } from "./chat-turn.ts";
import { ConversationObject, holding } from "./conversation-object.ts";
import { modelSettings } from "./models.ts";
import { personOfChannel } from "./personal-workspace.ts";
import { retireUnseen } from "./unseen-memories.ts";

// A person's conversation with the platform's assistant in a chat app
// thread (Teams today): their direct message, or their own one for a group
// chat or channel thread, never a chat in Grasp. It runs the assistant on
// pi as a chat does; a message sent while a turn works joins that turn
// (`takeQuestion`), and one sent while an answer is posted waits in the
// inbox for the next.
//
// Posting is ours, as the Chat SDK keeps no message's ID past a request and
// retries no post. The answer and the card of the writes a turn holds are
// tracked, each part marked right after the platform took it, so a post
// goes twice only when the object stops in between. Notices, offers and
// the request's settling go once, best effort, as before.

/**
 * A post refused for a while (a rate limit, a network error, a 5xx) is
 * tried again after 2 s, doubling to 60 s, for ten minutes: Teams refusing
 * that long is the one way its person hears nothing back.
 */
const retryFirstMs = 2000;
const retryMostMs = 60_000;
const retryWindowMs = 10 * 60_000;

const turnKey = "turn";
const inboxKey = "inbox";
const postedKey = "postedThrough";
const forgetKey = "forget";
/**
 * The memories an ended turn saved whose notices are still to post
 * (`#finish`): kept as the turn is dropped, gone once they are posted.
 */
const unnoticedKey = "unnoticed";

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
/** Each kept with its request, taken as it came (stephen-requests.ts). */
const inboxSchema = z.array(
  channelMessageSchema.extend({ requestId: z.string().nullable() })
);
type ChannelMessage = z.infer<typeof inboxSchema>[number];

/** The turn under way or being posted, as its first message began it. */
const turnSchema = z.strictObject({
  id: z.string(),
  text: z.string(),
  locale: z.enum(channelLocales),
  /** Its first message's request, and those of the messages that joined it. */
  requests: z.array(z.string()),
  /** The transcript's last message as it began: what it saved comes after. */
  from: z.int(),
  since: z.number(),
  /** The card it is written into, in a Teams direct message. */
  card: z.string().optional(),
  /** How many parts of what it said, being posted, the platform took. */
  sent: z.int().optional(),
  /** The held writes on its cards being posted that the platform took. */
  heldShown: z.array(z.string()).optional(),
  /** A step that waits on its person, whose card is still to post. */
  park: z.string().optional(),
  /** The step whose card was posted last, or `end`. */
  heldPosted: z.string().optional(),
  /**
   * What its runs gathered by the time it returned (`AgentConversation.run`
   * hands that over once): the calls its request is settled with.
   */
  calls: z.array(z.custom<ToolCall>()).optional(),
  /**
   * What it read so far through connections (`keepRead`), mail first,
   * which each card of the writes it holds warns of: kept as it reads, so
   * a restart keeps it too.
   */
  check: z.custom<TurnCheck>().optional(),
  end: z
    .strictObject({
      through: z.int(),
      line: z.enum(["busy", "removed", "failed"]).optional(),
      posted: z.literal(true).optional(),
      /** Whether the platform refused it, and Stephen's line went instead. */
      refused: z.literal(true).optional(),
    })
    .optional(),
  retry: z
    .strictObject({ since: z.number(), tries: z.int(), at: z.number() })
    .optional(),
});
type ChannelTurn = z.infer<typeof turnSchema>;

const forgetSchema = z.strictObject({
  person: z.custom<ConnectionPerson>(),
  by: z.custom<AuditActor>(),
});

type Row = NonNullable<Awaited<ReturnType<typeof channelThreadAt>>>;
type Poster = Awaited<ReturnType<typeof channelPoster>>;

export class ChannelConversation extends ConversationObject {
  #row: Row | undefined;

  /** The run of `#advanceNow` under way, which the next waits for. */
  #advancing: Promise<void> = Promise.resolve();

  #typing: (() => void) | undefined;

  /** The answer being written, into its card (`#stream`). */
  readonly #writer = new CardWriter(async () => await this.#poster(), {
    id: () => {
      const turn = this.#turn();
      return turn?.end === undefined && turn?.park === undefined
        ? turn?.card
        : false;
    },
    kept: (card) => {
      this.#change({ card });
      this.#typing?.();
    },
  });

  readonly #surface: ConversationSurface = {
    changed: () => {
      this.#stream();
    },
    settled: () => {
      // A turn nobody here waits on (a step's decision or a restart left it
      // going) ended; `#run` marks its own.
      if (this.#conversation.live === undefined) {
        this.#ended();
        void this.#advance();
      }
    },
    // A step that waits in a turn nobody here waits on; `#run` posts its own
    // once the turn hands over what it read.
    parked: (step) => {
      if (this.#conversation.live === undefined) {
        this.#parked(step);
      }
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
      this.#ended("failed");
      await this.#advance();
    },
    // At once while something waits to be posted or taken; a refused post
    // when it is tried again.
    choresAt: () => {
      const turn = this.#turn();
      if (turn?.end !== undefined || turn?.park !== undefined) {
        return turn.retry?.at ?? Date.now();
      }
      return turn === undefined && this.#inbox().length > 0
        ? Date.now()
        : undefined;
    },
    chores: async () => {
      await this.#advance();
    },
    erasing: async () => {
      // What a turn not yet posted saved, and what one posted saved whose
      // notice was cut off: nobody will see their notices now.
      const turn = this.#turn();
      const personId = personOfChannel(this.#conversation.ref().workspaceId);
      if (personId !== undefined) {
        const saved =
          turn === undefined
            ? []
            : this.#conversation.transcript.savedAfter(turn.from);
        await retireUnseen(this.env, personId, "no_asker", [
          ...saved.map(({ memory }) => memory),
          ...this.#unnoticed(),
        ]);
      }
    },
    ended: () => {
      this.#typing?.();
    },
  };

  readonly #conversation = holding(
    this,
    new AgentConversation(this.ctx, this.env, this.#surface)
  );

  /**
   * Keeps `message`, from the person this conversation is (the door
   * verified who wrote and where), for its turn, and returns. Refused as
   * no such chat for anyone else, and once forgotten or erased.
   */
  async receive(sent: unknown): Promise<void> {
    const message = channelMessageSchema.parse(sent);
    this.#requireOf(message.personId);
    // Its facts kept, and its tables made, before anything of it is.
    if ((await this.#conversation.factsOrNone()) === undefined) {
      throw agentErrors.create("agent.chat_not_found");
    }
    const { platform, userId } = await this.#place();
    const requestId = message.request
      ? await takeRequest(this.env, {
          platform,
          messageId: message.messageId,
          userId,
        })
      : null;
    this.#conversation.stillHere();
    this.ctx.storage.kv.put(inboxKey, [
      ...this.#inbox(),
      { ...message, requestId },
    ]);
    await this.#conversation.armChores();
    this.ctx.waitUntil(this.#advance());
  }

  /**
   * What `personId` asked in the turn that ended with answer `answerId`,
   * for their own Brain (brain-sources.ts): skipped as `deleted` for
   * anyone else's, or a conversation gone.
   */
  async turnForBrain(
    personId: string,
    answerId: number
  ): Promise<
    | { kind: "question"; question: string }
    | { kind: "skipped"; reason: "deleted" | "no_text" }
  > {
    const facts = await this.#conversation.factsOrNone();
    return facts?.personId === personId
      ? this.#conversation.transcript.questionBefore(answerId)
      : { kind: "skipped", reason: "deleted" };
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
    if (this.ctx.storage.kv.get(forgetKey) !== undefined) {
      throw agentErrors.create("agent.delete_under_way");
    }
    if (this.#conversation.erased()) {
      return false;
    }
    await this.#markGone("agent.conversation_answering", () => {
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

  /** Goes on with what waits, one run after the other. Never rejects. */
  async #advance(): Promise<void> {
    const before = this.#advancing;
    const run = (async () => {
      await before.catch(() => {
        // A run before that failed never holds this one up.
      });
      try {
        await this.#advanceNow();
      } catch (error) {
        log.warn("channel.advance_failed", {
          channelConversation: this.ctx.id.name,
          ...errorFields(error),
        });
        try {
          // Woken again later, never at once over and over; past the
          // window, what the turn had to post is given up.
          if (!this.#later()) {
            this.ctx.storage.kv.delete(turnKey);
          }
          await this.#conversation.armChores();
        } catch (error_) {
          // Its storage failed too: the alarm set before (`#deliver`'s, or
          // pi's) tries again, in this object's own context.
          log.error("channel.advance_stuck", {
            channelConversation: this.ctx.id.name,
            ...errorFields(error_),
          });
        }
      }
    })();
    this.#advancing = run;
    await run;
  }

  /**
   * Retires what a stop cut off before its notice, then posts what the
   * turn has to post, then takes what waits, in order.
   */
  async #advanceNow(): Promise<void> {
    const unnoticed = this.#unnoticed();
    const personId = personOfChannel(this.#conversation.ref().workspaceId);
    if (unnoticed.length > 0 && personId !== undefined) {
      await retireUnseen(this.env, personId, "no_asker", unnoticed);
      this.ctx.storage.kv.delete(unnoticedKey);
    }
    let going = true;
    while (going && !this.#conversation.erased()) {
      const turn = this.#turn();
      const [next] = this.#inbox();
      // oxlint-disable-next-line no-await-in-loop -- one at a time, in order
      going = await (turn?.end !== undefined || turn?.park !== undefined
        ? this.#deliver(turn)
        : next !== undefined && this.#take(next));
    }
  }

  /**
   * Takes `message` into the conversation's turn as a chat takes a
   * question sent while it works (`takeQuestion`): joined to the turn
   * under way, or to one that waits on its person, which declines what
   * waits; else asked in a turn of its own, once the last one's answer is
   * posted (false till then). One refused ends in Stephen's line for why,
   * as a turn does; behind a turn, in that turn's answer. Never throws.
   */
  async #take(message: ChannelMessage): Promise<boolean> {
    const requests = message.requestId === null ? [] : [message.requestId];
    const begin = (end?: ChannelTurn["end"]) => {
      const turn: ChannelTurn = {
        id: message.messageId,
        text: message.text,
        locale: message.locale,
        requests,
        from: this.#conversation.transcript.lastId,
        since: Date.now(),
        ...(end === undefined ? {} : { end }),
      };
      this.ctx.storage.transactionSync(() => {
        // Forgotten or erased meanwhile: nothing of it comes back.
        this.#conversation.stillHere();
        this.ctx.storage.kv.put(turnKey, turn);
        this.#taken(message.messageId);
      });
      return turn;
    };
    let started: ChannelTurn | undefined;
    let waits = false;
    try {
      const where = await this.#place();
      const {
        models: [model],
      } = await modelSettings(this.env);
      if (model === undefined) {
        throw modelErrors.create("model.no_provider");
      }
      const chat = await this.#conversation.turnChat(where.userId);
      const question = { text: message.text, model };
      await this.#conversation.takeQuestion(
        chat,
        { id: message.messageId, key: undefined },
        question,
        () => {
          waits = this.#turn() !== undefined;
          started = waits ? undefined : begin();
          if (started !== undefined) {
            this.ctx.waitUntil(this.#run(started, chat, question));
          }
        }
      );
    } catch (error) {
      if (this.#conversation.erased()) {
        return false;
      }
      const line = lineFor(error);
      log.warn("channel.turn_refused", { line, ...errorFields(error) });
      if (this.#turn() === undefined) {
        started = begin({
          through: this.#conversation.transcript.lastId,
          line,
        });
      }
    }
    if (started === undefined && !waits) {
      // Joined to the turn under way, with its request.
      this.ctx.storage.transactionSync(() => {
        this.#conversation.stillHere();
        const turn = this.#turn();
        if (turn !== undefined) {
          this.#change({ requests: [...turn.requests, ...requests] });
        }
        this.#taken(message.messageId);
      });
    }
    return !waits;
  }

  /**
   * Runs `turn`'s question to its end, or until its step waits on its
   * person (`#parked`). It claims the conversation before its first
   * await, as `takeQuestion` requires.
   */
  async #run(
    turn: ChannelTurn,
    chat: TurnChat,
    question: { text: string; model: string }
  ): Promise<void> {
    let line: RefusedLine | undefined;
    try {
      const over = this.#conversation.turn(
        chat,
        { title: "", make: null },
        question,
        { turnId: turn.id }
      );
      this.#typing?.();
      this.#typing = typingIn({
        startTyping: async () => {
          const poster = await this.#poster();
          await poster.conversation.startTyping();
        },
      });
      const { end } = await over;
      this.#change({ calls: end.calls });
      if (end.outcome === "waiting") {
        this.#parked(end.step);
        return;
      }
      if (end.outcome !== "answered") {
        line = end.error === "model.rate_limited" ? "busy" : "failed";
      }
    } catch (error) {
      line = lineFor(error);
      log.warn("channel.turn_refused", { line, ...errorFields(error) });
    } finally {
      this.#typing?.();
    }
    this.#ended(line);
    await this.#advance();
  }

  /**
   * Marks the turn under way ended, once: in `line`, or in the answer the
   * transcript holds since the last post, or else the line that something
   * went wrong.
   */
  #ended(line?: RefusedLine): void {
    const turn = this.#turn();
    if (turn?.end !== undefined || this.#conversation.erased()) {
      return;
    }
    const { transcript } = this.#conversation;
    const through = transcript.lastId;
    const answered =
      line === undefined &&
      transcript.saidSince(this.#postedThrough(), through) !== "";
    this.#change({
      park: undefined,
      end: answered ? { through } : { through, line: line ?? "failed" },
    });
  }

  /** The turn's step `step` waits on its person (`ChatHost.parked`). */
  #parked(step: string): void {
    const turn = this.#turn();
    if (turn?.end === undefined && turn?.heldPosted !== step) {
      this.#typing?.();
      this.#change({ park: step });
      void this.#advance();
    }
  }

  /**
   * Posts what `turn`, ended or waiting on its person, has to post: what
   * it said since the last post (or its line), then the card of the writes
   * it holds, each tracked (`#tracked`); at its end then the rest
   * (`#finish`). False while a refused post waits for the alarm.
   */
  async #deliver(turn: ChannelTurn): Promise<boolean> {
    // Woken to post it should the object stop first, a minute on at most:
    // its end or step was written after pi's last wake set the alarm.
    const wakeBy = Date.now() + retryMostMs;
    const set = await this.ctx.storage.getAlarm();
    if (set === null || set > wakeBy) {
      await this.ctx.storage.setAlarm(wakeBy);
    }
    // The card's last update goes before what ends it.
    await this.#writer.done();
    const where = await this.#place();
    const poster = await this.#poster();
    const { end, locale } = turn;
    let reached = true;
    if (end?.posted !== true) {
      const through = end?.through ?? this.#conversation.transcript.lastId;
      const sent = await this.#tracked(locale, poster, async () => {
        await this.#postSaid(poster, where, through);
      });
      if (sent === "later") {
        return false;
      }
      reached = sent !== "gone";
      this.ctx.storage.transactionSync(() => {
        // Forgotten or erased meanwhile: nothing of it comes back.
        this.#conversation.stillHere();
        this.ctx.storage.kv.put(postedKey, through);
        this.#change({
          card: undefined,
          sent: undefined,
          retry: undefined,
          end:
            end === undefined
              ? undefined
              : {
                  ...end,
                  posted: true,
                  ...(sent === "sent" ? {} : { refused: true }),
                },
        });
      });
    }
    const heldFor = end === undefined ? turn.park : "end";
    if (reached && turn.heldPosted !== heldFor) {
      const sent = await this.#tracked(locale, poster, async () => {
        await postHeld(
          this.env,
          {
            chat: this.#conversation.ref(),
            userId: where.userId,
            platform: where.platform,
            locale,
            requestId: turn.requests[0] ?? null,
            check: this.#turn()?.check ?? null,
          },
          poster.conversation,
          turn.since,
          {
            shown: this.#turn()?.heldShown ?? [],
            took: (writes) => {
              this.#conversation.stillHere();
              this.#change({
                heldShown: [...(this.#turn()?.heldShown ?? []), ...writes],
              });
            },
          }
        );
      });
      if (sent === "later") {
        return false;
      }
      reached = sent !== "gone";
    }
    this.#change({
      park: undefined,
      retry: undefined,
      heldShown: undefined,
      heldPosted: heldFor,
    });
    if (end !== undefined) {
      await this.#finish(this.#turn() ?? turn, where, poster, reached);
    }
    return true;
  }

  /**
   * Posts what the transcript said since the last post up to `through`,
   * or the turn's line, whole and inert on as many cards as it takes: the
   * first into the card it was written into, where there is one. Each part
   * is marked once taken, so none goes twice when a later one is refused.
   */
  async #postSaid(poster: Poster, where: Row, through: number): Promise<void> {
    const turn = this.#turn();
    if (turn === undefined) {
      return;
    }
    const { card, end, locale } = turn;
    const said =
      end?.line === undefined
        ? this.#conversation.transcript.saidSince(
            this.#postedThrough(),
            through
          )
        : say(end.line, locale);
    const rate = end !== undefined && where.platform === "teams";
    let parts: Parameters<Poster["post"]>[0][] = [];
    if (end?.line !== undefined) {
      parts = [card === undefined ? said : lineCard(said)];
    } else if (said !== "") {
      parts = answerCards({
        locale,
        text: said,
        platform: where.platform,
        rate: rate ? turn.requests[0] : undefined,
      });
    }
    for (const [at, part] of parts.entries()) {
      if (at < (turn.sent ?? 0)) {
        continue;
      }
      try {
        // oxlint-disable-next-line no-await-in-loop -- in order
        await (at === 0 && card !== undefined
          ? poster.edit(card, part)
          : poster.post(part));
      } catch (error) {
        // A card gone meanwhile: posted anew.
        if (at !== 0 || card === undefined || refusalOf(error) !== "missing") {
          throw error;
        }
        // oxlint-disable-next-line no-await-in-loop -- in order
        await poster.post(part);
      }
      this.#conversation.stillHere();
      this.#change({ sent: at + 1 });
    }
  }

  /**
   * Makes the tracked post `post`, as far as the platform takes it
   * (`refusalOf`). One refused for a while is tried again by the alarm,
   * later each time, within `retryWindowMs`; one refused for what it
   * says, or past the window, gets Stephen's line that something went
   * wrong instead, tried once; where nobody can read it, nothing more.
   */
  async #tracked(
    locale: ChannelTurn["locale"],
    poster: Poster,
    post: () => Promise<void>
  ): Promise<"sent" | "line" | "gone" | "later"> {
    try {
      await post();
      return "sent";
    } catch (error) {
      const refusal = refusalOf(error);
      log.warn("channel.post_refused", {
        channelConversation: this.ctx.id.name,
        ...errorFields(error),
      });
      if (refusal === "gone" || refusal === "missing") {
        return "gone";
      }
      if (typeof refusal === "object" && this.#later(refusal.afterMs)) {
        await this.#conversation.armChores();
        return "later";
      }
      await quietly("failed_line", async () => {
        await poster.post(say("failed", locale));
      });
      return "line";
    }
  }

  /** After `turn`'s answer, or line, and its card: the turn is done, and the rest (`afterTurn`) goes once. */
  async #finish(
    turn: ChannelTurn,
    where: Row,
    poster: Poster,
    reached: boolean
  ): Promise<void> {
    const { transcript } = this.#conversation;
    const through = turn.end?.through ?? turn.from;
    // Refused, or read by nobody: its posts already counted as failed sends.
    const posted = reached && turn.end?.refused !== true;
    const line = posted ? turn.end?.line : "failed";
    const after = {
      platform: where.platform,
      userId: where.userId,
      direct: where.direct,
      chat: this.#conversation.ref(),
      locale: turn.locale,
      question: turn.text,
      requests: turn.requests,
      saved: transcript.savedAfter(turn.from, through),
      line,
      reached,
      counted: posted,
      ms: Date.now() - turn.since,
      calls: [
        ...(turn.calls ?? []),
        ...this.#conversation.runs.gathered(turn.id).calls,
      ],
      answer:
        line === undefined ? transcript.saidSince(turn.from, through) : "",
    };
    // Done before the rest goes, which goes once: never again on a retry.
    // What it saved is kept till its notices are posted: should the object
    // stop first, the next wake retires it (`#advanceNow`).
    this.ctx.storage.transactionSync(() => {
      this.#conversation.stillHere();
      this.ctx.storage.kv.delete(turnKey);
      if (after.saved.length > 0) {
        this.ctx.storage.kv.put(
          unnoticedKey,
          after.saved.map(({ memory }) => memory)
        );
      }
    });
    try {
      await afterTurn(this.env, poster, after, () => {
        this.ctx.storage.kv.delete(unnoticedKey);
      });
    } catch (error) {
      log.warn("channel.after_turn_failed", {
        channelConversation: this.ctx.id.name,
        ...errorFields(error),
      });
    }
  }

  /** The answer being written, into its card in a Teams direct message. */
  #stream(): void {
    const text = this.#conversation.shown.partial?.text ?? "";
    const turn = this.#turn();
    if (
      text !== "" &&
      turn?.end === undefined &&
      turn?.park === undefined &&
      this.#row?.platform === "teams" &&
      this.#row.direct
    ) {
      this.#writer.write(text);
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
  async #poster(): Promise<Poster> {
    const where = await this.#place();
    return await channelPoster(this.env, where.platform, where.threadId);
  }

  /**
   * Has the alarm go on with the turn later: after `afterMs`, or else 2 s
   * doubling to 60 s. False, and nothing set, once the first try is
   * `retryWindowMs` behind.
   */
  #later(afterMs?: number): boolean {
    const now = Date.now();
    const { since = now, tries = 0 } = this.#turn()?.retry ?? {};
    if (now - since >= retryWindowMs) {
      return false;
    }
    const pause = afterMs ?? Math.min(retryFirstMs * 2 ** tries, retryMostMs);
    this.#change({ retry: { since, tries: tries + 1, at: now + pause } });
    return true;
  }

  #turn(): ChannelTurn | undefined {
    return turnSchema.safeParse(this.ctx.storage.kv.get(turnKey)).data;
  }

  /** Changes the turn under way; a field set to `undefined` is dropped. */
  #change(change: { [K in keyof ChannelTurn]?: ChannelTurn[K] | undefined }) {
    const turn = this.#turn();
    if (turn !== undefined) {
      this.ctx.storage.kv.put(turnKey, { ...turn, ...change });
    }
  }

  #inbox(): ChannelMessage[] {
    const kept = this.ctx.storage.kv.get(inboxKey);
    return inboxSchema.safeParse(kept).data ?? [];
  }

  /** Takes message `id` out of the inbox. */
  #taken(id: string): void {
    const left = this.#inbox().filter(({ messageId }) => messageId !== id);
    this.ctx.storage.kv.put(inboxKey, left);
  }

  /** The memories whose notices a stop cut off (`#finish`). */
  #unnoticed(): string[] {
    const kept = this.ctx.storage.kv.get(unnoticedKey);
    return z.array(z.string()).safeParse(kept).data ?? [];
  }

  #postedThrough(): number {
    return z.int().safeParse(this.ctx.storage.kv.get(postedKey)).data ?? 0;
  }

  // Stephen's rules for its agent's code (agent-connections.ts), which a
  // chat in Grasp has none of; the rest it shares (`ConversationObject`).

  /**
   * Keeps what a read of run `runId` returned (`AgentConversation.keepRead`),
   * and what it read (`check`) with the turn under way, mail first.
   */
  async keepRead(
    personId: string,
    runId: string,
    values: readonly string[],
    check: TurnCheck
  ): ReturnType<AgentConversation["keepRead"]> {
    const kept = await this.#conversation.keepRead(personId, runId, values);
    const was = this.#turn()?.check;
    if (kept === "open") {
      this.#change({
        check: turnCheckOf(was === undefined ? [check] : [was, check]) ?? check,
      });
    }
    return kept;
  }

  async heldWriteRefusal(
    ...args: Parameters<AgentConversation["heldWriteRefusal"]>
  ) {
    return await this.#conversation.heldWriteRefusal(...args);
  }
}
