import { errorFields, log } from "@grasp-os/shared/log";
import {
  brainTool,
  dayFrom,
  missingReasons,
} from "@grasp-os/shared/stephen-requests";
import type {
  MissingReason,
  MissingTool,
  RequestKind,
  RequestOutcome,
  RequestRating,
  RequestToolCall,
} from "@grasp-os/shared/stephen-requests";
import { and, asc, eq, lt, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import { memberMayAct } from "../auth/membership-sql.ts";
import type { ToolCall } from "../chat/assistant/tool-events.ts";
import {
  stephenRequestCards,
  stephenRequestQuestions,
  stephenRequestTopics,
  stephenRequests,
  teamMembers,
  teams,
} from "../db/core/schema.ts";
import { statementsWithin } from "../db/d1.ts";
import { readOrganization } from "../organization/organization.ts";
import type { Sorted } from "./request-sorting.ts";

// One record for each message Stephen takes on outside Grasp (GRA-1265):
// the unit his use there is counted and priced by. Written as the message
// is taken in (answer.ts), settled once he answered, and touched again by
// a press on one of his cards (card-press.ts) or on Start (workflow-offers.ts),
// or by a thumb on his answer: each of those is the same request. Only
// `done` is billed.
//
// Threat model: what a record could reveal about a person, and what stops
// each.
//
// - What they asked, or what he answered: never kept. A record holds a
//   day, a place, the person and their team, labels for what he did (its
//   kind, its outcome, the tools he called and whether each worked, what
//   was off or missing), a topic's and a question's id from the company's
//   lists (request-sorting.ts), and a thumb. No words, no values.
// - When they asked, to the minute: only the day is kept, in the
//   company's time zone; never the time.
// - What they asked, read off its question: a question is Grasp's general
//   wording (request-sorting.ts), and Stephen's week shows it only once
//   five or more people asked it (stephen-report.ts).
// - A record outliving its use, or its person: kept thirteen months, the
//   history a report over the past year reads (`keptDays`), then swept;
//   erasing a person takes theirs (organization/erasure/person-erasure.ts), and
//   a question no record points at any more goes with the sweep.
// - Counting a message twice, so billing it twice: a record is kept by
//   the platform's id for the message, taken once (`takeRequest`): a
//   resend finds it taken and writes nothing; a press or a thumb updates
//   the record it belongs to, never makes one.
// - Someone else's request touched: a press or a thumb finds a record by
//   the person the door verified, never by a value on the card alone.
// - Another request of theirs touched: a card that can be pressed later
//   is kept with the request whose answer posted it (`keepCardsOf`), and
//   a press updates that one, however much they asked in the chat since.
// - A record of someone no longer a member: written only while they are
//   one, in the statement that writes it.
// - Counting failing a turn: every write here is best effort, logged and
//   dropped, never thrown at the conversation.

/**
 * How long a record is kept: the past year and the month it is in, and
 * more. Today Stephen's week reads about eight weeks and billing the
 * current month, but the history is kept for reporting over the past
 * year, which is to come back; a record not kept can't be read back.
 */
const keptDays = 400;

/** A day in the company's time zone, `YYYY-MM-DD`; in UTC should its zone be unknown. */
export const companyDay = async (
  env: Env,
  at: Date = new Date()
): Promise<string> => {
  const { timeZone } = await readOrganization(env);
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(at);
  } catch {
    return at.toISOString().slice(0, 10);
  }
};

/** Why a refused call means he could not do it yet, by the code it was refused with. */
const missingWhy: Readonly<Record<string, MissingReason>> = {
  "agent.answers_only": "actionOff",
  "connect.class_off": "actionOff",
  "connect.class_unknown": "actionOff",
  "connect.tool_blocked": "actionOff",
  "connect.tool_off": "actionOff",
  "connect.tool_not_read_only": "actionOff",
  "connect.tool_paid": "actionOff",
  "connect.mailbox_not_pointed": "actionOff",
  "connect.never": "noAction",
  "connect.connection_not_found": "appOff",
  "connect.not_offered": "appOff",
  "permission.denied": "appOff",
  "workflow.start_denied": "workflowClosed",
};

