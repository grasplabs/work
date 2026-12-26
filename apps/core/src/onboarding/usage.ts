import {
  and,
  asc,
  eq,
  gt,
  gte,
  isNotNull,
  isNull,
  lt,
  or,
  sql,
} from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";

import {
  usage,
  voiceConversations,
  voiceUse,
} from "../db/onboarding/schema.ts";
import { platformAi } from "../platform/platform-ai.ts";

// What an onboarding used, kept in its object's SQLite (store.ts): the AI,
// by day, purpose and model; and the seconds of voice said and heard for
// each person a day, which their budget goes by. A live conversation holds
// its seconds before it opens and is settled once ElevenLabs reports how
// long it ran, so conversations opened side by side share one budget.

/**
 * Why no live conversation was held (`reserveListening`): one of the
 * link's still live, all the deployment's conversations held, the link's
 * holds not yet settled, or the day's listening spent.
 */
export type ListeningRefusal = "elsewhere" | "busy" | "closing" | "spent";

/**
 * How a live conversation is counted in the onboarding's use: its own
 * kind, never Stephen's voice alone, as the agent listens, answers and
 * speaks.
 */
const conversationTook = {
  purpose: "interviews",
  model: "conversation",
} as const satisfies Took;

/**
 * How long a conversation held but not yet named at ElevenLabs counts as
 * still opening: longer than core waits on ElevenLabs as it opens one
 * (voice.ts, 10 s).
 */
const openingSeconds = 60;

// Even a call whose page disappeared needs a final duration. The alarm
// keeps only when to ask, by hold. The row owns the call and user.
const closingPrefix = "voice_closing:";
/** How soon ElevenLabs is asked how long a conversation ran, once it closed. */
export const checkCloseMs = 60_000;

/**
 * How long a missing conversation's token could still join it. Only
 * after that, while the call could still be live, can a missing reply
 * distinguish a failed join from a call the provider no longer keeps.
 */
const unjoinedSeconds = 10 * 60;

/**
 * How long a held conversation may still run, from when it was held: its
 * token may join it until `unjoinedSeconds`, and it runs the longest a
 * conversation does from then. Until ElevenLabs reports it over, it counts
 * as live that long (`reserveListening`): core never learns when it was
 * joined.
 */
const liveSeconds = unjoinedSeconds + platformAi.agent.maxConversationSeconds;

/** By then even a last-minute join has run as long as it can. */
export const settleBy = (at: string): number =>
  Date.parse(at) + liveSeconds * 1000;

/** The time `seconds` before `time` (ms since the epoch), as ISO 8601. */
const secondsBefore = (time: number, seconds: number): string =>
  new Date(time - seconds * 1000).toISOString();

/** What one model call took, to count for the onboarding. */
export interface Took {
  purpose: "reading" | "interviews" | "drawing" | "opinions";
  /** The model, or `voice` for Stephen's. */
  model: string;
  tokensIn?: number;
  tokensCached?: number;
  tokensOut?: number;
  seconds?: number;
}

/** The AI used on a day, for a purpose, by a model. */
export type UsageRow = typeof usage.$inferSelect;

/** A count as given, when it is one: a number from nothing up. */
export const counted = (value: number | undefined): number =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;

/** The onboarding's use of AI and voice, in its object's storage. */
export class OnboardingUsage {
  readonly #storage: DurableObjectStorage;
  readonly #db: DrizzleSqliteDODatabase;

  constructor(storage: DurableObjectStorage, db: DrizzleSqliteDODatabase) {
    this.#storage = storage;
    this.#db = db;
  }

  /** The AI used, by day, purpose and model. */
  all(): UsageRow[] {
    return this.#db
      .select()
      .from(usage)
      .orderBy(asc(usage.day), asc(usage.purpose), asc(usage.model))
      .all();
  }

  /** Counts one model call for the day it ends on. */
  meter(took: Took, at: string = new Date().toISOString()): void {
    const day = at.slice(0, 10);
    const add = {
      calls: 1,
      tokensIn: counted(took.tokensIn),
      tokensCached: counted(took.tokensCached),
      tokensOut: counted(took.tokensOut),
      seconds: counted(took.seconds),
    };
    this.#db
      .insert(usage)
      .values({ day, purpose: took.purpose, model: took.model, ...add })
      .onConflictDoUpdate({
        target: [usage.day, usage.purpose, usage.model],
        set: {
          calls: sql`${usage.calls} + 1`,
          tokensIn: sql`${usage.tokensIn} + ${add.tokensIn}`,
          tokensCached: sql`${usage.tokensCached} + ${add.tokensCached}`,
          tokensOut: sql`${usage.tokensOut} + ${add.tokensOut}`,
          seconds: sql`${usage.seconds} + ${add.seconds}`,
        },
      })
      .run();
  }

