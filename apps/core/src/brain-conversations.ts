import type { Source, Team } from "@grasp-os/shared/brain";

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
//   45 minutes") pointing at one person: a pool has an id, title and day
//   of its own (the Monday of its first conversation's week), and no who
//   or how.
// - What still names a conversation (a statement, a tool, a gap, a
//   drawing, a goal's wording, a team's size or stakeholder) counting
//   them by distinct ids: each names its pool instead, so every link
//   leads to a source the member reads.
// - A removed conversation counted by its tombstone: every removed one of
//   a kind is one tombstone, dated by the first removed.
//
// What members may still count are the records themselves (statements,
// tools, teams' sizes) and the company-wide weeks of interviews, five or
// more a week (`interviewWeeks`). How sure Grasp is of a piece of work
// and whether a role may be named rest on the conversations as added:
// `brain.work` reads them so (brain-work.ts) and says only whether five
// or more told it.

/** Whether `source` is a conversation: what one or a few people said. */
const isConversation = ({ kind }: Source): boolean =>
  kind === "interview" || kind === "chat";

/**
 * The id of the pool `source` reads as. A record's id has no `.`
 * (`brainRecordIdSchema`), nor does a team's, so it is never one of
 * theirs, and its parts never run into each other.
 */
const poolIdOf = (source: Source): string =>
  source.removedAt === undefined
    ? [
        "src.conversations",
        source.kind,
        source.interviewee ?? "none",
        source.step ?? "none",
        ...(source.teamIds ?? []).toSorted(),
      ].join(".")
    : `src.conversations-removed.${source.kind}`;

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
  const names = (source.teamIds ?? [])
    .toSorted()
    .flatMap((id) => teams.find((team) => team.id === id)?.name ?? []);
  return names.length === 0 ? what : `${what} with ${names.join(", ")}`;
};

/** The pool `source` starts, before its day is the first of all of its. */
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
        teamIds: (source.teamIds ?? []).toSorted(),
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

/**
 * `records` and `teams` as a member reads them: each conversation in its
 * pool, and everything that names one naming its pool.
 */
export const pooledConversations = (
  records: HeldRecords,
  teams: Team[]
): { records: HeldRecords; teams: Team[] } => {
  const pooled = new Map<string, string>();
  const pools = new Map<string, Source>();
  const order: string[] = [];
  const others = new Map<string, Source>();
  for (const source of records.sources) {
    if (!isConversation(source)) {
      order.push(source.id);
      others.set(source.id, source);
      continue;
    }
    const id = poolIdOf(source);
    pooled.set(source.id, id);
    const held = pools.get(id);
    if (held === undefined) {
      order.push(id);
      pools.set(id, poolOf(id, source, teams));
      continue;
    }
    held.date = earlier(held.date, source.date);
    if (held.removedAt !== undefined && source.removedAt !== undefined) {
      held.removedAt = earlier(held.removedAt, source.removedAt);
    }
  }
  if (pooled.size === 0) {
    return { records, teams };
  }
  const to = (id: string): string => pooled.get(id) ?? id;
  const sources = order.flatMap((id) => {
    const pool = pools.get(id);
    if (pool !== undefined) {
      return [{ ...pool, date: mondayOf(pool.date) }];
    }
    return others.get(id) ?? [];
  });
  const teamOf = (team: Team): Team => ({
    ...team,
    sourceId: to(team.sourceId),
    counts: team.counts.map((count) => ({
      ...count,
      sourceId: to(count.sourceId),
    })),
    stakeholders: team.stakeholders.map((stakeholder) => ({
      ...stakeholder,
      sourceId: to(stakeholder.sourceId),
    })),
  });
  return {
    records: {
      ...records,
      sources,
      tools: records.tools.map((tool) => ({
        ...tool,
        sourceId: to(tool.sourceId),
      })),
      statements: records.statements.map((statement) => ({
        ...statement,
        sourceId: to(statement.sourceId),
      })),
      teams: records.teams.map(teamOf),
      gaps: records.gaps.map((gap) => ({ ...gap, sourceId: to(gap.sourceId) })),
      workflows: records.workflows.map((workflow) =>
        workflow.drawings === undefined
          ? workflow
          : {
              ...workflow,
              drawings: workflow.drawings.map((drawing) => ({
                ...drawing,
                sourceId: to(drawing.sourceId),
              })),
            }
      ),
      goals: records.goals.map((goal) => ({
        ...goal,
        versions: goal.versions.map((version) => ({
          ...version,
          sourceId: to(version.sourceId),
        })),
      })),
    },
    teams: teams.map(teamOf),
  };
};