/** A text value of a call's summary, if it has one. */
const textOf = (summary: ToolCall["summary"], key: string): string | null => {
  const value = summary[key];
  return typeof value === "string" && value !== "" ? value : null;
};

/** What a connection's call did, by how it ended: a change held, or a look-up. */
const connectionWork: Readonly<
  Partial<Record<ToolCall["outcome"], RequestKind>>
> = {
  ok: "lookedUp",
  pending: "changed",
};

/**
 * A call as a request's tool: its id, and the kind of work it was when it
 * ended so; undefined for the agent's own looking around.
 */
const heardCall = (
  call: ToolCall
):
  | {
      id: string;
      work: Partial<Record<ToolCall["outcome"], RequestKind>>;
    }
  | undefined => {
  if (call.method.startsWith("brain.")) {
    return { id: brainTool, work: {} };
  }
  if (call.method === "connections.call") {
    // By the app it is of (`microsoft`), as Stephen's week counts an
    // app's calls; by the connection's name only where the call didn't say.
    const connection =
      textOf(call.summary, "app") ??
      textOf(call.summary, "connection") ??
      "app";
    const action = textOf(call.summary, "action");
    return {
      id: action === null ? connection : `${connection}.${action}`,
      work: connectionWork,
    };
  }
  if (call.method === "workflows.offer") {
    return {
      id: `workflow:${textOf(call.summary, "workflow") ?? "workflow"}`,
      work: { ok: "workflow" },
    };
  }
  if (call.method === "apps.call") {
    return {
      id: `app:${call.target?.id ?? "app"}`,
      work: { ok: "lookedUp" },
    };
  }
  return undefined;
};

/** What a turn's calls say of a request: the tools, what was missing, and what he did. */
export interface Heard {
  tools: RequestToolCall[];
  missing: MissingTool[];
  kind: RequestKind;
  /** Whether a call did something for them: looked up, held a change, offered a start. */
  worked: boolean;
}

/**
 * What the calls of a turn say: the tools he called and how each ended,
 * what was off or missing, and the request's kind, the first that
 * applies (a workflow offered, a change held, a look-up, an answer). The
 * agent's own looking around (listing connections or workflows) is no
 * tool of the request's.
 */
export const heardFrom = (calls: readonly ToolCall[]): Heard => {
  const tools: RequestToolCall[] = [];
  const missing: MissingTool[] = [];
  const did = new Set<RequestKind>();
  for (const call of calls) {
    const heard = heardCall(call);
    if (heard === undefined) {
      continue;
    }
    const why = call.reason === null ? undefined : missingWhy[call.reason];
    if (call.outcome === "refused" && why !== undefined) {
      if (!missing.some(({ id }) => id === heard.id)) {
        missing.push({ id: heard.id, why });
      }
      continue;
    }
    const ok = call.outcome === "ok" || call.outcome === "pending";
    tools.push({ id: heard.id, ok });
    const kind = heard.work[call.outcome];
    if (kind !== undefined) {
      did.add(kind);
    }
  }
  const kind =
    (["workflow", "changed", "lookedUp"] as const).find((each) =>
      did.has(each)
    ) ?? "answered";
  return { tools, missing, kind, worked: kind !== "answered" };
};

/**
 * Whether a request's outcome rests on whether his answer answered it: a
 * turn that answered, did nothing for them and lacked nothing. Any other
 * turn's own outcome says it (`outcomeOf`), with no model asked.
 */
export const answerDecides = (
  ended: "answered" | "stopped" | "failed",
  { worked, missing }: Pick<Heard, "worked" | "missing">
): boolean => ended === "answered" && !worked && missing.length === 0;

