import {
  oversizedChatQuestion,
  oversizedRunResult,
  runStatusText,
} from "@grasp-os/brain/skills";
import type { AuditEntry } from "@grasp-os/shared/audit";
import { chatIdSchema } from "@grasp-os/shared/ids";
import { log } from "@grasp-os/shared/log";
import { redact } from "@grasp-os/shared/redact";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { DrizzleD1Database } from "drizzle-orm/d1";

import { workflowsWithoutSources } from "../apps/provenance.ts";
import { auditedBatch, outboxedWhere } from "../audit/outbox.ts";
import { membersAmong } from "../auth/identity.ts";
import { chatTurnOf, chatsOf } from "../chat/source-keys.ts";
import {
  brainHandOvers,
  workflowResourceRuns,
  workflowStartReceipts,
} from "../db/core/schema.ts";
import { inList } from "../db/d1.ts";
import {
  claimOf,
  drawingOf,
  drawingSource,
  kickoffOf,
  kickoffSource,
  opinionOf,
  rosterOf,
  rosterSource,
} from "../onboarding/brain-bridge.ts";
import { opinionSource } from "../onboarding/company-opinions.ts";
import { claimSource } from "../onboarding/team-claims.ts";
import { channelConversation, workspace } from "../platform/durable-objects.ts";
import {
  channelWorkspaceId,
  personalWorkspaceId,
} from "../platform/personal-workspace.ts";
import { proposeAfterRuns } from "../skills/proposals.ts";
import type { RunRow } from "../workflows/resource-run-rows.ts";
import { readRunResults } from "../workflows/resource-runs.ts";
import { detailsRemoved } from "../workflows/retention.ts";
import { readAnythingOf } from "../workflows/run-evidence.ts";
import { erasuresBegun } from "./erasure-begun.ts";
import type { HandOverProducer, TakenHandOver } from "./handover-notes.ts";
import {
  endedHandOver,
  handOverProducers,
  openNotings,
  pendingHandOvers,
  settleRelay,
  stillOpen,
} from "./handover-notes.ts";
import { queueHandOvers } from "./index.ts";
import type { HandOverOutcome, Handed, Producers, SourceRef } from "./index.ts";
import { chatSource, runSource } from "./origins.ts";
import { holdsRunSql } from "./run-access.ts";
import { runSourceInUse } from "./run-sources.ts";

