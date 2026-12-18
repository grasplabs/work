import type { Dated, Source, Team } from "@grasp-os/shared/brain";
import { sha256Hex } from "@grasp-os/shared/encoding";

import type { HeldRecords } from "./brain-records.ts";
import { mondayOf } from "./onboarding/rules.ts";

// The conversations an admin added to the brain as records (an interview
// or a chat, `brain.addRecords`), as a member reads them: pooled, as the
// onboarding pools each team's interviews into one source
// (brain-rpc.ts `teamInterviews`). An admin reads each one as added.
//
// Threat model, for a member, and how each is closed:
//
// - Counting who talked in a team, about a tool or a piece of work: each
//   conversation is a source of its own, so a note's timeline (one event
//   per source), the Sources page and its counts would say how many
//   people talked. Members read one source per pool instead: the same
//   kind, interviewee (a team's stakeholder, any other employee, or
//   neither), onboarding step and teams, so a pool says whether its teams
//   were heard that way, never by how many.
// - A conversation's own id, title, day, who or how ("7 people", "Live,
//   45 minutes") pointing at one person: a pool has an id of its own (a
//   hash of what it pools by, never a conversation's id), a title and a
//   day (the Monday of its first conversation's week), and no who or how.
// - A conversation nothing published names (no statement, tool, gap,
//   drawing, goal wording or team) showing anyway: as a pool of its own,
//   or by moving a pool's week, or as a removed one when it is taken out.
//   A pool is made of, and dated by, only the conversations what the
//   member reads names (`namedSources`, the set the Sources page lists
//   the onboarding's sources by), so one said in private changes nothing.
// - What still names a conversation (a statement, a tool, a gap, a
//   drawing, a goal's wording, a team) counting them by distinct ids:
//   each names its pool instead, so every link leads to a source the
//   member reads.
// - A team's stakeholder kept from a conversation: its role and day point
//   at the one person interviewed, whatever its team's size. A member
//   reads no stakeholder an added conversation gave, nor any named before
//   one did (in date order, the newest counting), which would read as who
//   is interviewed now; those named after it stay.
// - A value a conversation gave saying the day it came in: a team's
//   count or a goal's wording beside its pool would say which one of the
//   pool's days. A member reads it dated by its own week's Monday, and
//   the values of its history that came before it that week too, so the
//   newest still counts (`weekDated`); the rest keep their days. A
//   drawing names no added conversation: only the onboarding draws,
//   citing its own team's interviews.
// - A removed conversation counted by its tombstone: every removed one of
//   a kind is one tombstone, dated, and said removed, by the Monday of the
//   week of the first, so not by the day either was.
// - Who spoke for which team: a conversation's first team is the team it
//   was with (the web's handovers and a chat's thinking read it so), so a
//   pool keeps it first, the rest sorted and each once. Two conversations
//   that spoke from different sides stay two pools. One whose speaker's
//   team is gone (`speakerTeamMissing`, a replaced kickoff's) speaks for
//   the rest, none of them its speaker's: it pools apart, saying so, and
//   is counted so, so no team takes its speaker's place.
//
// What members may still count are the records themselves (statements,
// tools, teams' sizes) and the company-wide weeks of interviews, five or
// more a week (`interviewWeeks`). How sure Grasp is of a piece of work
// and whether a role may be named rest on the conversations as added
// (`brain.work`, brain-work.ts), which reads them `countedConversations`:
// each by its own id, so five tellers are five, and dated by its own
// week's Monday, so a sentence says the ISO week it came in
// (work-knowledge.ts), never a day.

/** Whether `source` is a conversation: what one or a few people said. */
const isConversation = ({ kind }: Source): boolean =>
  kind === "interview" || kind === "chat";

/** The sources `team` names: where it was found, and each of its values. */
export const teamSources = ({
  sourceId,
  counts,
  stakeholders,
}: Team): string[] => [
  sourceId,
  ...counts.map((count) => count.sourceId),
  ...stakeholders.map((stakeholder) => stakeholder.sourceId),
];

