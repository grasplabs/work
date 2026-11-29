import { chatSavedMemorySchema } from "@grasp-os/shared/brain-memories";
import type { ChatSavedMemory } from "@grasp-os/shared/brain-memories";
import { z } from "zod";

import { turnCheckOf } from "./channels/stephen-rules.ts";
import type { TurnCheck } from "./channels/stephen-rules.ts";
import type { ChatTranscript } from "./chat-transcript.ts";

// Where a chat app's turn whose code step waits on its person posts what
// it says from then on (held-steps.ts): kept in the chat's own object,
// through restarts, as the turn goes on there once they decide, with
// nobody waiting on it. A next step that waits gets its card (`parked`),
// and what it ends in is posted once it no longer runs (`ended`, `take`).
// Each turn's reply is its own, by the turn's ID: a post never takes a
// later turn's, and what it ends in is what the chat said up to its end.

/**
 * Where a chat app's conversation is answered: the platform's ID for it
 * (a Teams conversation, a Slack thread), and the language its person
 * wrote in, as `answerOne` (channels/answer.ts) answers there.
 */
export interface ChannelReply {
  threadId: string;
  locale: string;
  /**
   * The request the turn answers (channels/stephen-requests.ts), which a
   * card it posts is kept with, so a press on it is that request's.
   */
  requestId: string | null;
}

/** Where the chat keeps each turn's reply (`KeptReply`), by the turn's ID. */
const replyKeyPrefix = "channel-reply:";

/**
 * When the alarm posts a reply again: how many tries failed in a row, and
 * the step whose card it posts, or `null` for what the turn ended in.
 */
const retrySchema = z.object({
  at: z.int(),
  tries: z.int(),
  step: z.string().nullable(),
});

/**
 * The reply as kept: its conversation; the chat's newest message when it
 * last posted there, after which what it says next comes, and once its
 * turn ended, the newest then (`upTo`), up to which what it ended in
 * comes; the step whose card it posted last, and since when the writes
 * held are a next card's; what the turn read, which that card warns of;
 * the memories it saved since, whose notices follow what it ends in;
 * and when the alarm posts it again (`retry`), owed from its turn's end.
 */
const keptReplySchema = z.object({
  threadId: z.string(),
  locale: z.string(),
  requestId: z.string().nullable(),
  after: z.number(),
  upTo: z.number().nullable(),
  posted: z.string().nullable(),
  since: z.number(),
  check: z
    .object({ read: z.enum(["mail", "record"]), where: z.string() })
    .nullable(),
  remembered: z.array(chatSavedMemorySchema),
  retry: retrySchema.nullable(),
});

type KeptReply = z.infer<typeof keptReplySchema>;

/**
 * What a step that waits posts in its conversation (channels/answer.ts
 * `postParked`): what the agent said after message `after`, and the card
 * of the writes held since `since`, with what the turn read.
 */
export type ParkedPost = ChannelReply & {
  after: number;
  since: number;
  check: TurnCheck | null;
};

/**
 * What a turn ends in, posted in its conversation (channels/answer.ts
 * `postReply`): what the agent said after message `after`, up to message
 * `upTo`, its turn's end.
 */
export type ReplyPost = ParkedPost & {
  upTo: number;
  remembered: ChatSavedMemory[];
};

/** The replies of the chat whose object holds `kv`, one a turn. */
export class ChatReplies {
  readonly #kv: DurableObjectStorage["kv"];
  readonly #transcript: ChatTranscript;

  constructor(kv: DurableObjectStorage["kv"], transcript: ChatTranscript) {
    this.#kv = kv;
    this.#transcript = transcript;
  }