// What core hands over to the Brain (GRA-1727), each source with who
// may read it, read from core's own records when the Brain's work queue
// runs its hand-over (brain/work.ts `workBrain`), never from what a caller
// said or what waited in a queue. Each producer registers its source's
// key and how it is read here (`producers`), and the audit events that
// note it in brain/handover-notes.ts:
//
// - An independent workflow run that ended (`run:<id>`): once, change
//   `end`, how it ended and what it returned (or its failure's code), as
//   one text with its credentials redacted (`redact`, once, over exactly
//   that text: a result is often a copy of what a connection answered;
//   not yet behind an escaped newline in a JSON string, GRA-1880), for
//   the person it acted for alone; nothing from a run whose details are
//   past their retention. Nothing is handed over for a person who no
//   longer holds the workflow's role (skipped `no_role`), and what was is
//   taken out of use once they lose it (brain/run-sources.ts, GRA-1829).
//   A run an App started for its person requires no workflow role. For
//   either kind of run, a workflow with sources whose access may change
//   hands over only the status, even while the person can read them. A run that
//   read anything that may be withheld later (run-evidence.ts
//   `readAnythingOf`: a version its recalls were handed, a memory its entity
//   reads rested on, what the chat that started it had read, a read it
//   kept through a connection, GRA-1828) hands over
//   only how it ended, never what it returned: the Brain never holds a
//   second copy of what it read, which would outlive that source being
//   narrowed or erased, or a person's erasure (GRA-1731, GRA-1996). So
//   does a run that took in what came from outside the company, or whose
//   kept state came from one that did (`readAnythingOf` too: a read through
//   a connection, kept or not; an answer of an App that may hold such
//   data; an event from outside; a start by a trigger that isn't a
//   schedule, a mail to an email trigger's address or a webhook's body
//   from anyone): recalled into its person's chats, a third party's words
//   would read as the company's own, where the Brain's own copy of a
//   connection's data is keyed to that connection and named as outside
//   data (chat/assistant/run-result.ts `describeRun`).
//
// - A turn of a person's own chat (`chat:<person>/<chat>/<answer>`), in
//   their own store alone, in its chat's group (brain/origins.ts):
//   once, change `answer`: what they asked, their words alone. Never what
//   was answered: an answer can quote anything its prompt held (a step's
//   result, an earlier turn's, the recall, instruction files, memories,
//   skills), and its copy here would outlive that being erased or the
//   person losing it, until GRA-1855 gives an answer a record of what it
//   used. Only while the chat is still theirs, in Grasp's
//   own app, shared with no one and not being deleted, as
//   their Workspace holds it now (workspace.ts `turnForBrain`), which reads
//   the question from the chat's own transcript by its own message ID; a
//   turn nobody asked for there and then is never noted. Deleting the chat
//   erases them all in one call before its rows go (`eraseChat`).
//
// Nothing for a person whose erasure has begun (core's `personErasures`):
// a reader answers `erased`, with the readers it would have named, and the
// Brain closes the source's key. What is gone answers `gone`, with why
// (`HandOverSkip`, a fixed set), and nothing is added.
//
// Each hand-over is audited without content, ids only, the same for every
// producer (brain/handovers.ts `handOver`): `brain.source.handover_started`
// before its text leaves core, then exactly one outcome:
// `brain.source.handed_over` with the Brain's version,
// `brain.source.handover_refused` when it was refused for good (what it
// adds was erased, or its one reader's erasure began), or
// `brain.source.handover_skipped` with why it is not handed over after
// all. So a noting event never stands alone in the log. The outcome is
// written here, in the same batch that ends the noted hand-over
// (brain/handover-notes.ts), and only while it is open as the attempt read it
// before reading its source: an attempt tried again after its answer was
// lost, or after it failed past its outcome (closing a key), records
// nothing more, and one whose noting was replaced by a newer leaves its
// outcome to the newer's. A start is recorded by each attempt whose text
// leaves core, also only while its noted hand-over is open. Each is added
// through core's `addSource`, which picks the store its readers belong in;
// nothing here assumes which.

/** How a run may end: only an ended run is handed over. */
const endedStatuses: ReadonlySet<string> = new Set([
  "completed",
  "failed",
  "cancelled",
]);

/** A source's read that failed with `reason`: its item is tried again. */
const failedRead = (reason: unknown): PromiseSettledResult<Handed> => ({
  status: "rejected",
  reason,
});

/** A source's read that answered `handed`. */
const read = (handed: Handed): PromiseSettledResult<Handed> => ({
  status: "fulfilled",
  value: handed,
});

/**
 * A run can echo data a caller supplied without ever reading the source
 * itself. Run access alone cannot prove every input is still readable.
 * Keep only the status for these runs, without fetching their results
 * or failures. A later change of audience then leaves no copy behind.
 */
const resultsForBrain = async (env: Env, rows: readonly RunRow[]) => {
  const withoutSources = await workflowsWithoutSources(
    env,
    rows.map(({ workflowResourceId }) => workflowResourceId)
  );
  const eligible: RunRow[] = [];
  const results: Awaited<ReturnType<typeof readRunResults>> = new Map();
  for (const row of rows) {
    if (withoutSources.has(row.workflowResourceId)) {
      eligible.push(row);
    } else {
      results.set(row.id, { status: "fulfilled", value: {} });
    }
  }
  if (eligible.length > 0) {
    for (const [id, result] of await readRunResults(env, eligible)) {
      results.set(id, result);
    }
  }
  return results;
};

// Only a completed transfer for the requester can supply a private bookmark.
// The status is unary-plussed off its index, which would otherwise read every
// completed run of the company to find the ones asked for by ID.
const bookmarkCondition = (person: string | undefined) => {
  const runs = workflowResourceRuns;
  return person === undefined
    ? undefined
    : and(
        eq(runs.principalId, person),
        eq(workflowStartReceipts.principalId, person),
        sql`+${runs.status} = 'completed'`,
        sql`${runs.endedAt} IS NOT NULL AND NOT EXISTS (
          SELECT 1 FROM ${brainHandOvers}
          WHERE ${brainHandOvers.producer} = 'run' AND ${brainHandOvers.sourceId} = ${runs.id}
        )`
      );
};