/**
 * How a request ended, from how its turn ended and what it did: a turn
 * that answered is `done`, unless all it came to was what he could not do
 * (`notPossible`), or he said he didn't know or asked something back
 * (`unanswered`, as its sorting judged it). An answer and nothing else
 * that couldn't be judged (no model may, or the call failed) is
 * `unanswered` too: billed only once it is known he answered.
 */
export const outcomeOf = (
  ended: "answered" | "stopped" | "failed",
  heard: Heard,
  sorted: Sorted | null
): RequestOutcome => {
  if (ended !== "answered") {
    return ended;
  }
  if (heard.missing.length > 0 && !heard.worked) {
    return "notPossible";
  }
  if (answerDecides(ended, heard) && sorted?.answered !== true) {
    return "unanswered";
  }
  return "done";
};

/** The team a person is counted in: the first of theirs by name, if any. */
const teamOf = async (env: Env, userId: string): Promise<string | null> => {
  const [team] = await drizzle(env.DB)
    .select({ id: teams.id })
    .from(teamMembers)
    .innerJoin(teams, eq(teams.id, teamMembers.teamId))
    .where(eq(teamMembers.userId, userId))
    .orderBy(asc(teams.name), asc(teams.id))
    .limit(1);
  return team?.id ?? null;
};

/**
 * Takes in the request `messageId` of `userId` in `platform`, once: its
 * id when this took it, null when it was taken before (the platform sent
 * the message again) or they are no longer a member. It stands as
 * `stopped` until it is settled, so a turn cut off for good is never
 * billed.
 */
export const takeRequest = async (
  env: Env,
  {
    platform,
    messageId,
    userId,
  }: { platform: string; messageId: string; userId: string }
): Promise<string | null> => {
  const id = `${platform}:${messageId}`;
  try {
    const [day, teamId] = await Promise.all([
      companyDay(env),
      teamOf(env, userId),
    ]);
    const written = await drizzle(env.DB).run(
      sql`INSERT INTO ${stephenRequests}
        (id, day, place, person_id, team_id, kind, outcome, tools, missing)
        SELECT ${id}, ${day}, ${platform}, ${userId}, ${teamId}, 'answered',
          'stopped', '[]', '[]'
        WHERE ${memberMayAct(userId)}
        ON CONFLICT (id) DO NOTHING`
    );
    return written.meta.changes > 0 ? id : null;
  } catch (error) {
    log.warn("stephen_requests.untaken", { platform, ...errorFields(error) });
    return null;
  }
};

const toolsSchema = z.array(z.object({ id: z.string(), ok: z.boolean() }));

/** The tools a record keeps, as JSON; none if it doesn't parse. */
export const toolsIn = (stored: string): RequestToolCall[] => {
  try {
    return toolsSchema.parse(JSON.parse(stored));
  } catch {
    return [];
  }
};

const missingSchema = z.array(
  z.object({ id: z.string(), why: z.enum(missingReasons) })
);

/** What a record keeps as off or missing, as JSON; none if it doesn't parse. */
const missingIn = (stored: string): MissingTool[] => {
  try {
    return missingSchema.parse(JSON.parse(stored));
  } catch {
    return [];
  }
};

/** Kinds from strongest to weakest: the first that applies (`heardFrom`). */
const kindsByStrength = [
  "workflow",
  "changed",
  "lookedUp",
  "answered",
] as const;

/**
 * Outcomes from strongest to weakest: finished work stands, whatever a
 * later turn for the same message ended in. `stopped` is what a request
 * stands as until it is settled (`takeRequest`), so any outcome is more.
 */
const outcomesByStrength = [
  "done",
  "unanswered",
  "notPossible",
  "failed",
  "stopped",
] as const;

/** The stronger of `a` and `b`, by `ranked`, strongest first; `b` for an unknown `a`. */
const stronger = <T extends string>(ranked: readonly T[], a: string, b: T): T =>
  ranked.find((each) => each === a || each === b) ?? b;

