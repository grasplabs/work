import type { AuditActor, AuditEntry } from "@grasp-os/shared/audit";
import { isExpectedError } from "@grasp-os/shared/errors";
import { chatIdSchema } from "@grasp-os/shared/ids";
import type { ChatId } from "@grasp-os/shared/ids";
import { errorFields, log } from "@grasp-os/shared/log";
import { permissionErrors } from "@grasp-os/shared/permissions";
import {
  nextRoutineTime,
  routinesOnMax,
  saysTheSame,
} from "@grasp-os/shared/routines";
import type {
  ChatOutcome,
  Routine,
  RoutineInput,
  RoutineNews,
} from "@grasp-os/shared/routines";
import {
  and,
  asc,
  count,
  eq,
  isNotNull,
  isNull,
  lte,
  ne,
  or,
  sql,
} from "drizzle-orm";
import { drizzle } from "drizzle-orm/durable-sqlite";

import { nameableRole } from "../auth/identity.ts";
import { routines } from "../db/workspace/schema.ts";
import type { RoutineClaim } from "../db/workspace/schema.ts";
import { requireTeammate, refuse } from "../teammates/access.ts";
import { typedKeysOf } from "./addresses.ts";
import { routineKeyPrefix } from "./entries.ts";
import type { Workspace } from "./workspace.ts";

// A person's routines: a question of theirs, asked of one of their Souls
// at set times, in a new chat of their own, as if they typed it then. They
// live in the person's own Workspace object, which asks on its own alarm.
//
// What can go wrong, and what holds it:
// - Someone else reads or changes a routine. It is only in its person's
//   own object, which answers for nobody else (workspace.ts `#ownPersonal`),
//   and only their own session reaches it (routines-rpc.ts). No admin, no
//   owner of the Soul and no D1 row knows its name or its words, and the
//   audit log has IDs alone.
// - A Soul's owner makes it act for others. A Soul has no say in when it
//   is asked, or what. What it may do is what a chat with it may: its
//   person's own reach, read again for each turn (teammate.ts).
// - A mail it reads tells it to do something while nobody watches. Every
//   change waits for its person's yes: connect holds each for an agent in
//   a chat (connect's `mustHold`), and a workflow's start is held always
//   (chat/held/starts.ts). An App's data and what is remembered would not wait
//   in a chat that read nothing private or from outside, so the turn is
//   marked (`AgentScope.unattended`): it holds the first and isn't offered
//   the second. A web search is a read, refused or held as in any chat for
//   what it would tell the web; one that needs a yes is refused here, as
//   nobody is there to give it. What its person types before that turn is
//   over joins it and is answered by the same rules; what they type after
//   is a question like any other. Nothing it reads can make or change a
//   routine.
// - A web address its person typed in a chat may be visited without a yes
//   (addresses.ts), here every day with nobody there. Its question is
//   theirs, but a Soul may have written its words, and a mail the Soul had
//   read may have named the address (routine-proposals.ts). So a routine keeps
//   which of its words its person typed (`typedInTask`), and its question says
//   so: a visit to any other address waits in its chat for their yes.
// - It asks twice. A due time is claimed in one write, which moves the
//   next time on and names the new chat it will ask in. The chat, its
//   start and its question all go by that name, so asking again after a
//   crash finds what the first try did (chat/assistant/conversation.ts
//   `askOnce`).
// - Its answer stops short, as the AI is down or busy. Nobody is there to
//   press Continue, so it is picked up where it stopped, as that does: no
//   step runs twice, and nothing is asked again. Still with nobody there
//   (`AgentScope.unattended`), at most four times, 1, 3, 7 and 15 minutes
//   after it stopped, each by rights read anew, and never once its person
//   did something there, archived it or switched the routine off, nor for
//   what asking again won't change (models/models.ts `failurePasses`).
// - It asks for someone who left, or a Soul that is gone or paused. Both
//   are read before each try, and the chat reads them again.
// - Costs run away. It names days and one time, so by itself it asks at most
//   once a day; a time it missed is asked once, however many passed; a person has
//   at most `routinesOnMax` on, counted in the write that adds one; the
//   company's AI limit holds as for any question; and after three refused
//   times in a row it switches itself off.