const missingResult = (person: string | undefined, value: unknown) =>
  person !== undefined &&
  (value === undefined ||
    value === null ||
    (typeof value === "string" && value.trim() === "") ||
    (typeof value === "object" && Object.keys(value).length === 0));

const runEnd = "end";

/**
 * Runs `ids`, each ended, as it ended: how, and what it returned or failed
 * with; in their order. Read together: their rows, receipts, whether the
 * person still holds the workflow or its originating App's binding in
 * one statement, their persons' erasures in one, and what they returned
 * (`readRunResults`) and whether they read anything (`readAnythingOf`) a few
 * statements for all.
 */
const runsOfIds = async (
  env: Env,
  ids: readonly string[],
  resultFor?: string
): Promise<PromiseSettledResult<Handed>[]> => {
  const runs = workflowResourceRuns;
  const rows = await drizzle(env.DB)
    .select({
      row: runs,
      detailsRemovedAt: workflowStartReceipts.detailsRemovedAt,
      held: sql<number>`${holdsRunSql(env)}`,
    })
    .from(runs)
    .leftJoin(workflowStartReceipts, eq(workflowStartReceipts.id, runs.id))
    .where(and(inList(runs.id, ids), bookmarkCondition(resultFor)));
  const byId = new Map(rows.map((each) => [each.row.id, each]));
  const erased = await erasuresBegun(
    env,
    rows.map(({ row }) => row.principalId)
  );
  const handed = new Map<string, PromiseSettledResult<Handed>>();
  const kept: (typeof rows)[number]["row"][] = [];
  /** Each source as read, in order. */
  const inOrder = () =>
    ids.map(
      (id) => handed.get(id) ?? failedRead(new Error("The run was not read"))
    );
  for (const id of ids) {
    const found = byId.get(id);
    if (found === undefined) {
      handed.set(id, read({ kind: "gone", skipped: "deleted" }));
    } else if (endedStatuses.has(found.row.status)) {
      const { row } = found;
      const readers = { kind: "owner", personId: row.principalId } as const;
      if (erased.has(row.principalId)) {
        handed.set(id, read({ kind: "erased", readers }));
      } else if (found.held !== 1) {
        // The workflow role or, for an App start, the originating App's
        // live binding must still allow the result at hand-over.
        handed.set(id, read({ kind: "gone", skipped: "no_role" }));
      } else if (
        detailsRemoved({
          endedAt: row.endedAt,
          detailsRemovedAt: found.detailsRemovedAt ?? null,
        })
      ) {
        handed.set(id, read({ kind: "gone", skipped: "past_retention" }));
      } else {
        kept.push(row);
      }
    } else {
      // Only a run's end notes it, and an ended run never runs again:
      // tried again by the queue's rules, never read as gone.
      handed.set(
        id,
        failedRead(new Error("The run has not ended: handed over later"))
      );
    }
  }
  if (kept.length === 0) {
    return inOrder();
  }
  const [results, readAny] = await Promise.all([
    resultsForBrain(env, kept),
    readAnythingOf(
      env,
      kept.map(({ id }) => id)
    ),
  ]);
  for (const row of kept) {
    const result = results.get(row.id);
    if (result?.status === "fulfilled") {
      const { result: returned, error } = result.value;
      // How it ended, and a failure by its code alone, which the run's
      // row keeps: the same text whether the engine still answers or not.
      const restricted = readAny.has(row.id);
      const ending = [
        runStatusText(row.status),
        ...(restricted || error?.code === undefined || error.code === null
          ? []
          : [`Failed: ${error.code}`]),
      ];
      const shown = restricted ? undefined : returned;
      // Saving needs the actual result. A normal hand-over still keeps its
      // status when there is no result or the evidence can't be copied.
      if (missingResult(resultFor, shown)) {
        handed.set(row.id, read({ kind: "gone", skipped: "no_text" }));
        continue;
      }
      handed.set(
        row.id,
        read({
          kind: "source",
          change: runEnd,
          // Credentials redacted once, over exactly the text kept: what a
          // run returns may copy an outside system's answer (GRA-2002).
          // The run itself still shows what it returned.
          text: redact(
            [
              ...ending,
              ...(shown === undefined ? [] : [JSON.stringify(shown)]),
            ].join("\n\n")
          ),
          // Never a cut part of a result, which would read as half a
          // document.
          whenTooLarge: [...ending, oversizedRunResult].join("\n\n"),
          readers: { kind: "owner", personId: row.principalId },
        })
      );
    } else {
      handed.set(row.id, failedRead(result?.reason));
    }
  }
  return inOrder();
};