/**
 * Every source `records` and `teams` name: what a member is shown a
 * source for. Sources are listed by it, never for being held.
 */
export const namedSources = (
  records: Pick<
    HeldRecords,
    "tools" | "statements" | "gaps" | "workflows" | "goals"
  >,
  teams: readonly Team[]
): Set<string> =>
  new Set([
    ...[...records.tools, ...records.statements, ...records.gaps].map(
      ({ sourceId }) => sourceId
    ),
    ...records.workflows.flatMap(({ drawings }) =>
      (drawings ?? []).map(({ sourceId }) => sourceId)
    ),
    ...records.goals.flatMap(({ versions }) =>
      versions.map(({ sourceId }) => sourceId)
    ),
    ...teams.flatMap(teamSources),
  ]);

/**
 * `source`'s teams, once each: the team it was with first, the rest
 * sorted, so the same teams told from the same side are one pool. Where
 * its speaker's team is gone (`speakerTeamMissing`), all sorted: none is
 * the side it was told from.
 */
const teamsOf = ({ teamIds = [], speakerTeamMissing }: Source): string[] => {
  if (speakerTeamMissing === true) {
    return [...new Set(teamIds)].toSorted();
  }
  const [speaker, ...rest] = teamIds;
  return speaker === undefined
    ? []
    : [
        speaker,
        ...[...new Set(rest)].filter((id) => id !== speaker).toSorted(),
      ];
};

/**
 * The id of the pool `source` reads as: what it pools by, hashed, so it
 * stays short however many teams. A record's id has no `.`
 * (`brainRecordIdSchema`), so it is never one of theirs.
 */
const poolIdOf = async (source: Source): Promise<string> => {
  if (source.removedAt !== undefined) {
    return `src.conversations-removed.${source.kind}`;
  }
  const hash = await sha256Hex(
    JSON.stringify([
      source.kind,
      source.interviewee ?? null,
      source.step ?? null,
      teamsOf(source),
      source.speakerTeamMissing === true,
    ])
  );
  return `src.conversations.${hash.slice(0, 32)}`;
};

/** What a pool holds, in a few words. */
const poolHolds = ({ kind, interviewee }: Source): string => {
  if (kind === "chat") {
    return "Chats";
  }
  return interviewee === "stakeholder"
    ? "Stakeholder interviews"
    : "Interviews";
};

/** What a pool is called: what it holds, and the teams it speaks for. */
const poolTitle = (source: Source, teams: readonly Team[]): string => {
  const what = poolHolds(source);
  const names = teamsOf(source).flatMap(
    (id) => teams.find((team) => team.id === id)?.name ?? []
  );
  return names.length === 0 ? what : `${what} with ${names.join(", ")}`;
};

/** The pool `source` starts, dated by `source` alone. */
const poolOf = (id: string, source: Source, teams: readonly Team[]): Source =>
  source.removedAt === undefined
    ? {
        id,
        kind: source.kind,
        title: poolTitle(source, teams),
        date: source.date,
        ...(source.step === undefined ? {} : { step: source.step }),
        ...(source.interviewee === undefined
          ? {}
          : { interviewee: source.interviewee }),
        teamIds: teamsOf(source),
        ...(source.speakerTeamMissing === true
          ? { speakerTeamMissing: true as const }
          : {}),
      }
    : {
        id,
        kind: source.kind,
        title: "",
        date: source.date,
        removedAt: source.removedAt,
      };

/** The earlier of two ISO days. */
const earlier = (a: string, b: string): string => (a <= b ? a : b);

/** `pool` with `source` in it too: dated by the first of both. */
const joined = (pool: Source, source: Source): Source => ({
  ...pool,
  date: earlier(pool.date, source.date),
  ...(pool.removedAt === undefined || source.removedAt === undefined
    ? {}
    : { removedAt: earlier(pool.removedAt, source.removedAt) }),
});