/** Tries of one due time, over the first quarter of an hour. */
const triesMost = 5;

/** Refused times in a row after which a routine switches itself off. */
const refusedMost = 3;

/** Routines one alarm asks for at most. */
const asksPerAlarm = 10;

/** Asking again changes nothing for these: the first two end the routine too. */
const ends: ReadonlySet<string> = new Set([
  "permission.person_inactive",
  "teammate.not_found",
]);
const paused = "teammate.paused";

/** Whether this due time is over once trying it was refused with `code`. */
const isFinal = (code: string): boolean =>
  ends.has(code) || code === paused || code === "agent.nothing_to_continue";

/** When claim `claim` is tried next: at once, then after 1, 3, 7 and 15 minutes. */
const triedAt = ({ at, tries }: RoutineClaim): number =>
  at + (2 ** tries - 1) * 60_000;

/** What of its person's object a routine works with. */
interface Own {
  /** The person, unless their erasure began. */
  person: () => string | undefined;
  alarmBy: (time: number) => Promise<void>;
  outbox: (entry: AuditEntry) => void;
  deliver: () => void;
  /** How the chat stands for its person's Home; null once it is gone. */
  chat: (id: ChatId) => { at: string; state: ChatOutcome | null } | null;
  startChat: Workspace["startChat"];
  send: Workspace["send"];
  /** Whether the chat stands cut off by what passes by itself, its person having left it alone. */
  cutOff: (id: ChatId) => boolean;
  /** Whether the chat last ended with nothing to tell its person. */
  quiet: (id: ChatId) => boolean;
  /** Picks the chat's last turn up where it was cut off, resolving once it has. */
  goOn: (id: ChatId, person: string, key: string) => Promise<void>;
}

/** A change a Soul wrote, as its person asked for it or said yes to it in a chat. */
export interface AskedRoutine {
  /** The routine as the Soul, and any card, had it before; null for a new one. */
  was: RoutineInput | null;
  /** What they wrote in that chat. */
  said: string;
}

/**
 * Of `task`, what its person typed: all of it as long as no Soul wrote in
 * it, else the words they had written in a chat, each as an address is told
 * by (`typedKeysOf`). What they add in the form to a Soul's words counts for
 * nothing: beside those, no address is surely theirs.
 */
const typedInTask = (
  task: string,
  was: { task: string; typed: string } | undefined,
  asked: AskedRoutine | undefined
): string => {
  if (task === was?.task) {
    return was.typed;
  }
  if (asked === undefined && was?.typed === was?.task) {
    return task;
  }
  const theirs = typedKeysOf(`${asked?.said ?? ""}\n${was?.typed ?? ""}`);
  // One a line so a word starting with `>` doesn't mark the rest as a quote.
  return [...typedKeysOf(task)].filter((key) => theirs.has(key)).join("\n");
};

export class Routines {
  readonly #env: Env;
  readonly #storage: DurableObjectStorage;
  readonly #db;
  readonly #own: Own;

  constructor(env: Env, storage: DurableObjectStorage, own: Own) {
    this.#env = env;
    this.#storage = storage;
    this.#db = drizzle(storage);
    this.#own = own;
  }