// Resolve the exact redacted text again under the same evidence, source,
// role and retention rules. A pending transfer may already have written
// its file, but cannot yet prove it handed the result over.
export const resultForBookmark = async (
  env: Env,
  person: string,
  runId: string
) => {
  const [result] = await runsOfIds(env, [runId], person);
  if (result?.status !== "fulfilled") {
    return null;
  }
  const { value } = result;
  // A workflow may have gained a source since capture. The person can
  // still remove a bookmark they can read, even when a new save is refused.
  if (value.kind === "gone" && value.skipped === "no_text") {
    return { change: runEnd, text: null };
  }
  return value.kind === "source" ? value : null;
};

/** How a producer of a person's own conversation turns reads one (`ownTurnsOf`). */
interface OwnTurns {
  said: (
    env: Env,
    turn: { personId: string; chatId: string; answerId: number }
  ) => Promise<
    | { kind: "question"; question: string }
    | { kind: "skipped"; reason: "deleted" | "no_text" }
    | { kind: "deleting" }
  >;
  group: (personId: string, chatId: string) => SourceRef;
  whenTooLarge: string;
}

/**
 * Turns `ids` of people's own conversations with the platform's
 * assistant, in their order, each as `said` reads it where it is kept
 * now: a chat, by their Workspace, or a direct message in a chat app, by
 * its own object. Their people's erasures and memberships are read once
 * for all.
 */
const ownTurnsOf = async (
  env: Env,
  ids: readonly string[],
  { said, group, whenTooLarge }: OwnTurns
): Promise<PromiseSettledResult<Handed>[]> => {
  const turns = ids.map((id) => chatTurnOf(id));
  const people = [
    ...new Set(
      turns.flatMap((turn) => (turn === undefined ? [] : [turn.personId]))
    ),
  ];
  const erased = await erasuresBegun(env, people);
  const members = await membersAmong(
    env,
    people.filter((personId) => !erased.has(personId))
  );
  return await Promise.allSettled(
    turns.map(async (turn): Promise<Handed> => {
      if (turn === undefined) {
        return { kind: "gone", skipped: "deleted" };
      }
      const { personId, chatId } = turn;
      const readers = { kind: "owner", personId } as const;
      if (erased.has(personId)) {
        return { kind: "erased", readers };
      }
      if (!members.has(personId)) {
        return { kind: "gone", skipped: "not_a_member" };
      }
      const answer = await said(env, turn);
      if (answer.kind === "deleting") {
        // Neither kept nor gone yet: a throw, so the queue tries it again
        // by its own rules (later, and parked after too many), and it ends
        // as the deletion did: skipped as `deleted`, or handed over.
        throw new Error("The chat is being deleted: handed over later");
      }
      if (answer.kind === "skipped") {
        return { kind: "gone", skipped: answer.reason };
      }
      return {
        kind: "source",
        change: "answer",
        text: answer.question,
        whenTooLarge,
        readers,
        group: group(personId, chatId),
      };
    })
  );
};

/** `read` for a page: each source read on its own, all at once. */
const eachAlone =
  (one: (env: Env, id: string) => Promise<Handed>) =>
  async (
    env: Env,
    ids: readonly string[]
  ): Promise<PromiseSettledResult<Handed>[]> =>
    await Promise.allSettled(ids.map(async (id) => await one(env, id)));

/** A person's own chats' turns, as their Workspace holds them now. */
const chatTurns: OwnTurns = {
  said: async (env, { personId, chatId, answerId }) =>
    await workspace(env, personalWorkspaceId(personId)).turnForBrain(
      chatId,
      personId,
      answerId
    ),
  group: chatSource,
  whenTooLarge: oversizedChatQuestion,
};