/** How a taken request ended, to settle it. */
export interface Settled {
  ended: "answered" | "stopped" | "failed";
  sorted: Sorted | null;
}

/** What request `id` keeps of what its turns did, as `heardFrom` reads a turn. */
const recordOf = async (
  env: Env,
  id: string
): Promise<
  | (Heard & {
      outcome: string;
      topicId: string | null;
      questionId: string | null;
    })
  | undefined
> => {
  const [row] = await drizzle(env.DB)
    .select({
      kind: stephenRequests.kind,
      outcome: stephenRequests.outcome,
      tools: stephenRequests.tools,
      missing: stephenRequests.missing,
      topicId: stephenRequests.topicId,
      questionId: stephenRequests.questionId,
    })
    .from(stephenRequests)
    .where(eq(stephenRequests.id, id));
  if (row === undefined) {
    return undefined;
  }
  const kind = stronger(kindsByStrength, row.kind, "answered");
  return {
    kind,
    worked: kind !== "answered",
    tools: toolsIn(row.tools),
    missing: missingIn(row.missing),
    outcome: row.outcome,
    topicId: row.topicId,
    questionId: row.questionId,
  };
};

/** What a request keeps of what its turns did, as stored. */
type DoneRow = Pick<
  typeof stephenRequests.$inferSelect,
  "kind" | "tools" | "missing"
>;

/**
 * Most times a change to what request `id`'s turns did is read again,
 * as another writer changed it between the read and the write.
 */
const doneWritesMost = 8;

/**
 * Changes what request `id`'s turns did (its kind, tools and what was
 * missing) by `change`, from the record as it is now: written only while
 * the record still reads as it did, else read again and changed again.
 * A turn's calls and a press on one of its cards write it from
 * different places (the conversation's object, the press), and D1 runs no
 * transaction across a read and a write, so neither overwrites the
 * other. The record as written; none for no such request, or `change`
 * leaving it as it is.
 */
const changeDone = async (
  env: Env,
  id: string,
  change: (now: DoneRow) => DoneRow | undefined
): Promise<DoneRow | undefined> => {
  const db = drizzle(env.DB);
  for (let tries = 0; tries < doneWritesMost; tries += 1) {
    // oxlint-disable-next-line no-await-in-loop -- read again after another's write
    const [now] = await db
      .select({
        kind: stephenRequests.kind,
        tools: stephenRequests.tools,
        missing: stephenRequests.missing,
      })
      .from(stephenRequests)
      .where(eq(stephenRequests.id, id));
    if (now === undefined) {
      return undefined;
    }
    const changed = change(now);
    if (changed === undefined) {
      return now;
    }
    // oxlint-disable-next-line no-await-in-loop -- see above
    const written = await db
      .update(stephenRequests)
      .set(changed)
      .where(
        and(
          eq(stephenRequests.id, id),
          eq(stephenRequests.kind, now.kind),
          eq(stephenRequests.tools, now.tools),
          eq(stephenRequests.missing, now.missing)
        )
      )
      .returning({ id: stephenRequests.id });
    if (written.length > 0) {
      return changed;
    }
  }
  throw new Error("The request kept changing under its write");
};

/**
 * Adds what one of request `id`'s turns did (its tools, what was missing
 * and the kind of work it was) to what its turns before did, as soon as
 * it answered, before any card of its answer can be pressed: a press then
 * has the tools it changes. A message may be answered more than once (as
 * its run waits on a change it held, and once that same run heard it
 * decided), so a record is never overwritten: its tools are all of theirs,
 * and its kind the strongest. What the record is now; what `calls` say
 * should it not be read. It still stands as `stopped`, unbilled, until it
 * is settled.
 */