  /** Every reply kept, by its turn's ID. */
  #all(): [string, KeptReply][] {
    return [...this.#kv.list({ prefix: replyKeyPrefix })].flatMap(
      ([key, value]) => {
        const kept = keptReplySchema.safeParse(value).data;
        return kept === undefined
          ? []
          : [[key.slice(replyKeyPrefix.length), kept]];
      }
    );
  }

  #kept(turnId: string): KeptReply | undefined {
    return keptReplySchema.safeParse(this.#kv.get(`${replyKeyPrefix}${turnId}`))
      .data;
  }

  #put(turnId: string, kept: KeptReply): void {
    this.#kv.put(`${replyKeyPrefix}${turnId}`, kept);
  }

  /** The reply of the turn that runs: the one whose turn hasn't ended. */
  #open(): [string, KeptReply] | undefined {
    return this.#all().find(([, kept]) => kept.upTo === null);
  }

  /**
   * Keeps `reply` for the chat's turn `turnId`, whose code step now waits
   * on its person, as of the chat's newest message now, which they have;
   * with `step`, the step whose card was posted there, and `check`, what
   * the turn read so far. Kept again for the same turn, it goes on from
   * what that turn's reply posted and gathered.
   */
  keep(
    turnId: string,
    reply: ChannelReply,
    { step, check }: { step?: string; check?: TurnCheck | null }
  ): void {
    const was = this.#kept(turnId);
    this.#put(turnId, {
      ...reply,
      after: this.#transcript.lastId,
      upTo: null,
      posted: step ?? was?.posted ?? null,
      since: Date.now(),
      check: turnCheckOf([
        ...(was?.check ? [was.check] : []),
        ...(check ? [check] : []),
      ]),
      remembered: was?.remembered ?? [],
      retry: null,
    } satisfies KeptReply);
  }

  /**
   * The turn that runs, when it owes step `step`'s card: its reply is
   * kept and didn't post it. `undefined` otherwise.
   */
  owes(step: string): string | undefined {
    const open = this.#open();
    return open !== undefined && open[1].posted !== step ? open[0] : undefined;
  }

  /**
   * Notes that the chat's turn no longer runs: the reply of the one that
   * ran ends at the chat's newest message now, and is owed until posted
   * (`take`), the alarm posting it at `at` should nothing else. The turns
   * whose replies it ended, to post.
   */
  ended(at: number): string[] {
    const open = this.#open();
    if (open === undefined) {
      return [];
    }
    const [turnId, kept] = open;
    this.#put(turnId, {
      ...kept,
      upTo: this.#transcript.lastId,
      retry: { at, tries: 0, step: null },
    });
    return [turnId];
  }

  /**
   * What to post as turn `turnId`'s code step `step` waits on its
   * person, with nobody waiting on the turn: what it said since it last
   * posted, and the card of the writes it held. Until its card is posted
   * (`cardPosted`); none without the turn's reply, or once its turn
   * ended.
   */
  parked(turnId: string, step: string): ParkedPost | undefined {
    const kept = this.#kept(turnId);
    if (kept === undefined || kept.upTo !== null || kept.posted === step) {
      return undefined;
    }
    const { threadId, locale, requestId, check, after, since } = kept;
    return { threadId, locale, requestId, check, after, since };
  }

  /**
   * Notes that step `step`'s card of turn `turnId` was posted, its words
   * with it up to message `through`: what the turn says next comes after
   * that, and the writes it holds next are a next card's. The alarm posts
   * it no more.
   */
  cardPosted(turnId: string, step: string, through: number): void {
    const kept = this.#kept(turnId);
    if (kept === undefined || kept.upTo !== null) {
      return;
    }
    this.#put(turnId, {
      ...kept,
      after: through,
      posted: step,
      since: Date.now(),
      retry: kept.retry?.step === step ? null : kept.retry,
    } satisfies KeptReply);
  }

  /**
   * Notes that turn `turnId`'s words up to message `through` were posted
   * with a card that wasn't (`later` posts it again): the card comes
   * again without them.
   */
  saidThrough(turnId: string, through: number): void {
    const kept = this.#kept(turnId);
    if (kept !== undefined && kept.upTo === null) {
      this.#put(turnId, { ...kept, after: through } satisfies KeptReply);
    }
  }

  /** Notes `check`, what a code run of the turn that runs read, for the card a next step posts. */
  read(check: TurnCheck): void {
    const open = this.#open();
    if (open !== undefined) {
      const [turnId, kept] = open;
      this.#put(turnId, {
        ...kept,
        check: turnCheckOf([...(kept.check ? [kept.check] : []), check]),
      } satisfies KeptReply);
    }
  }

  /** The memories every reply keeps for its notices after what its turn ends in. */
  remembered(): ChatSavedMemory[] {
    return this.#all().flatMap(([, kept]) => kept.remembered);
  }

  /**
   * Keeps `saved` for its notice after what the turn that runs ends in;
   * false without its reply.
   */
  remember(saved: ChatSavedMemory): boolean {
    const open = this.#open();
    if (open === undefined) {
      return false;
    }
    const [turnId, kept] = open;
    this.#put(turnId, {
      ...kept,
      remembered: [...kept.remembered, saved],
    } satisfies KeptReply);
    return true;
  }

  /**
   * What turn `turnId` ended in, to post once: its last answer since it
   * last posted (after message `after`, up to its end), or Stephen's line
   * that something went wrong when it gave none. The reply is forgotten;
   * none while its turn runs, or once taken.
   */
  take(turnId: string): ReplyPost | undefined {
    const kept = this.#kept(turnId);
    if (kept?.upTo === null || kept === undefined) {
      return undefined;
    }
    this.#kv.delete(`${replyKeyPrefix}${turnId}`);
    const { threadId, locale, requestId, check, remembered, since, after } =
      kept;
    return {
      threadId,
      locale,
      requestId,
      check,
      remembered,
      since,
      after,
      upTo: kept.upTo,
    };
  }

  /**
   * Has the alarm post step `step`'s card of turn `turnId` again, as Teams
   * didn't take it, at `pauseOf` the tries that failed in a row from
   * `now`: only while the turn runs.
   */
  later(
    turnId: string,
    step: string,
    now: number,
    pauseOf: (tries: number) => number
  ): void {
    const kept = this.#kept(turnId);
    if (kept === undefined || kept.upTo !== null) {
      return;
    }
    const tries = (kept.retry?.tries ?? 0) + 1;
    this.#put(turnId, {
      ...kept,
      retry: { at: now + pauseOf(tries), tries, step },
    });
  }

  /** When the alarm posts a reply again next; `undefined` for none. */
  nextRetry(): number | undefined {
    const times = this.#all().flatMap(([, kept]) =>
      kept.retry === null ? [] : [kept.retry.at]
    );
    return times.length === 0 ? undefined : Math.min(...times);
  }

  /**
   * The posts the alarm makes again by `now`, in the order the turns
   * ended (a step's card, of the turn still running, last): each turn's,
   * with its step's card or none.
   */
  due(now: number): { turnId: string; step: string | null }[] {
    return this.#all()
      .flatMap(([turnId, kept]) =>
        kept.retry !== null && kept.retry.at <= now
          ? [{ turnId, step: kept.retry.step, upTo: kept.upTo }]
          : []
      )
      .toSorted(
        (a, b) =>
          (a.upTo ?? Number.MAX_SAFE_INTEGER) -
          (b.upTo ?? Number.MAX_SAFE_INTEGER)
      )
      .map(({ turnId, step }) => ({ turnId, step }));
  }
}