/** A person's direct message in a chat app, as its own object holds it now. */
const channelTurns: OwnTurns = {
  said: async (env, { personId, chatId, answerId }) =>
    await channelConversation(env, {
      workspaceId: channelWorkspaceId(personId),
      chatId: chatIdSchema.parse(chatId),
    }).turnForBrain(personId, answerId),
  group: (personId, chatId) => chatSource(personId, chatId, "channel"),
  whenTooLarge: "A question asked in a chat app, too large to keep.",
};

/**
 * Every producer (brain/handover-notes.ts `handOverProducers`): its source
 * for an id it noted (brain/origins.ts), how a page of its sources is
 * read as their records hold them now, in order, and what the ids of its
 * sources that name a person start with (`ofPerson`), for that person's
 * erasure (`endHandOversOf`): null when its ids name nobody.
 */
const producers: Record<
  HandOverProducer,
  {
    source: (id: string) => SourceRef;
    read: (
      env: Env,
      ids: readonly string[]
    ) => Promise<PromiseSettledResult<Handed>[]>;
    ofPerson: ((personId: string) => string) | null;
  }
> = {
  // A run's id is its own: the person it acted for is its row's.
  run: { source: runSource, read: runsOfIds, ofPerson: null },
  chat: {
    // The id as noted: its parts are read back when it is handed over.
    source: (id) => ({ producer: "chat", id }),
    read: async (env, ids) => await ownTurnsOf(env, ids, chatTurns),
    ofPerson: chatsOf,
  },
  channel: {
    source: (id) => ({ producer: "channel", id }),
    read: async (env, ids) => await ownTurnsOf(env, ids, channelTurns),
    ofPerson: chatsOf,
  },
  // A team claim's id is minted by the onboarding and names nobody. A
  // person's interview is no producer here: core adds it itself
  // (onboarding/brain-bridge.ts), as the hand-over's audit events would tell
  // the company about it.
  claim: { source: claimSource, read: eachAlone(claimOf), ofPerson: null },
  // A drawing's id is minted by the onboarding too, and names nobody.
  drawing: {
    source: drawingSource,
    read: eachAlone(drawingOf),
    ofPerson: null,
  },
  // An opinion's id is minted by the onboarding too, and names nobody.
  opinion: {
    source: opinionSource,
    read: eachAlone(opinionOf),
    ofPerson: null,
  },
  // The kickoff's id is minted by the onboarding, one a kickoff, and names
  // nobody.
  kickoff: {
    source: kickoffSource,
    read: eachAlone(kickoffOf),
    ofPerson: null,
  },
  // The company's teams: one source, named by the store, naming nobody.
  roster: { source: rosterSource, read: eachAlone(rosterOf), ofPerson: null },
};

/** Whether `kind` is a producer's: a source of any other has nothing to hand over. */
const isProducer = (kind: string): kind is HandOverProducer =>
  Object.hasOwn(producers, kind);

/** The target an audit event names a source by: as its producer's events do. */
const targetOf = (
  source: SourceRef & { producer: HandOverProducer }
): AuditEntry["target"] => ({
  type: handOverProducers[source.producer].target,
  id: source.id,
});

/** The audit action each way a hand-over ends is recorded by. */
const outcomeActions = {
  added: "brain.source.handed_over",
  refused: "brain.source.handover_refused",
  skipped: "brain.source.handover_skipped",
} as const satisfies Record<HandOverOutcome["kind"], string>;

/** The audit entry of `outcome` for `source`: ids, a version or a reason. */
const outcomeEntry = (
  source: SourceRef & { producer: HandOverProducer },
  outcome: HandOverOutcome
): AuditEntry => ({
  actor: { type: "system" },
  action: outcomeActions[outcome.kind],
  target: targetOf(source),
  detail:
    outcome.kind === "added"
      ? { producer: source.producer, version: outcome.version }
      : { producer: source.producer, reason: outcome.reason },
});

/**
 * The ending statements of `taken`, as `outcome`, as an attempt writes
 * them; for a run added, also that its person holds a run source of its
 * workflow in use (brain/run-sources.ts), while it is still open.
 */