  /** Seconds of voice said for `who` today. */
  voiceSaid(who: string, now: string = new Date().toISOString()): number {
    const [row] = this.#db
      .select({ seconds: voiceUse.seconds })
      .from(voiceUse)
      .where(and(eq(voiceUse.who, who), eq(voiceUse.day, now.slice(0, 10))))
      .all();
    return row?.seconds ?? 0;
  }

  /**
   * Counts a line said for `who`: its seconds today, which its budget
   * goes by, and the onboarding's use of voice by purpose (`meter`).
   * The days before today go.
   */
  countVoice(
    who: string,
    purpose: Took["purpose"],
    seconds: number,
    now: string = new Date().toISOString()
  ): void {
    const day = now.slice(0, 10);
    const add = counted(seconds);
    this.#storage.transactionSync(() => {
      this.#add(who, day, add);
      this.meter({ purpose, model: "voice", seconds: add }, now);
    });
  }

  /**
   * Holds as many seconds as `who`'s `budget` for today has left, `most`
   * at the most, and returns them: none when it is spent.
   */
  hold(
    { who, budget, most }: { who: string; budget: number; most: number },
    now: string
  ): number {
    const held = Math.floor(Math.min(budget - this.voiceSaid(who, now), most));
    if (held <= 0) {
      return 0;
    }
    this.#add(who, now.slice(0, 10), held);
    return held;
  }

  /**
   * Gives back what was `held` for `who` on `day` and isn't charged for
   * the `seconds` heard: charged whole, and a second at least.
   */
  giveBack(
    { who, day, held }: { who: string; day: string; held: number },
    seconds: number
  ): void {
    const charged = Math.min(Math.max(Math.ceil(seconds), 1), held);
    this.#take(who, day, held - charged);
  }

  /** Gives everyone back today's voice, and drops every hold. */
  clearVoice(): void {
    this.#db.delete(voiceUse).run();
    this.#db.delete(voiceConversations).run();
  }

  /** Adds `seconds` to `who`'s `day`; the days before it go. */
  #add(who: string, day: string, seconds: number): void {
    this.#db.delete(voiceUse).where(lt(voiceUse.day, day)).run();
    this.#db
      .insert(voiceUse)
      .values({ who, day, seconds })
      .onConflictDoUpdate({
        target: [voiceUse.who, voiceUse.day],
        set: { seconds: sql`${voiceUse.seconds} + ${seconds}` },
      })
      .run();
  }

  /** Takes `seconds` off `who`'s `day`. */
  #take(who: string, day: string, seconds: number): void {
    if (seconds > 0) {
      this.#db
        .update(voiceUse)
        .set({ seconds: sql`max(0, ${voiceUse.seconds} - ${seconds})` })
        .where(and(eq(voiceUse.who, who), eq(voiceUse.day, day)))
        .run();
    }
  }

  /**
   * Holds `seconds` for a live conversation (voice.ts) against `who`'s
   * listening today, in one write with every check, so conversations
   * opened side by side each find what the others held:
   *
   * - `elsewhere`: one of the link's is still live, as a link has one at a
   *   time: a hold that may still run (`liveSeconds`), not in `over`
   *   (those ElevenLabs reported over as this one was asked for), and
   *   named, or still opening (`openingSeconds`) when unnamed.
   * - `busy`: the deployment holds `deploymentConversations` already,
   *   counted alike across every link.
   * - `closing`: they don't fit `budget`, but would once the link's holds
   *   not yet settled are.
   * - `spent`: they don't fit `budget`, whatever is settled.
   *
   * A call from before midnight counts as live after it. Its reservation
   * belongs to the original day, even when the provider reports the
   * duration later. A page saying it left gives nothing back.
   */
  reserveListening(
    who: string,
    {
      hold,
      seconds,
      budget,
      over = [],
      unjoined = [],
    }: {
      hold: string;
      seconds: number;
      budget: number;
      over?: readonly string[];
      unjoined?: readonly string[];
    },
    now: string = new Date().toISOString()
  ): { day: string } | { refused: ListeningRefusal } {
    return this.#storage.transactionSync(() => {
      const day = now.slice(0, 10);
      const time = Date.parse(now);
      const mayRun = secondsBefore(time, liveSeconds);
      this.#db.delete(voiceUse).where(lt(voiceUse.day, day)).run();
      // Only unnamed holds expire here. Named calls still need to
      // settle the onboarding's use even after the day's budget resets.
      this.#db
        .delete(voiceConversations)
        .where(
          and(
            isNull(voiceConversations.conversation),
            lt(voiceConversations.day, day),
            lt(voiceConversations.at, mayRun)
          )
        )
        .run();
      const opening = secondsBefore(time, openingSeconds);
      const live = this.#db
        .select()
        .from(voiceConversations)
        .where(gt(voiceConversations.at, mayRun))
        .all()
        .filter((row) => row.endedAt === null && !over.includes(row.hold));
      if (
        live.some(
          (row) =>
            row.who === who &&
            !unjoined.includes(row.hold) &&
            (row.conversation !== null || row.at > opening)
        )
      ) {
        return { refused: "elsewhere" as const };
      }
      if (live.length >= platformAi.agent.deploymentConversations) {
        return { refused: "busy" as const };
      }
      const said = this.voiceSaid(who, now);
      if (said + seconds > budget) {
        const unsettled = this.#db
          .select({ seconds: voiceConversations.seconds })
          .from(voiceConversations)
          .where(
            and(
              eq(voiceConversations.who, who),
              eq(voiceConversations.day, day)
            )
          )
          .all()
          .reduce((sum, row) => sum + row.seconds, 0);
        return {
          refused:
            said - unsettled + seconds > budget
              ? ("spent" as const)
              : ("closing" as const),
        };
      }
      this.#add(who, day, seconds);
      this.#db
        .insert(voiceConversations)
        .values({ hold, who, day, seconds, at: now })
        .run();
      return { day };
    });
  }

  /**
   * The conversation `hold` opened at ElevenLabs: named by its ID there,
   * which it is asked how long it ran by, and counted in the onboarding's
   * use at what it holds,
   * in the same write, until it is settled. Once: a name it has stands.
   */
  conversationOpened(
    who: string,
    hold: string,
    conversation: string,
    now: string = new Date().toISOString()
  ): boolean {
    return this.#storage.transactionSync(() => {
      // A repeated provider reply must not send another person into an
      // existing conversation, even when both opens arrived together.
      const [other] = this.#db
        .select({ hold: voiceConversations.hold })
        .from(voiceConversations)
        .where(eq(voiceConversations.conversation, conversation))
        .limit(1)
        .all();
      if (other !== undefined) {
        return false;
      }
      const [held] = this.#db
        .update(voiceConversations)
        .set({ conversation })
        .where(
          and(
            eq(voiceConversations.hold, hold),
            eq(voiceConversations.who, who),
            isNull(voiceConversations.conversation)
          )
        )
        .returning()
        .all();
      if (held === undefined) {
        return false;
      }
      // Settle even without a close or a return visit. Both the charge
      // and the eventual credit belong to the day of the reservation.
      this.#storage.kv.put(closingPrefix + hold, settleBy(now));
      this.meter({ ...conversationTook, seconds: held.seconds }, held.at);
      return true;
    });
  }

  /**
   * The conversation `hold` is no longer live at ElevenLabs: ended there,
   * `processing` or over. From now on it holds none of the deployment's
   * conversations (`reserveListening`), though what it held of the day
   * stays held until ElevenLabs reports how long it ran
   * (`settleListening`). Right after a hang-up ElevenLabs reports
   * `processing` for a while: counted as live, every finished interview
   * kept its slot for up to `maxConversationSeconds`.
   */
  conversationEnded(
    who: string,
    hold: string,
    now: string = new Date().toISOString()
  ): void {
    this.#db
      .update(voiceConversations)
      .set({ endedAt: now })
      .where(
        and(
          eq(voiceConversations.hold, hold),
          eq(voiceConversations.who, who),
          isNull(voiceConversations.endedAt)
        )
      )
      .run();
  }

  /**
   * A missing call stays held while its token can still join it. After
   * that, only a call that could still run and was never reported ended
   * can be refunded as a failed join. Otherwise keep its full charge.
   * Returns whether the hold was settled.
   */
  settleMissing(
    who: string,
    hold: string,
    now: string = new Date().toISOString()
  ): boolean {
    const time = Date.parse(now);
    return this.#settle(
      who,
      hold,
      (held) =>
        held.endedAt === null && time < settleBy(held.at) ? 0 : held.seconds,
      and(
        isNotNull(voiceConversations.conversation),
        lt(voiceConversations.at, secondsBefore(time, unjoinedSeconds))
      )
    );
  }

  /**
   * The conversations held for `who` that ElevenLabs named, today's and a
   * day before's that may still run (`reserveListening`), so it can be
   * asked how each stands (voice.ts); only `hold`, when named.
   */
  heldConversations(
    who: string,
    hold?: string,
    now: string = new Date().toISOString()
  ): { hold: string; conversation: string }[] {
    return this.#db
      .select({
        hold: voiceConversations.hold,
        conversation: voiceConversations.conversation,
      })
      .from(voiceConversations)
      .where(
        and(
          eq(voiceConversations.who, who),
          isNotNull(voiceConversations.conversation),
          // A new join need not wait for old accounting. The alarm
          // owns calls that can no longer affect the slot or today's use.
          hold === undefined
            ? or(
                gte(voiceConversations.day, now.slice(0, 10)),
                gte(
                  voiceConversations.at,
                  secondsBefore(Date.parse(now), liveSeconds)
                )
              )
            : eq(voiceConversations.hold, hold)
        )
      )
      .all()
      .flatMap(({ hold: named, conversation }) =>
        conversation === null ? [] : [{ hold: named, conversation }]
      );
  }

  /**
   * Has ElevenLabs asked about the conversation `hold` of `who` by `next`:
   * sooner than it was due, never later. Returns it while it is held.
   */
  closeBy(
    who: string,
    hold: string,
    next: number
  ): { hold: string; conversation: string }[] {
    return this.#storage.transactionSync(() => {
      const found = this.heldConversations(who, hold);
      const key = closingPrefix + hold;
      const due = this.#storage.kv.get<number>(key);
      if (found.length > 0 && (due === undefined || next < due)) {
        this.#storage.kv.put(key, next);
      }
      return found;
    });
  }

  /**
   * The conversation to ask ElevenLabs about at `now`, the oldest due, if
   * any is, and when the next one is due. Asked again later, unless it is
   * settled first; past the time it can report it, the full charge stays.
   */
  nextClose(now: number): {
    call?: { who: string; hold: string; conversation: string };
    next?: number | undefined;
  } {
    return this.#storage.transactionSync(() => {
      const [first, second] = [
        ...this.#storage.kv.list<number>({ prefix: closingPrefix }),
      ].toSorted(([, a], [, b]) => a - b);
      if (first === undefined || first[1] > now) {
        return { next: first?.[1] };
      }
      const [key] = first;
      const hold = key.slice(closingPrefix.length);
      const [held] = this.#db
        .select()
        .from(voiceConversations)
        .where(eq(voiceConversations.hold, hold))
        .all();
      if (held === undefined || held.conversation === null) {
        this.#storage.kv.delete(key);
        return { next: second?.[1] };
      }
      // Give the provider one more call lifetime to report the duration.
      // After that, keep the full charge and stop asking.
      const due = settleBy(held.at);
      const expires = due + liveSeconds * 1000;
      if (now >= expires) {
        this.#settle(held.who, hold, held.seconds);
        return { next: second?.[1] };
      }
      const check = Math.min(expires, now + Math.max(checkCloseMs, now - due));
      this.#storage.kv.put(key, check);
      return {
        next: Math.min(second?.[1] ?? check, check),
        call: { who: held.who, hold, conversation: held.conversation },
      };
    });
  }

  /**
   * Settles the conversation `hold` of `who` at `used` seconds, as
   * ElevenLabs reported it ran: what was held for it and it didn't use is
   * given back on the day it was held, in its listening and in the
   * onboarding's use. Once: the hold goes in the same statement that finds
   * it, so settling it again, side by side or later, gives nothing more
   * back.
   */
  settleListening(who: string, hold: string, used: number): void {
    this.#settle(who, hold, used);
  }

  /** Settles `hold` (`settleListening`), only when it also meets `when`. */
  #settle(
    who: string,
    hold: string,
    charge: number | ((held: typeof voiceConversations.$inferSelect) => number),
    when?: SQL
  ): boolean {
    return this.#storage.transactionSync(() => {
      const [held] = this.#db
        .delete(voiceConversations)
        .where(
          and(
            eq(voiceConversations.hold, hold),
            eq(voiceConversations.who, who),
            when
          )
        )
        .returning()
        .all();
      if (held === undefined) {
        return false;
      }
      this.#storage.kv.delete(closingPrefix + hold);
      const used = typeof charge === "number" ? charge : charge(held);
      const back =
        held.seconds - Math.min(held.seconds, Math.max(Math.ceil(used), 0));
      if (back <= 0) {
        return true;
      }
      this.#take(who, held.day, back);
      // Only a named one was counted in the use as it opened (`conversationOpened`).
      if (held.conversation !== null) {
        this.#db
          .update(usage)
          .set({ seconds: sql`max(0, ${usage.seconds} - ${back})` })
          .where(
            and(
              eq(usage.day, held.day),
              eq(usage.purpose, conversationTook.purpose),
              eq(usage.model, conversationTook.model)
            )
          )
          .run();
      }
      return true;
    });
  }
}
