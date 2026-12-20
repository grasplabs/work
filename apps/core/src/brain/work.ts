import { storeBytesMax, storeKindOf } from "@grasp-os/brain/contract";
import type {
  AskModel,
  Embedders,
  SourceId,
  WorkOverview,
} from "@grasp-os/brain/contract";
import { actorOf } from "@grasp-os/shared/audit";
import { brainErrors, speakerOf } from "@grasp-os/shared/brain";
import type {
  Source,
  Statement,
  StatementKind,
  Team,
  Workspace,
} from "@grasp-os/shared/brain";
import { storeNearLimit } from "@grasp-os/shared/brain-report";
import { log } from "@grasp-os/shared/log";
import { minTeamShown } from "@grasp-os/shared/onboarding";
import { isAdmin, roleErrors } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import {
  freshnessOf,
  isoWeekOf,
  weekOfDay,
} from "@grasp-os/shared/work-knowledge";
import type {
  KnownAbout,
  KnownSentence,
  RestsOn,
  WorkKnowledge,
} from "@grasp-os/shared/work-knowledge";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import { auditedBatch, outboxed } from "../audit-outbox.ts";
import { onboardingStore } from "../onboarding/store-stub.ts";
import { handOversOf } from "./handovers.ts";
import type { Producers } from "./handovers.ts";
import { askModel, contextTokensOf, embeddersOf } from "./model.ts";
import { sourceKeyOf, sourceRefSchema } from "./source-keys.ts";
import type { SourceRef } from "./source-keys.ts";
import { brain, forgetOwnStoreHealth, keepOwnStoreHealth } from "./stores.ts";
import type { OwnStoreHealth } from "./stores.ts";
import { checked } from "./validation.ts";

/**
 * One tick of the Brain's background work at `at`, the time core's clock
 * runs it: the store sweeps what adds that never finished left, repacks a
 * few blocks of vector codes, keeps its vectors to core's embedding model,
 * then runs what is due in its queue, its model calls through core's
 * gateway, its passages through core's bulk embedders and its hand-overs
 * through `producers`: core's (brain/source-producers.ts `producersOf`), which the
 * clock gives. Required, so no tick of the shared store forgets them; a
 * tick that hands nothing over says so with producers that read nothing.
 * Harmless late or twice.
 */
export const workBrain = async (
  env: Env,
  at: Date,
  producers: Producers
): Promise<void> => {
  await brain(env).work({
    ask: askModel(env),
    at,
    embedders: await embeddersOf(env),
    handOvers: handOversOf(env, producers),
    contextTokens: await contextTokensOf(env),
  });
};

/**
 * What a person's own store tells core of itself as its tick ends
 * (brain/stores.ts): numbers and flags, from its overview, field by
 * field. Nothing that names anything: no item's kind, key, error or
 * words, and no size, only whether it is near its limit.
 */
const healthOf = (overview: WorkOverview, at: Date): OwnStoreHealth => {
  let waiting = 0;
  let oldest: number | null = null;
  for (const { count, oldestAddedAt } of overview.waiting) {
    waiting += count;
    const added = oldestAddedAt.getTime();
    oldest = oldest === null ? added : Math.min(oldest, added);
  }
  return {
    reportedAt: at,
    waiting,
    oldestWaitingAt: oldest === null ? null : new Date(oldest),
    parked: overview.parkedCount,
    failing:
      overview.paused !== null ||
      overview.ledgerReplay !== "through" ||
      Object.values(overview.stepsFailed).some((failure) => failure !== null),
    notRebuilt:
      overview.embedding.model !== null && !overview.embedding.rebuilt,
    nearLimit: storeNearLimit({
      bytes: overview.storeBytes,
      limitBytes: storeBytesMax,
    }),
  };
};

/**
 * What the store named `name` works with on its own alarm (core's
 * BrainStore, brain/store.ts), when it is a person's own: core's model
 * gateway and embedders, as the clock gives the shared store's tick
 * (`workBrain`), and its health row kept for staff's totals. No
 * hand-overs: a person's own store never queues one. Only the store
 * itself asks, inside its own object, by its own name: so it works for
 * no one but its person, and its row is its own.
 */
export const alarmHostOf = async (
  env: Env,
  name: string | undefined,
  proposalRuns: (person: string, subject: string) => Promise<SourceRef[]>
): Promise<{
  ask: AskModel;
  embedders: Embedders;
  contextTokens: number | null;
  proposalSources: (subject: string) => Promise<SourceId[]>;
  report: (overview: WorkOverview) => Promise<void>;
}> => {
  const kind = storeKindOf(name);
  if (kind.kind !== "person") {
    throw new Error("Only a person's own store works on its own alarm");
  }
  return {
    ask: askModel(env),
    // Which runs a skill's draft is drawn from, as core picks them for its
    // person as it runs (skill-proposals.ts): the queue names none.
    proposalSources: async (subject) => {
      const runs = await proposalRuns(kind.person, subject);
      return runs.map((source) =>
        sourceKeyOf(checked(sourceRefSchema, source))
      );
    },
    embedders: await embeddersOf(env),
    // What extraction cuts the person's own sources to, as the shared
    // store's tick does (`workBrain`).
    contextTokens: await contextTokensOf(env),
    report: async (overview) => {
      const at = new Date();
      try {
        // A store that holds nothing any more (erasures took it all) has
        // no row: staff's count is of stores that hold anything. One
        // whose ledger isn't read through shows nothing of what it holds,
        // so it keeps its row, as failing.
        await (overview.ledgerReplay === "through" && !overview.holding
          ? forgetOwnStoreHealth(env, kind.person, at)
          : keepOwnStoreHealth(env, kind.person, healthOf(overview, at)));
      } catch {
        // Stale until the next tick: logged by a fixed name alone.
        log.warn("brain.own_store_health_unkept", {});
      }
    },
  };
};