export const heardRequest = async (
  env: Env,
  id: string,
  { calls }: { calls: readonly ToolCall[] }
): Promise<Heard> => {
  const heard = heardFrom(calls);
  try {
    let merged: Heard = heard;
    const written = await changeDone(env, id, (now) => {
      const kind = stronger(kindsByStrength, now.kind, heard.kind);
      const missing = missingIn(now.missing);
      merged = {
        kind,
        worked: kind !== "answered",
        // A press since may have said a tool didn't work: it stands.
        tools: [...toolsIn(now.tools), ...heard.tools],
        missing: [
          ...missing,
          ...heard.missing.filter(
            ({ id: tool }) => !missing.some((each) => each.id === tool)
          ),
        ],
      };
      return {
        kind: merged.kind,
        tools: JSON.stringify(merged.tools),
        missing: JSON.stringify(merged.missing),
      };
    });
    return written === undefined ? heard : merged;
  } catch (error) {
    log.warn("stephen_requests.unheard", errorFields(error));
    return heard;
  }
};

/**
 * Settles request `id` as one of its turns ended, from what its turns did
 * (`heardRequest`, and what a press on a card said since): its outcome
 * the strongest any of them came to, so finished work stays billed.
 */
export const settleRequest = async (
  env: Env,
  id: string,
  { ended, sorted }: Settled
): Promise<void> => {
  try {
    const record = await recordOf(env, id);
    if (record === undefined) {
      return;
    }
    await drizzle(env.DB)
      .update(stephenRequests)
      .set({
        outcome: stronger(
          outcomesByStrength,
          record.outcome,
          outcomeOf(ended, record, sorted)
        ),
        topicId: sorted?.topicId ?? record.topicId,
        questionId: sorted?.questionId ?? record.questionId,
      })
      .where(eq(stephenRequests.id, id));
  } catch (error) {
    log.warn("stephen_requests.unsettled", errorFields(error));
  }
};

/**
 * Keeps the cards `keys` names (`write:<id>`, `offer:<id>`) as request
 * `requestId`'s, as its answer posts them; nothing without a request.
 */
export const keepCardsOf = async (
  env: Env,
  requestId: string | null,
  keys: readonly string[]
): Promise<void> => {
  if (requestId === null || keys.length === 0) {
    return;
  }
  try {
    const db = drizzle(env.DB);
    const now = new Date();
    const [first, ...rest] = statementsWithin(keys, (part) =>
      db
        .insert(stephenRequestCards)
        .values(part.map((key) => ({ key, requestId, createdAt: now })))
        .onConflictDoNothing()
    );
    if (first !== undefined) {
      await db.batch([first, ...rest]);
    }
  } catch (error) {
    log.warn("stephen_requests.cards_unkept", errorFields(error));
  }
};

/**
 * The request of `userId` card `key` was posted for: the one a press on
 * it belongs to, whatever they asked in the chat since.
 */
const requestOfCard = async (env: Env, userId: string, key: string) => {
  const [found] = await drizzle(env.DB)
    .select({ id: stephenRequests.id, tools: stephenRequests.tools })
    .from(stephenRequestCards)
    .innerJoin(
      stephenRequests,
      eq(stephenRequests.id, stephenRequestCards.requestId)
    )
    .where(
      and(
        eq(stephenRequestCards.key, key),
        eq(stephenRequests.personId, userId)
      )
    )
    .limit(1);
  return found;
};

/**
 * A press on a card of held changes ran them: the request the card was
 * posted for notes the one that failed (`writeId`, by its `action`) as a
 * tool that didn't work. A change shown to confirm was billed as shown,
 * pressed or not.
 */
export const pressedChanges = async (
  env: Env,
  {
    userId,
    writeId,
    action,
  }: { userId: string; writeId: string; action: string }
): Promise<void> => {
  try {
    const request = await requestOfCard(env, userId, `write:${writeId}`);
    if (request === undefined) {
      return;
    }
    await changeDone(env, request.id, (now) => {
      let left = true;
      const tools = toolsIn(now.tools).map((tool) => {
        if (!(left && tool.ok && tool.id.endsWith(`.${action}`))) {
          return tool;
        }
        left = false;
        return { ...tool, ok: false };
      });
      return { ...now, tools: JSON.stringify(tools) };
    });
  } catch (error) {
    log.warn("stephen_requests.press_unkept", errorFields(error));
  }
};