const ending = (
  db: DrizzleD1Database,
  taken: TakenHandOver & { producer: HandOverProducer },
  outcome: HandOverOutcome
) =>
  [
    outboxedWhere(
      db,
      outcomeEntry({ producer: taken.producer, id: taken.sourceId }, outcome),
      stillOpen(taken)
    ),
    ...(taken.producer === "run" && outcome.kind === "added"
      ? [runSourceInUse(db, taken.sourceId, stillOpen(taken))]
      : []),
    endedHandOver(db, taken),
  ] as const;

/** The audit entry of a hand-over's start, for `source`: its id alone. */
const startedEntry = (
  source: SourceRef & { producer: HandOverProducer }
): AuditEntry => ({
  actor: { type: "system" },
  action: "brain.source.handover_started",
  target: targetOf(source),
  detail: { producer: source.producer },
});

/**
 * Core's producers, as the Brain's hand-overs reach them, a page at a
 * time: each page reads the noted hand-overs it may end, in one
 * statement, then its sources from core's records now, each producer's
 * together, and records, in core's outbox, the starts of those whose texts
 * leave core, in one batch before any does, and their outcomes, in one
 * batch, each only while its noted hand-over is still open as the page
 * read it (brain/handover-notes.ts). The clock gives them to the Brain's tick
 * (brain/work.ts `workBrain`).
 */
export const producersOf = (env: Env): Producers => ({
  attempt: async (sources) => {
    const known = sources.map(({ producer, id }) =>
      isProducer(producer) ? { producer, id } : undefined
    );
    // Before the sources: a noting made after this read stays open, and
    // its own item reads the source again.
    const notings = await openNotings(
      env,
      known.flatMap((each) =>
        each === undefined
          ? []
          : [{ producer: each.producer, sourceId: each.id }]
      )
    );
    // None noted one of no producer's (the relay drops what no producer
    // registers): gone.
    const handed: PromiseSettledResult<Handed>[] = sources.map(() =>
      read({ kind: "gone", skipped: "deleted" })
    );
    const places = new Map<HandOverProducer, number[]>();
    for (const [at, each] of known.entries()) {
      if (each !== undefined) {
        places.set(each.producer, [...(places.get(each.producer) ?? []), at]);
      }
    }
    await Promise.all(
      [...places].map(async ([producer, at]) => {
        let answers: PromiseSettledResult<Handed>[];
        try {
          answers = await producers[producer].read(
            env,
            at.map((place) => sources[place]?.id ?? "")
          );
        } catch (error) {
          answers = at.map(() => failedRead(error));
        }
        for (const [index, place] of at.entries()) {
          handed[place] =
            answers[index] ?? failedRead(new Error("The source was not read"));
        }
      })
    );
    /** The noted hand-over the source at `at` may end, if one is open. */
    const takenAt = (
      at: number
    ): (TakenHandOver & { producer: HandOverProducer }) | undefined => {
      const each = known[at];
      const noting =
        each === undefined
          ? undefined
          : notings.get(each.producer)?.get(each.id);
      return each === undefined || noting === undefined
        ? undefined
        : { producer: each.producer, sourceId: each.id, noting };
    };
    const db = drizzle(env.DB);
    return {
      handed,
      started: async (at) => {
        const taken = at.map((place) => takenAt(place));
        const [first, ...rest] = taken.flatMap((each) =>
          each === undefined
            ? []
            : [
                outboxedWhere(
                  db,
                  startedEntry({ producer: each.producer, id: each.sourceId }),
                  stillOpen(each)
                ),
              ]
        );
        const stored =
          first === undefined
            ? []
            : await auditedBatch(env, db, [first, ...rest]);
        let next = 0;
        return taken.map((each) => {
          if (each === undefined) {
            return false;
          }
          const changes = stored[next]?.meta.changes ?? 0;
          next += 1;
          return changes > 0;
        });
      },
      ended: async (ends) => {
        const open = ends.flatMap(({ at, outcome }) => {
          const taken = takenAt(at);
          return taken === undefined ? [] : [{ taken, outcome }];
        });
        const [first, ...rest] = open.flatMap(({ taken, outcome }) =>
          ending(db, taken, outcome)
        );
        if (first !== undefined) {
          await auditedBatch(env, db, [first, ...rest]);
        }
        // A run that landed in its person's own store may be one more of
        // a streak that proposes a skill to them (skills/proposals.ts).
        const runs = open.flatMap(({ taken, outcome }) =>
          taken.producer === "run" && outcome.kind === "added"
            ? [taken.sourceId]
            : []
        );
        if (runs.length > 0) {
          await proposeAfterRuns(env, runs);
        }
      },
    };
  },
});