// What Grasp knows about a piece of work, for its Knowledge tab
// (GRA-1253): the brain's own sentences about it, each with what it rests
// on and its ISO week, how sure Grasp is, and asking to hear more people
// about it in Stephen's next interviews. Threat model in
// packages/shared/src/work-knowledge.ts, each held by
// apps/core/test/work-knowledge.test.ts. A piece of work is the brain's
// workflow, as the onboarding drew it, or a candidate the brain was given.
// Everything is read from the brain as `brain.read` gives it to the same
// person, but for the conversations an admin added, which a member's read
// here counts each by its own id, dated by its own week's Monday
// (brain/conversations.ts `countedConversations`): five tellers stay five,
// and a sentence says the ISO week it came in, never a day. Whether what it
// rests on is old comes from the weeks of the same evidence, at the time of
// the read, and never writes: reading it again leaves it as old as it was.

/** The part of the story each of a drawing's one-line answers tells. */
const answerAbout = {
  decides: "rule",
  ask: "rule",
  next: "handover",
  right: "goal",
  ai: "wish",
  own: "tool",
} as const satisfies Record<string, KnownAbout>;

/** What a source says a sentence rests on. */
const restsOnOf = (source: Source | undefined): RestsOn => {
  if (source === undefined) {
    return "said";
  }
  if (source.kind === "interview" || source.kind === "chat") {
    return "said";
  }
  if (source.kind === "runLog") {
    return "done";
  }
  return source.connection === "pulse" || source.connection === "signIn"
    ? "seen"
    : "written";
};

/**
 * Who said a sentence, as the company may read it: their team, and their
 * role in it where five or more of the team hold it (`speakerOf`);
 * nothing until the work is heard, or where no team is known.
 */
const byOf = (
  heard: boolean,
  team: Team | undefined,
  role: string | null = null
): KnownSentence["by"] =>
  heard && team !== undefined ? { team: team.name, role } : null;

/**
 * The sentences of a statement the brain holds about the work, said by
 * whoever gave its source, in the source's own team: never the first team
 * the statement names, which may be another team they spoke about.
 */
const statementSentence = (
  ws: Workspace,
  statement: Statement,
  heard: boolean
): KnownSentence => {
  const source = ws.sources.find(({ id }) => id === statement.sourceId);
  const speaker = speakerOf(ws.teams, source);
  const kind: StatementKind = statement.kind;
  return {
    id: statement.id,
    about: kind,
    text: statement.text,
    restsOn: restsOnOf(source),
    week: isoWeekOf(source?.date ?? ""),
    by: byOf(heard, speaker?.team, speaker?.role),
  };
};

type Drawing = NonNullable<Workspace["workflows"][number]["drawings"]>[number];

/** The sentences of a drawing: how the work goes today, and its one-line answers. */
const drawingSentences = (
  drawing: Drawing,
  team: Team | undefined,
  heard: boolean
): KnownSentence[] => {
  // The week of what it rests on (`heard`), never when it was drawn: drawn
  // again from the same interviews, it says no newer week than it rests
  // on. Only a drawing whose evidence's week isn't known says its own.
  const week = drawing.heard ?? isoWeekOf(drawing.date);
  const by = byOf(heard, team);
  const sentence = (
    id: string,
    about: KnownAbout,
    text: string,
    restsOn: RestsOn = "said"
  ): KnownSentence[] =>
    text.trim() === "" ? [] : [{ id, about, text, restsOn, week, by }];
  return [
    ...sentence(`${drawing.id}:starts`, "today", drawing.starts),
    ...drawing.steps.flatMap((step, index) =>
      sentence(
        `${drawing.id}:step:${index}`,
        "today",
        step.text,
        step.documented ? "written" : "said"
      )
    ),
    ...drawing.waits.flatMap((wait, index) =>
      sentence(`${drawing.id}:wait:${index}`, "timeSink", wait)
    ),
    ...(
      [
        ["decides", answerAbout.decides, drawing.decides],
        ["ask", answerAbout.ask, drawing.ask],
        ["next", answerAbout.next, drawing.next],
        ["right", answerAbout.right, drawing.right],
        ["ai", answerAbout.ai, drawing.ai],
        ["own", answerAbout.own, drawing.own],
      ] as const
    ).flatMap(([field, about, text]) =>
      sentence(`${drawing.id}:${field}`, about, text)
    ),
  ];
};