/**
 * A press on Start, on the card of offer `offerId` of workflow
 * `workflowId`: the request that offered it is a workflow's, and its tool
 * says whether it started.
 */
export const pressedStart = async (
  env: Env,
  {
    userId,
    offerId,
    workflowId,
    started,
  }: { userId: string; offerId: string; workflowId: string; started: boolean }
): Promise<void> => {
  try {
    const request = await requestOfCard(env, userId, `offer:${offerId}`);
    if (request === undefined) {
      return;
    }
    const id = `workflow:${workflowId}`;
    await changeDone(env, request.id, (now) => {
      const tools = toolsIn(now.tools);
      const at = tools.findIndex((tool) => tool.id === id);
      const next =
        at === -1
          ? [...tools, { id, ok: started }]
          : tools.map((tool, index) =>
              index === at ? { id, ok: started } : tool
            );
      return { ...now, kind: "workflow", tools: JSON.stringify(next) };
    });
  } catch (error) {
    log.warn("stephen_requests.press_unkept", errorFields(error));
  }
};

/** Keeps the thumb `userId` gave their own request `requestId`'s answer; another's is left alone. */
export const rateRequest = async (
  env: Env,
  {
    userId,
    requestId,
    rating,
  }: { userId: string; requestId: string; rating: RequestRating }
): Promise<boolean> => {
  try {
    const written = await drizzle(env.DB)
      .update(stephenRequests)
      .set({ rating })
      .where(
        and(
          eq(stephenRequests.id, requestId),
          eq(stephenRequests.personId, userId)
        )
      );
    return written.meta.changes > 0;
  } catch (error) {
    log.warn("stephen_requests.rating_unkept", errorFields(error));
    return false;
  }
};

/**
 * Deletes requests past their thirteen months, the questions and topics
 * nothing points at any more that are older than a day (a name just made
 * waits for the request that made it), and the cards whose request is
 * gone, a day on.
 */
export const sweepStephenRequests = async (
  env: Env,
  now: Date
): Promise<void> => {
  const today = now.toISOString().slice(0, 10);
  const db = drizzle(env.DB);
  await db
    .delete(stephenRequests)
    .where(lt(stephenRequests.day, dayFrom(today, -keptDays)));
  await db.delete(stephenRequestQuestions).where(
    sql`${stephenRequestQuestions.createdAt} < ${now.getTime() - 86_400_000}
        AND NOT EXISTS (SELECT 1 FROM ${stephenRequests}
          WHERE ${stephenRequests.questionId} = ${stephenRequestQuestions.id})`
  );
  // The topics, likewise, once no question points at them either: a name
  // rests on one person's message, so it goes with the last request that
  // points at it, swept or erased (GRA-1923). An older topic that just lost
  // its last request and is sorted into again as the sweep runs can go
  // before the new request is kept with its id: that one
  // request then points at a topic that is gone. Harmless: nothing shows a
  // topic's name.
  await db.delete(stephenRequestTopics).where(
    sql`${stephenRequestTopics.createdAt} < ${now.getTime() - 86_400_000}
        AND NOT EXISTS (SELECT 1 FROM ${stephenRequests}
          WHERE ${stephenRequests.topicId} = ${stephenRequestTopics.id})
        AND NOT EXISTS (SELECT 1 FROM ${stephenRequestQuestions}
          WHERE ${stephenRequestQuestions.topicId} = ${stephenRequestTopics.id})`
  );
  // Cards whose request is gone (swept or erased), a day on.
  await db.delete(stephenRequestCards).where(
    sql`${stephenRequestCards.createdAt} < ${now.getTime() - 86_400_000}
        AND NOT EXISTS (SELECT 1 FROM ${stephenRequests}
          WHERE ${stephenRequests.id} = ${stephenRequestCards.requestId})`
  );
};