/** What both readings of the conversations share. */
interface Pooled {
  /** `records` with no stakeholder an added conversation gave, or one before it. */
  records: HeldRecords;
  /** `teams` so too. */
  teams: Team[];
  /** Each named conversation's pool, by the conversation's id, dated by its week. */
  pools: Map<string, Source>;
  /** The added conversations, named or not. */
  conversations: Set<string>;
}

/** The pools of the conversations in `records`; none when it holds none. */
const poolsOf = async (
  records: HeldRecords,
  teams: Team[]
): Promise<Pooled | undefined> => {
  const conversations = new Set(
    records.sources.filter(isConversation).map(({ id }) => id)
  );
  if (conversations.size === 0) {
    return undefined;
  }
  // Only those named after the last one a conversation gave: an older
  // one would read as who is interviewed now.
  const unheld = (team: Team): Team => ({
    ...team,
    stakeholders: team.stakeholders.slice(
      team.stakeholders.findLastIndex(({ sourceId }) =>
        conversations.has(sourceId)
      ) + 1
    ),
  });
  const read = {
    records: { ...records, teams: records.teams.map(unheld) },
    teams: teams.map(unheld),
  };
  const named = namedSources(read.records, read.teams);
  const members = records.sources.filter(
    (source) => conversations.has(source.id) && named.has(source.id)
  );
  const ids = await Promise.all(members.map(poolIdOf));
  const byId = new Map<string, Source>();
  for (const [index, source] of members.entries()) {
    const id = ids[index] ?? "";
    const held = byId.get(id);
    byId.set(
      id,
      held === undefined ? poolOf(id, source, teams) : joined(held, source)
    );
  }
  const pools = new Map(
    members.flatMap((source, index) => {
      const pool = byId.get(ids[index] ?? "");
      return pool === undefined
        ? []
        : [
            [
              source.id,
              {
                ...pool,
                date: mondayOf(pool.date),
                ...(pool.removedAt === undefined
                  ? {}
                  : { removedAt: mondayOf(pool.removedAt) }),
              },
            ] as const,
          ];
    })
  );
  return { ...read, pools, conversations };
};

/**
 * `history` as a member reads it where a conversation gave a value, in
 * the order it came in (a goal's first wording stays first): each value
 * a conversation gave dated by its week's Monday, so none says its day,
 * and so too every value of that week that sorts before the last of
 * them by date (on its day, those before it in the history), so the
 * newest still counts. A value after it that week, or in another week,
 * keeps its day: a list made after an interview still reads as made on
 * its own day. One made before an interview that same week reads as of
 * Monday, before it: no later day is the interview's to give. A history
 * no conversation is in stays as it is.
 *
 * Values dated onto one Monday share a day, so a reader sorting by date,
 * stably, as the web's history.ts and `speakerOf` do, orders them by
 * where they stand in the history. They take the places they held in it,
 * in the order their own days gave them (on a day, as they stood), so
 * that reader reads the same order and the same newest as an admin: a
 * history out of date order (a goal's later wording for a day before it
 * was set, a count added after a newer one) never turns its older value
 * newest. Every other value keeps its place.
 */
const weekDated = <T extends Dated>(
  history: T[],
  conversations: ReadonlySet<string>
): T[] => {
  /** The last value a conversation gave in each week, by date. */
  const lastTold = new Map<string, { date: string; index: number }>();
  for (const [index, { sourceId, date }] of history.entries()) {
    const week = mondayOf(date);
    const last = lastTold.get(week);
    if (
      conversations.has(sourceId) &&
      (last === undefined || last.date <= date)
    ) {
      lastTold.set(week, { date, index });
    }
  }
  if (lastTold.size === 0) {
    return history;
  }
  /** Where each value dated onto a Monday stands, by that Monday. */
  const onMonday = new Map<string, number[]>();
  for (const [index, { date }] of history.entries()) {
    const week = mondayOf(date);
    const last = lastTold.get(week);
    if (
      last !== undefined &&
      (date < last.date || (date === last.date && index <= last.index))
    ) {
      onMonday.set(week, [...(onMonday.get(week) ?? []), index]);
    }
  }
  const dated = [...history];
  for (const [week, places] of onMonday) {
    // A stable sort: of one day, as they stood.
    const byDay = places.toSorted((a, b) =>
      (history[a]?.date ?? "").localeCompare(history[b]?.date ?? "")
    );
    for (const [at, place] of places.entries()) {
      const value = history[byDay[at] ?? place];
      if (value !== undefined) {
        dated[place] = { ...value, date: week };
      }
    }
  }
  return dated;
};