/**
 * What `ws`, the brain as one person reads it, knows about the piece of
 * work `id` at `now` (ms); undefined when it knows of no such piece of
 * work.
 */
export const knowledgeOf = (
  ws: Workspace,
  id: string,
  {
    canAskMore,
    moreAsked,
    now,
  }: { canAskMore: boolean; moreAsked: boolean; now: number }
): WorkKnowledge | undefined => {
  const workflow = ws.workflows.find((each) => each.id === id);
  const candidate = ws.candidates.find((each) => each.id === id);
  if (workflow === undefined && candidate === undefined) {
    return undefined;
  }
  const drawing = workflow?.drawings?.at(-1);
  const team = ws.teams.find(({ id: teamId }) => teamId === workflow?.teamId);
  const statements = ws.statements.filter(
    (statement) => statement.candidateId === id
  );
  // Heard: a drawing of it stands (one shows from the first person who
  // told it, GRA-1987, and only while it stands), or five or more
  // conversations said what the brain holds of it.
  const conversations = new Set(
    statements
      .filter(
        ({ sourceId }) =>
          restsOnOf(
            ws.sources.find(({ id: source }) => source === sourceId)
          ) === "said"
      )
      .map(({ sourceId }) => sourceId)
  );
  // Who said a statement of another source is named only on that source's
  // own floor, five or more conversations, never because a drawing of the
  // work stands: one person who shared how their team works never makes
  // the team and a role show beside a statement they didn't choose to
  // share. A drawing names its team alone, as the team's (GRA-1987).
  const statementsHeard = conversations.size >= minTeamShown;
  const heard = drawing !== undefined || statementsHeard;
  // Old when the newest week of what the reader is shown ended more than
  // 180 days ago: the week its drawing rests on (`heard`), never when it
  // was drawn, and each statement's source's, as this reader may see it,
  // so a source hidden from them never decides it.
  const freshness = freshnessOf(
    [
      drawing?.heard,
      ...statements.map(({ sourceId }) =>
        weekOfDay(
          ws.sources.find(({ id: source }) => source === sourceId)?.date
        )
      ),
    ],
    now
  );
  // More of its team may still be heard about a drawn piece of work: it
  // shows from the first who told it (GRA-1987), and asking only puts it
  // first for the team's next newcomers, old or not. Any other, until it
  // is heard.
  const askable = drawing !== undefined || !heard;
  return {
    id,
    name: workflow?.name ?? candidate?.name ?? id,
    sentences: [
      ...(drawing === undefined ? [] : drawingSentences(drawing, team, true)),
      ...statements.map((statement) =>
        statementSentence(ws, statement, statementsHeard)
      ),
    ],
    confidence: heard ? "heard" : "waiting",
    freshness,
    canAskMore: canAskMore && askable,
    moreAsked: moreAsked && askable,
  };
};

/** The piece of work's ID, as a call names it. */
const workIdSchema = z.string().min(1).max(200);

/**
 * What Grasp knows about piece of work `id`, for `person` (`brain.work`),
 * from the brain as `read` gives it to them (`brain.read`'s own read).
 */
export const workKnowledge = async (
  env: Env,
  person: Identity,
  id: unknown,
  read: () => Promise<Workspace>
): Promise<WorkKnowledge> => {
  const work = brainErrors.parse("brain.invalid", workIdSchema, id);
  const [ws, voices] = await Promise.all([
    read(),
    onboardingStore(env).moreVoices(),
  ]);
  // Only a piece of work the onboarding holds can be put before its
  // team's next newcomers: one it doesn't is never offered.
  const known = knowledgeOf(ws, work, {
    canAskMore: isAdmin(person.role) && voices.held.includes(work),
    moreAsked: voices.asked.includes(work),
    now: Date.now(),
  });
  if (known === undefined) {
    throw brainErrors.create("brain.work_not_found");
  }
  return known;
};

/**
 * Asks to hear more people about piece of work `id` in Stephen's next
 * interviews: for the company's admins, whose the onboarding is. Audited
 * as `brain.work.more_voices_asked`, naming the piece of work alone.
 */
export const askMorePeople = async (
  env: Env,
  person: Identity,
  id: unknown,
  read: () => Promise<Workspace>
): Promise<WorkKnowledge> => {
  if (!isAdmin(person.role)) {
    throw roleErrors.create("role.forbidden");
  }
  const work = brainErrors.parse("brain.invalid", workIdSchema, id);
  // Only a piece of work the brain shows this admin.
  await workKnowledge(env, person, work, read);
  const asked = await onboardingStore(env).askMoreVoices(work);
  if (asked === null) {
    throw brainErrors.create("brain.work_not_found");
  }
  const db = drizzle(env.DB);
  await auditedBatch(env, db, [
    outboxed(db, {
      actor: actorOf(person),
      action: "brain.work.more_voices_asked",
      target: { type: "brain", id: work },
      detail: {},
    }),
  ]);
  return await workKnowledge(env, person, work, read);
};