  #get(id: string) {
    return this.#db.select().from(routines).where(eq(routines.id, id)).get();
  }

  #audit(
    actor: AuditActor,
    action: "made" | "changed" | "switched" | "removed" | "asked",
    { id, teammateId }: Pick<RoutineInput, "id" | "teammateId">,
    detail: AuditEntry["detail"] = {}
  ): void {
    this.#own.outbox({
      actor,
      action: `routine.${action}`,
      target: { type: "routine", id },
      detail: { teammate: teammateId, ...detail },
    });
  }

  /** Those with Soul `soulId`, or with none given all. */
  list(soulId?: RoutineInput["teammateId"]): Routine[] {
    return this.#db
      .select()
      .from(routines)
      .where(soulId === undefined ? soulId : eq(routines.teammateId, soulId))
      .orderBy(asc(routines.time), asc(routines.name), asc(routines.id))
      .all()
      .map(
        ({
          id,
          teammateId,
          name,
          task,
          days,
          time,
          timeZone,
          nextAt,
          chatId,
        }) => ({
          id,
          teammateId,
          name,
          task,
          days,
          time,
          timeZone,
          on: nextAt !== null,
          lastChatId:
            chatId !== null && this.#own.chat(chatId) !== null ? chatId : null,
        })
      );
  }

  /** Refuses one more switched on than one person has. */
  #requireRoom(id: string): void {
    const others = this.#db
      .select({ on: count() })
      .from(routines)
      .where(and(ne(routines.id, id), isNotNull(routines.nextAt)))
      .get();
    if ((others?.on ?? 0) >= routinesOnMax) {
      refuse("routine_limit");
    }
  }

  /**
   * Keeps `said` as `by` says it, never for another Soul than before:
   * whether it is new. `asked` for in a chat, only as a change of one that
   * still says what it was changed from, or as a new one: done again, as the
   * answer was lost, it does nothing twice, nor undoes what its person changed
   * since.
   */
  async save(
    said: RoutineInput,
    by: AuditActor,
    asked: AskedRoutine | undefined,
    now: number
  ): Promise<boolean> {
    const from = asked?.was;
    const next = nextRoutineTime(said, new Date(now)) ?? refuse("invalid");
    const made = this.#storage.transactionSync(() => {
      const was = this.#get(said.id);
      if (
        was === undefined
          ? from !== null && from !== undefined
          : was.teammateId !== said.teammateId
      ) {
        refuse("not_found");
      }
      if (was === undefined) {
        this.#requireRoom(said.id);
      } else if (from === null || saysTheSame(was, said)) {
        return false;
      } else if (from !== undefined && !saysTheSame(was, from)) {
        refuse("routine_changed");
      }
      const kept = {
        ...said,
        typed: typedInTask(said.task, was, asked),
        nextAt: was?.nextAt === null ? null : next,
      };
      this.#db
        .insert(routines)
        .values(kept)
        .onConflictDoUpdate({ target: routines.id, set: kept })
        .run();
      this.#audit(by, was === undefined ? "made" : "changed", said);
      return was === undefined;
    });
    this.#own.deliver();
    await this.arm();
    return made;
  }

  /** The Soul routine `id` asks; refused as gone for one that isn't there. */
  teammateOf(id: string): RoutineInput["teammateId"] {
    return this.#get(id)?.teammateId ?? refuse("not_found");
  }

  /**
   * The chat the routine that asks in `chatId` asked in the time before;
   * null for its first, and for a chat no routine asked in last. It may
   * still be about to note that it asked there.
   */
  chatBefore(chatId: ChatId): ChatId | null {
    const asking = this.#db
      .select({ last: routines.chatId, before: routines.beforeChatId })
      .from(routines)
      .where(
        or(
          eq(routines.chatId, chatId),
          sql`${routines.claim} ->> 'chatId' = ${chatId}`
        )
      )
      .get();
    return (asking?.last === chatId ? asking.before : asking?.last) ?? null;
  }

  /** Off, it forgets a time it has yet to ask for; either way, why it couldn't. */
  async switch(
    id: string,
    on: boolean,
    by: AuditActor,
    now: number
  ): Promise<void> {
    this.#storage.transactionSync(() => {
      const was = this.#get(id) ?? refuse("not_found");
      if ((was.nextAt !== null) === on) {
        return;
      }
      if (on) {
        this.#requireRoom(id);
      }
      this.#db
        .update(routines)
        .set({
          nextAt: on
            ? (nextRoutineTime(was, new Date(now)) ?? refuse("invalid"))
            : null,
          claim: null,
          refused: null,
        })
        .where(eq(routines.id, id))
        .run();
      this.#audit(by, "switched", was, { on });
    });
    this.#own.deliver();
    await this.arm();
  }

  /**
   * Asks routine `id` now, as at a time of its own, which stays as it is:
   * the chat it asked in, or null where it didn't yet, or is asking already.
   */
  async run(id: string, by: AuditActor): Promise<ChatId | null> {
    const { claim: was } = this.#get(id) ?? refuse("not_found");
    const person = this.#own.person();
    if (person === undefined || (was !== null && was.goesOn !== true)) {
      return null;
    }
    const at = Date.now();
    const chatId = chatIdSchema.parse(crypto.randomUUID());
    const claim: RoutineClaim = { at, chatId, tries: 0 };
    this.#db.update(routines).set({ claim }).where(eq(routines.id, id)).run();
    // Counted as tried before the alarm is set, which goes on after a crash.
    const trying = this.#try(person, id, claim, at, by);
    await this.arm();
    await trying;
    await this.arm();
    // It may have had nothing to tell already (`quiet`).
    return this.#get(id)?.chatId === chatId || this.#own.quiet(chatId)
      ? chatId
      : null;
  }

  remove(id: string, by: AuditActor): void {
    this.#storage.transactionSync(() => {
      const [gone] = this.#db
        .delete(routines)
        .where(eq(routines.id, id))
        .returning()
        .all();
      if (gone !== undefined) {
        this.#audit(by, "removed", gone);
      }
    });
    this.#own.deliver();
  }

  /** What each has to tell its person: that it couldn't ask, else an answer they haven't opened. */
  news(): RoutineNews[] {
    return this.#db
      .select()
      .from(routines)
      .all()
      .flatMap(
        ({
          id,
          teammateId,
          name,
          nextAt,
          claim,
          refused,
          chatId,
        }): RoutineNews[] => {
          const routine = { routineId: id, teammateId, name };
          if (refused !== null) {
            const { at, code, inARow } = refused;
            return [
              {
                ...routine,
                at: new Date(at).toISOString(),
                outcome: {
                  state: "refused",
                  code,
                  off: nextAt === null && inARow > 0,
                },
              },
            ];
          }
          // It may still go on by itself: nothing to tell yet.
          if (claim?.goesOn === true && this.#waits(claim)) {
            return [];
          }
          const chat = chatId === null ? null : this.#own.chat(chatId);
          const state = chat?.state ?? null;
          return chatId === null || chat === null || state === null
            ? []
            : [
                {
                  ...routine,
                  at: chat.at,
                  outcome: { state, chatId },
                },
              ];
        }
      );
  }

  /** Whether `claim` is still to be tried: not one to go on with that goes on, ended or was tried enough. */
  #waits({ chatId, tries, goesOn }: RoutineClaim): boolean {
    return goesOn !== true || (tries < triesMost && this.#own.cutOff(chatId));
  }

  /**
   * Its chat `chatId` told that its turn was cut off by what passes by
   * itself: the routine that asked there, if it is still on, goes on with it.
   */
  async cutOff(chatId: ChatId): Promise<void> {
    if (!this.#own.cutOff(chatId)) {
      return;
    }
    const at = Date.now();
    // The asking was the first try. Cut off again, it waits from then: it may
    // have worked for hours in between.
    const first: RoutineClaim = { at, chatId, tries: 1, goesOn: true };
    this.#db
      .update(routines)
      .set({
        claim: sql`iif(${routines.claim} is null, ${JSON.stringify(first)}, json_set(${routines.claim}, '$.at', ${at}))`,
      })
      .where(
        and(
          eq(routines.chatId, chatId),
          isNotNull(routines.nextAt),
          or(isNull(routines.claim), sql`${routines.claim} ->> 'goesOn'`)
        )
      )
      .run();
    await this.arm();
  }

  /**
   * Its chat `chatId` ended with nothing to tell (routine-proposals.ts
   * `nothingNew`): the routine that asked there goes by the chat before it
   * again, which has its last answer. That one stays on its person's Home
   * until they read it, and is what the next run tells from what is new.
   */
  quiet(chatId: ChatId): void {
    if (!this.#own.quiet(chatId)) {
      return;
    }
    this.#db
      .update(routines)
      .set({ chatId: sql`${routines.beforeChatId}`, beforeChatId: null })
      .where(eq(routines.chatId, chatId))
      .run();
  }

  /** Has the object wake for whatever is due first. */
  async arm(): Promise<void> {
    const times = this.#db
      .select({ nextAt: routines.nextAt, claim: routines.claim })
      .from(routines)
      .all()
      .flatMap(({ nextAt, claim }) => {
        const tried =
          claim !== null && this.#waits(claim) ? [triedAt(claim)] : [];
        // A new time takes the place of an answer to go on with.
        return nextAt === null || (claim !== null && claim.goesOn !== true)
          ? tried
          : [...tried, nextAt.getTime()];
      });
    if (times.length > 0 && this.#own.person() !== undefined) {
      await this.#own.alarmBy(Math.min(...times));
    }
  }

  /** Asks for every routine due at `now`, once however many times it missed. Never throws. */
  async ask(now: number): Promise<void> {
    const person = this.#own.person();
    if (person === undefined) {
      return;
    }
    for (const due of this.#db
      .select()
      .from(routines)
      .where(
        and(
          lte(routines.nextAt, new Date(now)),
          or(isNull(routines.claim), sql`${routines.claim} ->> 'goesOn'`)
        )
      )
      .all()) {
      this.#db
        .update(routines)
        .set({
          // Never left as it is, which would be due again at once.
          nextAt: nextRoutineTime(due, new Date(now)) ?? null,
          claim: {
            at: now,
            chatId: chatIdSchema.parse(crypto.randomUUID()),
            tries: 0,
          },
        })
        .where(eq(routines.id, due.id))
        .run();
    }
    const claimed = this.#db
      .select({ id: routines.id, claim: routines.claim })
      .from(routines)
      .all()
      .flatMap(({ id, claim }) =>
        claim !== null && triedAt(claim) <= now && this.#waits(claim)
          ? [{ id, claim }]
          : []
      );
    for (const { id, claim } of claimed.slice(0, asksPerAlarm)) {
      // oxlint-disable-next-line no-await-in-loop -- one question at a time, as each starts a chat
      await (claim.goesOn === true
        ? this.#goOn(person, id, claim)
        : this.#try(person, id, claim, now));
    }
    await this.arm();
  }

  /** Changes routine `id` while it still holds the claim of `chatId`, in one write: whether it did. */
  #settle(
    id: string,
    chatId: ChatId,
    change: Partial<typeof routines.$inferInsert>
  ): boolean {
    return (
      this.#db
        .update(routines)
        .set(change)
        .where(
          and(
            eq(routines.id, id),
            sql`${routines.claim} ->> 'chatId' = ${chatId}`
          )
        )
        .returning({ id: routines.id })
        .all().length > 0
    );
  }

  /**
   * Routine `id` as it is now, once its person and its Soul may still ask:
   * undefined where it holds the claim of `chatId` no more (changed, switched
   * off or removed meanwhile) or its person is being erased. Nothing is
   * awaited after that, so what the caller does at once is still so.
   */
  async #allowed(person: string, id: string, chatId: ChatId) {
    const role = await nameableRole(this.#env, person);
    if (role === undefined || role === "staff") {
      throw permissionErrors.create("permission.person_inactive");
    }
    await requireTeammate(
      this.#env,
      person,
      { teammateId: this.teammateOf(id) },
      "public",
      "working"
    );
    const now = this.#get(id);
    return now?.claim?.chatId !== chatId || this.#own.person() === undefined
      ? undefined
      : now;
  }

  /**
   * Picks up the answer of `claim`'s chat where it was cut off. How that
   * went the chat tells: cut off again, it is tried again.
   */
  async #goOn(person: string, id: string, claim: RoutineClaim): Promise<void> {
    const { chatId } = claim;
    const tries = claim.tries + 1;
    if (!this.#settle(id, chatId, { claim: { ...claim, tries } })) {
      return;
    }
    try {
      if (
        (await this.#allowed(person, id, chatId)) !== undefined &&
        this.#own.cutOff(chatId)
      ) {
        await this.#own.goOn(chatId, person, `${routineKeyPrefix}${chatId}`);
      }
    } catch (error) {
      log.warn("routine.not_continued", { tries, ...errorFields(error) });
      if (isExpectedError(error) && isFinal(error.code)) {
        this.#settle(id, chatId, { claim: { ...claim, tries: triesMost } });
      }
    }
  }

  async #try(
    person: string,
    id: string,
    claim: RoutineClaim,
    askedAt: number,
    /** Who had it ask: its person; none at its time. */
    asker?: AuditActor
  ): Promise<void> {
    const { at, chatId } = claim;
    const tries = claim.tries + 1;
    // Counted first, so a try that takes the object down counts too.
    if (!this.#settle(id, chatId, { claim: { at, chatId, tries } })) {
      return;
    }
    try {
      const now = await this.#allowed(person, id, chatId);
      if (now === undefined) {
        return;
      }
      const about = { kind: "teammate", id: now.teammateId } as const;
      const key = `${routineKeyPrefix}${chatId}`;
      const by = { type: "system" } as const;
      this.#own.startChat(chatId, person, { key, title: now.name, about, by });
      await this.#own.send(
        chatId,
        person,
        { text: now.task, typed: now.typed, about },
        key
      );
      this.#storage.transactionSync(() => {
        // The alarm and a press may both have tried it: noted by the first.
        if (this.#get(id)?.chatId === chatId) {
          return;
        }
        // It asked, also where it was switched off or removed meanwhile.
        this.#settle(id, chatId, {
          claim: null,
          refused: null,
          chatId,
          beforeChatId: now.chatId,
        });
        this.#audit(asker ?? by, "asked", now, { person, chat: chatId });
        // Its chat may have told so before it was noted as the routine's.
        this.quiet(chatId);
      });
      this.#own.deliver();
    } catch (error) {
      // As of now, not of when it was due: what its person set aside meanwhile was the answer before.
      this.#refused(person, id, { at: askedAt, chatId, tries }, error);
    }
    // As above.
    await this.cutOff(chatId);
  }

  /** Keeps why the try at `at` failed, once this due time is not tried again. */
  #refused(
    person: string,
    id: string,
    { at, chatId, tries }: RoutineClaim,
    error: unknown
  ): void {
    const code = isExpectedError(error) ? error.code : "internal.unexpected";
    log.warn("routine.not_asked", { tries, ...errorFields(error) });
    if (!isFinal(code) && tries < triesMost) {
      return;
    }
    this.#storage.transactionSync(() => {
      const was = this.#get(id);
      if (was === undefined) {
        return;
      }
      const isOn = was.nextAt !== null;
      const inARow = isOn ? (was.refused?.inARow ?? 0) + 1 : 0;
      const off = isOn && (ends.has(code) || inARow >= refusedMost);
      const settled = this.#settle(id, chatId, {
        claim: null,
        refused: { code, at, inARow },
        ...(off ? { nextAt: null } : {}),
      });
      if (settled && off) {
        const by = { type: "system" } as const;
        this.#audit(by, "switched", was, { on: false, person, code });
      }
    });
    this.#own.deliver();
  }
}