/**
 * Ends every hand-over still open whose source's id names `personId`
 * (each producer's `ofPerson`: their chats' turns) as refused `erased`,
 * each with its one outcome and only while it is still open as read here,
 * by the pair of statements an attempt ends with (`ending`): for their
 * erasure (organization/erasure/person-erasure.ts), once the Brain erased what
 * was theirs, so no noting keeps their id after it, also one whose item the
 * queue parked for good. All in one batch, which D1 counts as one query, and
 * one drain after. Such an item, if it runs later, finds nothing open and
 * closes its key. A noting made after this read is ended by its own attempt, as
 * `erased`. Safe to repeat: one already ended is ended no more.
 */
export const endHandOversOf = async (
  env: Env,
  personId: string
): Promise<void> => {
  const db = drizzle(env.DB);
  const open: (TakenHandOver & { producer: HandOverProducer })[] = [];
  for (const producer of Object.keys(producers).filter(isProducer)) {
    const { ofPerson } = producers[producer];
    if (ofPerson === null) {
      continue;
    }
    const start = ofPerson(personId);
    // oxlint-disable-next-line no-await-in-loop -- one producer at a time
    const rows = await db
      .select({
        sourceId: brainHandOvers.sourceId,
        noting: brainHandOvers.noting,
      })
      .from(brainHandOvers)
      .where(
        and(
          eq(brainHandOvers.producer, producer),
          sql`substr(${brainHandOvers.sourceId}, 1, ${start.length}) = ${start}`
        )
      );
    open.push(...rows.map((row) => ({ ...row, producer })));
  }
  const [first, ...rest] = open.flatMap((taken) =>
    ending(db, taken, { kind: "refused", reason: "erased" })
  );
  if (first !== undefined) {
    await auditedBatch(env, db, [first, ...rest]);
  }
};

/** Intents one relay reads at a time, oldest first. */
const relayPage = 100;

/** Pages one relay takes before it leaves the rest for the next tick. */
const relayPagesMax = 10;

/**
 * Puts what core noted to hand over (brain/handover-notes.ts) on the Brain's
 * work queue (brain/handovers.ts `queueHandOvers`), the oldest first, then
 * marks what it put on as relayed, each only as noted when taken: one
 * noted anew meanwhile stays, for the next relay. A page that fails stays
 * noted, for the next. A row whose producer core doesn't know (none
 * registers it any more), or whose id the Brain can't key, never will be
 * handed over: removed unrelayed and counted in the log, so it holds up
 * nothing. Only keys go: what is added is what its producer answers when
 * the item runs. The clock runs it.
 */
export const relayHandOvers = async (env: Env): Promise<void> => {
  for (let page = 0; page < relayPagesMax; page += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one page after the other, oldest first
    const taken = await pendingHandOvers(env, relayPage);
    if (taken.length === 0) {
      return;
    }
    const known = taken.flatMap((each) =>
      isProducer(each.producer)
        ? [
            {
              taken: each,
              source: producers[each.producer].source(each.sourceId),
            },
          ]
        : []
    );
    if (known.length < taken.length) {
      log.warn("brain.hand_over.unknown_producer", {
        count: taken.length - known.length,
      });
    }
    // oxlint-disable-next-line no-await-in-loop -- one page after the other
    const leftOut = await queueHandOvers(
      env,
      known.map(({ source }) => source)
    );
    const unkeyable = new Set(leftOut);
    const relayed = known.flatMap(({ taken: each, source }) =>
      unkeyable.has(source) ? [] : [each]
    );
    // oxlint-disable-next-line no-await-in-loop -- one page after the other
    await settleRelay(
      env,
      relayed,
      taken.filter((each) => !relayed.includes(each))
    );
    if (taken.length < relayPage) {
      return;
    }
  }
};
