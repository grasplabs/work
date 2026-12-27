import { isBoardInterview, speakerTeamIdOf } from "@grasp-os/shared/brain";
import type { Dated, Source, Team } from "@grasp-os/shared/brain";
import { sha256Hex } from "@grasp-os/shared/encoding";

import { mondayOf } from "../onboarding/rules.ts";
import type { HeldRecords } from "./records.ts";

// The conversations an admin added to the brain as records (an interview
// or a chat, `brain.addRecords`), as a member reads them: pooled, as the
// onboarding pools each team's interviews into one source
// (brain/onboarding-facts.ts `teamInterviews`). An admin reads each one as
// added.
//
// Threat model, for a member, and how each is closed:
//
// - Counting who talked in a team, about a tool or a piece of work: each
//   conversation is a source of its own, so a note's timeline (one event
//   per source), the Sources page and its counts would say how many
//   people talked. Members read one source per pool instead: the same
//   kind (an interview or a chat) told from the same side, whatever other
//   teams each names, so a pool says whether its teams were heard that
//   way, never by how many.
// - A pool saying it holds a team's stakeholder, one person a team: who
//   was interviewed and in which step are no part of a pool, its id or
//   title. Every pool of a team's interviews reads as the onboarding's own
//   pool of them (of employees, in step 2), whoever was in it, so none
//   reads a team as interviewed by its stakeholder. The board's
//   interviews (step 1, naming no interviewee, as the kickoff) are no
//   team's people: they pool apart and read as the board's, which is what
//   makes their team interviewed. A chat is never an interview, whatever
//   it names as its interviewee.
// - A conversation's own id, title, day, who or how ("7 people", "Live,
//   45 minutes") pointing at one person: a pool has an id of its own (a
//   hash of what it pools by, never a conversation's id), a title and a
//   day (the Monday of its first conversation's week), and no who or how.
//   What a conversation gave (a statement, a tool, a gap) says the
//   Monday of its own conversation's week (`heardOn`), never a day, so
//   it is dated when it came in, not when its pool began.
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
//   every value of that week ordered by that Monday, in the order their
//   days gave them, so the newest still counts (`weekDated`); every other
//   value keeps its own day. A drawing names no added conversation: only
//   the onboarding draws, citing its own team's interviews.
// - A removed conversation counted by its tombstone: every removed one of
//   a kind is one tombstone, dated, and said removed, by the Monday of the
//   week of the first, so not by the day either was.
// - Who spoke for which team: a conversation's first team is the team it
//   was with (the web's handovers and a chat's thinking read it so), so a
//   pool keeps it first, and every other team any of its conversations
//   names after it, sorted and each once, never one of them first, and
//   its title names that team alone, never one it only names. Two
//   conversations that spoke from different sides stay two pools. One whose speaker's
//   team is gone (`speakerTeamMissing`, a replaced kickoff's) speaks for
//   the rest, none of them its speaker's: it pools apart, saying so, and
//   is counted so, so no team takes its speaker's place. With no team
//   left it speaks for none, like any other, so two such pools never say
//   a team was replaced.
//
// What members may still count are the records themselves (statements,
// tools, teams' sizes) and the company-wide weeks of interviews, five or
// more a week (`interviewWeeks`). How sure Grasp is of a piece of work
// and whether a role may be named rest on the conversations as added
// (`brain.work`, brain/work-rpc.ts), which reads them `countedConversations`:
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
 * Whether `source` speaks for teams none of which is its speaker's
 * (`speakerTeamMissing`, a replaced kickoff's). With no team left, it
 * speaks for none: unknown, like any source with none, so it says
 * nothing of a team that was replaced.
 */
const speakerMissing = ({ teamIds = [], speakerTeamMissing }: Source) =>
  speakerTeamMissing === true && teamIds.length > 0;

/**
 * The teams `sources`, one pool's, speak for, once each: the team they
 * were told from first (`speakerTeamIdOf`), every other team any of them
 * names after it, sorted, so a pool reads the same in whatever order its
 * conversations came. Where their speaker's team is gone, all sorted:
 * none is the side they were told from.
 */
const teamsOf = (sources: readonly [Source, ...Source[]]): string[] => {
  const side = speakerTeamIdOf(sources[0]);
  const rest = [...new Set(sources.flatMap(({ teamIds = [] }) => teamIds))]
    .filter((id) => id !== side)
    .toSorted();
  return side === undefined ? rest : [side, ...rest];
};

/**
 * The id of the pool `source` reads as: what it pools by, hashed. Only
 * its kind (a chat, the board's interview or a team's) and the side it
 * was told from: the team its speaker spoke for, or none, apart where
 * their team is gone (`speakerMissing`). Never who of a team was
 * interviewed (its stakeholder is one person), in which step, or which
 * other teams it names, which would split a team's conversations into
 * pools that count them. A record's id has no `.` (`brainRecordIdSchema`),
 * so it is never one of theirs.
 */
const poolIdOf = async (source: Source): Promise<string> => {
  if (source.removedAt !== undefined) {
    return `src.conversations-removed.${source.kind}`;
  }
  const hash = await sha256Hex(
    JSON.stringify([
      isBoardInterview(source) ? "board" : source.kind,
      speakerTeamIdOf(source) ?? null,
      speakerMissing(source),
    ])
  );
  return `src.conversations.${hash.slice(0, 32)}`;
};

/**
 * What the pool `source` reads in is called: what it holds, and the team
 * its speaker spoke for (`speakerTeamIdOf`), never another it names, which
 * would read as who spoke there. With no speaker's team, or theirs gone
 * (`speakerTeamMissing`), it names none.
 */
const poolTitle = (source: Source, teams: readonly Team[]): string => {
  const what = source.kind === "chat" ? "Chats" : "Interviews";
  const speaker = speakerTeamIdOf(source);
  const name = teams.find((team) => team.id === speaker)?.name;
  if (name !== undefined) {
    return `${what} with ${name}`;
  }
  return isBoardInterview(source) ? "Board interviews" : what;
};

/**
 * The pool of `sources`, all of one pool id, dated by the first of them.
 * A pool of a team's interviews reads as the onboarding's own
 * (brain/onboarding-facts.ts `teamInterviews`): of employees, in step 2,
 * whoever was interviewed and in which step, so it never says it holds a team's
 * one stakeholder. A pool of the board's reads as the board's: step 1, no
 * interviewee.
 */
const poolOf = (
  id: string,
  sources: readonly [Source, ...Source[]],
  teams: readonly Team[]
): Source => {
  const [first] = sources;
  // ISO days, so the first sorts first.
  const [date = first.date] = sources.map((source) => source.date).toSorted();
  if (first.removedAt !== undefined) {
    const [removedAt = first.removedAt] = sources
      .flatMap((source) => source.removedAt ?? [])
      .toSorted();
    return { id, kind: first.kind, title: "", date, removedAt };
  }
  const teamIds = teamsOf(sources);
  return {
    id,
    kind: first.kind,
    title: poolTitle(first, teams),
    date,
    ...(isBoardInterview(first) ? { step: 1 as const } : {}),
    ...(first.kind === "interview" && !isBoardInterview(first)
      ? { step: 2 as const, interviewee: "employee" as const }
      : {}),
    teamIds,
    ...(speakerMissing(first) ? { speakerTeamMissing: true as const } : {}),
  };
};

/** What both readings of the conversations share. */
interface Pooled {
  /** `records` with no stakeholder an added conversation gave, or one before it. */
  records: HeldRecords;
  /** `teams` so too. */
  teams: Team[];
  /** Each named conversation's pool, by the conversation's id, dated by its week. */
  pools: Map<string, Source>;
  /** The Monday of each named conversation's own week, by its id. */
  weeks: Map<string, string>;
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
  for (const [id, held] of Map.groupBy(
    members.map((source, index) => ({ source, id: ids[index] ?? "" })),
    (member) => member.id
  )) {
    const [first, ...rest] = held.map(({ source }) => source);
    if (first !== undefined) {
      byId.set(id, poolOf(id, [first, ...rest], teams));
    }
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
  const weeks = new Map(
    members.map(({ id, date }) => [id, mondayOf(date)] as const)
  );
  return { ...read, pools, weeks, conversations };
};

/**
 * What every member's read of `records` leaves out: the counts and
 * stakeholders as added, before they joined their teams (brain/workspace.ts
 * `teamsOf`), which name each conversation by its id and day. Nothing
 * reads them after.
 */
const unjoined = {
  teamCounts: [],
  stakeholders: [],
  drawings: [],
  goalChanges: [],
} satisfies Partial<HeldRecords>;

/**
 * `history` as a member reads it: each value a conversation gave dated by
 * its week's Monday, so none says its day; every other value keeps its
 * own. A week a conversation gave a value in is ordered by its Monday
 * alone (`week`, `historyKey`): its values stand in the places they held
 * in the history, in the order their days gave them (of one day, as they
 * stood), so a reader ordering by `historyKey` (`inHistoryOrder`, as the
 * web's history.ts and `speakerOf` do) reads the same order, the same
 * newest and the same role floor as an admin reading by day, without
 * learning which day of the week a conversation came in. A list made on
 * a Tuesday stays before an interview's count that Friday, and after one
 * that Monday. Other weeks, and a history no conversation is in, stay as
 * they are.
 *
 * What a member still learns is the order: that a conversation's value
 * came before or after another value of its week, whose own day they
 * read. Nothing hides what follows from that.
 */
const weekDated = <T extends Dated>(
  history: T[],
  conversations: ReadonlySet<string>
): T[] => {
  const told = new Set(
    history.flatMap(({ sourceId, date }) =>
      conversations.has(sourceId) ? [mondayOf(date)] : []
    )
  );
  if (told.size === 0) {
    return history;
  }
  /** Where the values of each week a conversation gave one in stand. */
  const places = Map.groupBy(
    [...history.keys()].filter((index) =>
      told.has(mondayOf(history[index]?.date ?? ""))
    ),
    (index) => mondayOf(history[index]?.date ?? "")
  );
  const dated = [...history];
  for (const [week, at] of places) {
    // A stable sort: of one day, as they stood.
    const byDay = at.toSorted((a, b) =>
      (history[a]?.date ?? "").localeCompare(history[b]?.date ?? "")
    );
    for (const [index, place] of at.entries()) {
      const value = history[byDay[index] ?? place];
      if (value !== undefined) {
        dated[place] = {
          ...value,
          ...(conversations.has(value.sourceId) ? { date: week } : {}),
          week,
        };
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
  const { pools, weeks, conversations } = pooled;
  const to = (id: string): string => pools.get(id)?.id ?? id;
  /**
   * `record` naming its conversation's pool, and the week it came in
   * (`heardOn`): the pool's day is its first conversation's.
   */
  const inPool = <T extends { sourceId: string; date?: string }>(
    record: T
  ): T => {
    const week = weeks.get(record.sourceId);
    return {
      ...record,
      sourceId: to(record.sourceId),
      ...(week === undefined ? {} : { date: week }),
    };
  };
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
      ...unjoined,
      sources,
      tools: records.tools.map(inPool),
      statements: records.statements.map(inPool),
      teams: pooled.records.teams.map(teamOf),
      gaps: records.gaps.map(inPool),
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
 * named on its team's floor (brain/workspace.ts `witnessed`), and dated by its
 * own week's Monday, so a sentence gives the ISO week it came in
 * (work-knowledge.ts) and no day; otherwise as its pool. Never served as
 * it is: only what brain/work-rpc.ts says of it.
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
      ...unjoined,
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