/**
 * `records` and `teams` as a member reads them: each named conversation
 * in its pool, everything that names one naming its pool, and those
 * nothing names left out.
 */
export const pooledConversations = async (
  records: HeldRecords,
  teams: Team[]
): Promise<{ records: HeldRecords; teams: Team[] }> => {
  const pooled = await poolsOf(records, teams);
  if (pooled === undefined) {
    return { records, teams };
  }
  const { pools, conversations } = pooled;
  const to = (id: string): string => pools.get(id)?.id ?? id;
  /** `history` naming pools, dated by week where a conversation is in it. */
  const pooledHistory = <T extends Dated>(history: T[]): T[] =>
    weekDated(history, conversations).map((value) => ({
      ...value,
      sourceId: to(value.sourceId),
    }));
  const listed = new Set<string>();
  const sources = pooled.records.sources.flatMap((source) => {
    if (!conversations.has(source.id)) {
      return [source];
    }
    const pool = pools.get(source.id);
    if (pool === undefined || listed.has(pool.id)) {
      return [];
    }
    listed.add(pool.id);
    return [pool];
  });
  const teamOf = (team: Team): Team => ({
    ...team,
    sourceId: to(team.sourceId),
    counts: pooledHistory(team.counts),
  });
  return {
    records: {
      ...pooled.records,
      sources,
      tools: records.tools.map((tool) => ({
        ...tool,
        sourceId: to(tool.sourceId),
      })),
      statements: records.statements.map((statement) => ({
        ...statement,
        sourceId: to(statement.sourceId),
      })),
      teams: pooled.records.teams.map(teamOf),
      gaps: records.gaps.map((gap) => ({ ...gap, sourceId: to(gap.sourceId) })),
      workflows: records.workflows.map((workflow) =>
        workflow.drawings === undefined
          ? workflow
          : {
              ...workflow,
              drawings: pooledHistory(workflow.drawings),
            }
      ),
      goals: records.goals.map((goal) => ({
        ...goal,
        versions: pooledHistory(goal.versions),
      })),
    },
    teams: pooled.teams.map(teamOf),
  };
};

/**
 * `records` and `teams` as how sure Grasp is of a piece of work reads
 * them for a member (`brain.work`): each named conversation by its own
 * id, so five who told it count as five, with who gave it, so a role is
 * named on its team's floor (brain-rpc.ts `witnessed`), and dated by its
 * own week's Monday, so a sentence gives the ISO week it came in
 * (work-knowledge.ts) and no day; otherwise as its pool. Never served as
 * it is: only what brain-work.ts says of it.
 */
export const countedConversations = async (
  records: HeldRecords,
  teams: Team[]
): Promise<{ records: HeldRecords; teams: Team[] }> => {
  const pooled = await poolsOf(records, teams);
  if (pooled === undefined) {
    return { records, teams };
  }
  const { pools, conversations } = pooled;
  return {
    records: {
      ...pooled.records,
      sources: pooled.records.sources.flatMap((source) => {
        if (!conversations.has(source.id)) {
          return [source];
        }
        const pool = pools.get(source.id);
        return pool === undefined
          ? []
          : [
              {
                ...pool,
                id: source.id,
                date: mondayOf(source.date),
                ...(source.who === undefined ? {} : { who: source.who }),
              },
            ];
      }),
    },
    teams: pooled.teams,
  };
};
