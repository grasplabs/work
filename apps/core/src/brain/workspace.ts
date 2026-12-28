import { speakerOf } from "@grasp-os/shared/brain";
import type {
  BrainTools,
  Company,
  Connection,
  Gap,
  Goal,
  Source,
  Team,
  ThinkingGround,
  Tool,
  Workspace,
} from "@grasp-os/shared/brain";
import { brainGapErrors } from "@grasp-os/shared/brain-records";
import type { CatalogSource } from "@grasp-os/shared/connector-catalog";
import { isAdmin } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import { hoursPerWeek } from "@grasp-os/shared/thinking";

import { mayHoldCapturesOf } from "../connections/captures/key.ts";
import { catalogEntries } from "../connections/offered.ts";
import { personOf } from "../connections/person.ts";
import { kickoffSaid } from "../onboarding/kickoff-company.ts";
import type { CompanyKickoff } from "../onboarding/kickoff-company.ts";
import { onboardingStore } from "../onboarding/store-stub.ts";
import { organizationName } from "../organization/company-name.ts";
import { listWorkflowResources } from "../workflows/resources.ts";
import {
  countedConversations,
  namedSources,
  pooledConversations,
} from "./conversations.ts";
import { gapsWith } from "./gaps.ts";
import {
  rosterSourceId,
  kickoffSourceId,
  nameKey,
  onboardingFacts,
  teamsByName,
  documentTools,
  onboardingSources,
  isTeamInterviews,
  sourcesForRecords,
  confirmedTeams,
  onboardingTeams,
  visionOf,
  kickoffTeamIdPrefix,
  kickoffTeamsOf,
  claimStatements,
  opinionStatements,
  opinionsSource,
  drawingWorkflows,
} from "./onboarding-facts.ts";
import type { OnboardingFacts } from "./onboarding-facts.ts";
import { historiesByTeam, readBrainRecords } from "./records.ts";
import type { ForTeam, HeldRecords } from "./records.ts";
import { takesBrainSync } from "./sync/taken.ts";
import { teamGroupsOf } from "./team-groups.ts";
import type { KnowledgeGround } from "./work-rpc.ts";

// The company brain's workspace (`brain.read`), assembled from what core
// already holds, each part as the person may read it, so the brain shows
// no one more than the reads it is built from would:
//
// | Workspace          | From                                                     |
// | ------------------ | -------------------------------------------------------- |
// | company            | the organization's name; the kickoff's `business` and    |
// |                    | the roster's head count for admins                       |
// | vision             | the kickoff's vision (onboarding/kickoff-company.ts),    |
// |                    | for everyone signed in; the roster's teams taking part,  |
// |                    | for admins                                               |
// | teams              | the roster (admins), the teams the kickoff named (with   |
// |                    | their sizes, for everyone signed in), the confirmed      |
// |                    | roster's teams taking part (everyone else), then the     |
// |                    | brain's team records; a team the kickoff named joins the |
// |                    | team of its name                                         |
// | sources            | the kickoff, the roster, each team lead's finished       |
// |                    | interview and the documents shared in the onboarding     |
// |                    | (admins); each team's interviews, while its results may  |
// |                    | show, for whoever reads what names them (never with a    |
// |                    | transcript)                                              |
// | tools              | the tools those documents name (admins)                  |
// | connections        | the catalog's offered entries and the person's           |
// |                    | connections                                              |
// | sources, tools,    | the brain's records (brain/records.ts), for everyone     |
// | candidates,        | signed in, after the onboarding's; a record's counts and |
// | statements, teams, | stakeholders for an onboarding team join that team, for  |
// | gaps               | whoever reads it; gaps with what became of them.         |
// |                    | The onboarding's statements are the team's claims five   |
// |                    | or more of its people made (GRA-1084)                    |
// | workflows          | the brain's records, as the onboarding drew them, for    |
// |                    | everyone signed in                                       |
// | teamGroups         | the company's groups of teams (brain/team-groups.ts),    |
// |                    | for everyone signed in, naming only the reader's teams   |
// | interviewWeeks     | the interviews the brain learned from, five or more a    |
// |                    | week, never who or which day (the onboarding's store),   |
// |                    | for everyone signed in                                   |
// | goals              | the brain's records, for everyone signed in; each goal's |
// |                    | linked workflows only those the person has a role in     |
//
// Grasp's staff are admins, and read what admins read (Nick,
// 2026-10-25): that each of their reads is audited and visible to the
// client is GRA-1087's.
//
// What the onboarding gives, and to whom: brain/onboarding-facts.ts.
//
// The brain's records are company facts with no person in them (no
// author, no transcript), added by admins (`brain.addRecords`), so every
// member reads them, but for the conversations among them: a member reads
// those pooled, never one by one (brain/conversations.ts). What an App
// keeps (its statements, sources or workflows) stays in its own store,
// which only its builders reach (#716): it reaches the brain only as
// records added here.

/**
 * The brain's tools, one per name as people mean it (`nameKey`), as
 * `onboardingTeams` merges teams: a document's tool the brain has a
 * record of too is that record, which keeps its id and source (statements
 * name it by that id), used by the teams of both. Records are never
 * merged with each other: each is a fact of its own, which statements may
 * name by its id.
 */
const toolsOf = (
  documents: readonly Tool[],
  records: readonly Tool[]
): Tool[] => {
  const recorded = new Map<string, Tool>();
  for (const tool of records) {
    const key = nameKey(tool.name);
    if (!recorded.has(key)) {
      recorded.set(key, tool);
    }
  }
  const merged = new Map<string, string[]>();
  const fromDocuments = documents.filter(({ name, teamIds }) => {
    const record = recorded.get(nameKey(name));
    if (record === undefined) {
      return true;
    }
    merged.set(record.id, [...(merged.get(record.id) ?? []), ...teamIds]);
    return false;
  });
  return [
    ...fromDocuments,
    ...records.map((tool) => {
      const teamIds = merged.get(tool.id);
      return teamIds === undefined
        ? tool
        : { ...tool, teamIds: [...new Set([...tool.teamIds, ...teamIds])] };
    }),
  ];
};

/** A catalog entry's key: its source and id. */
const entryKey = (source: CatalogSource, id: string): string =>
  `${source}:${id}`;

/**
 * The catalog's offered entries, each connected when the person has an
 * active connection to it (their own, or a shared one), and the active
 * connections to entries an admin hid or the catalog doesn't list (a connector it no longer
 * lists, say). A connection matches the tool names that are its name. One
 * the Brain may keep some of the person's reads from says so
 * (`keepsReads`).
 */
const connectionsOf = async (
  env: Env,
  person: Identity
): Promise<Connection[]> => {
  const [entries, connecting] = await Promise.all([
    catalogEntries(env),
    personOf(env, person),
  ]);
  const listed = await env.CONNECT.listConnections(connecting);
  const activeListed = listed.filter(({ status }) => status === "active");
  const active = new Set(
    activeListed.map(({ source, provider }) => entryKey(source, provider))
  );
  // What capture keeps by and disconnecting erases by
  // (connections/captures/key.ts `mayHoldCapturesOf`): the person's own
  // connection of a kind capture keeps reads from. The same rule, so the
  // page never says nothing is kept from a connection that may hold some.
  const keeping = new Set(
    activeListed
      .filter((connection) => mayHoldCapturesOf(connection, connecting.userId))
      .map(({ source, provider }) => entryKey(source, provider))
  );
  const keepsReads = (key: string): { keepsReads?: true } =>
    keeping.has(key) ? { keepsReads: true } : {};
  // What can tell Grasp what changed in it, beside what is done through
  // Grasp (GRA-1763): the person's own connection of a native connector
  // with a sync the Brain reads (`takesBrainSync`). Connect syncs a shared
  // one only in places someone picked, which none can be yet. Any other
  // connected entry is a gap.
  const observing = new Set(
    activeListed
      .filter(
        ({ source, scope, ownerUserId, provider }) =>
          source === "native" &&
          scope === "personal" &&
          ownerUserId === connecting.userId &&
          takesBrainSync(provider)
      )
      .map(({ source, provider }) => entryKey(source, provider))
  );
  const activityGap = (key: string): { activityGap?: true } =>
    active.has(key) && !observing.has(key) ? { activityGap: true } : {};
  // Hidden and superseded entries are no longer offered, but their
  // active connections stay here under their catalog names.
  const shown = entries.filter(
    ({ source, id, hidden, supersededBy }) =>
      (!hidden && supersededBy === undefined) ||
      active.has(entryKey(source, id))
  );
  const offered = shown.map(({ source, id, name }): Connection => ({
    name,
    status: active.has(entryKey(source, id)) ? "connected" : "available",
    matches: [name],
    ...keepsReads(entryKey(source, id)),
    ...activityGap(entryKey(source, id)),
  }));
  const listedKeys = new Set(
    entries.map(({ source, id }) => entryKey(source, id))
  );
  const unlisted = [...active]
    .filter((each) => !listedKeys.has(each))
    .map((each): Connection => {
      const [, provider = each] = each.split(":");
      return {
        name: provider,
        status: "connected",
        matches: [provider],
        ...keepsReads(each),
        ...activityGap(each),
      };
    });
  return [...offered, ...unlisted];
};

/**
 * Each team the kickoff named that joins a team of its name (any case),
 * to that team's id: the first of the roster's, then the records' teams
 * (`teamsByName`). The one join every part of a read takes, from the one
 * kickoff, roster and records it read: what names the kickoff's team
 * names the team it joined (`withSuccessors`), and the team takes its
 * values (`teamsOf`). Never stored: a kickoff, roster or team record that
 * changes it changes the next read, never a record.
 */
const kickoffJoins = (
  roster: readonly Team[],
  kickoff: readonly Team[],
  own: readonly Team[]
): ReadonlyMap<string, string> => {
  const others = teamsByName([...roster, ...own]);
  return new Map(
    kickoff.flatMap(({ id, name }) => {
      const to = others.get(nameKey(name));
      return to === undefined || to === id ? [] : [[id, to] as const];
    })
  );
};

/**
 * The onboarding's teams (the roster's, and the kickoff's) and the
 * records' own, each with its values as they came in (`historiesByTeam`): the
 * records' when each was added, whichever id of a joined team it names
 * (`withSuccessors` read them as its successor), the roster's when it was
 * saved (`cameIn.roster`, or confirmed, as a member reads it) and the
 * kickoff's when its transcript came in (`cameIn.kickoff`). So a count
 * the roster replaced later that day never counts, nor one the roster
 * gave before an admin's newer one. A kickoff team that joins another
 * (`joins`) is that team; one no other team is named as stays a team of
 * its own, after the roster's. A value for a team the person can't see is
 * left out.
 */
const teamsOf = (
  roster: readonly Team[],
  kickoff: readonly Team[],
  joins: ReadonlyMap<string, string>,
  records: HeldRecords,
  cameIn: { roster: string; kickoff: string }
): Team[] => {
  const onboarding = [
    ...roster.map((team) => ({ team, at: cameIn.roster })),
    ...kickoff.map((team) => ({ team, at: cameIn.kickoff })),
  ];
  const ofOnboarding = <T>(
    valuesOf: (team: Team) => readonly T[]
  ): ForTeam<T>[] =>
    onboarding.flatMap(({ team, at }) =>
      valuesOf(team).map((value) => ({
        teamId: joins.get(team.id) ?? team.id,
        at,
        value,
      }))
    );
  const counts = historiesByTeam(
    records.teamCounts,
    ofOnboarding((team) => team.counts)
  );
  const stakeholders = historiesByTeam(
    records.stakeholders,
    ofOnboarding((team) => team.stakeholders)
  );
  const joined = new Set(joins.values());
  // A team record never takes an onboarding team's id (`team-<id>`, an
  // `onb-` one): `brain.addRecords` refuses both.
  return [
    ...roster,
    ...kickoff.filter(({ id }) => !joins.has(id)),
    ...records.teams,
  ].map((team) => ({
    ...team,
    ...(joined.has(team.id) ? { sourceId: kickoffSourceId } : {}),
    counts: counts.get(team.id) ?? [],
    stakeholders: stakeholders.get(team.id) ?? [],
  }));
};

/**
 * `records` with whatever names a kickoff team joined to a team of its
 * name (`joins`) naming that team: what admins added for it (a
 * statement's team, a tool's, a source's, a gap's or a workflow's, and a
 * count or stakeholder) is never left behind on a team nobody reads.
 */
const withSuccessors = (
  joins: ReadonlyMap<string, string>,
  records: HeldRecords
): HeldRecords => {
  if (joins.size === 0) {
    return records;
  }
  const read = (id: string): string => joins.get(id) ?? id;
  const all = (named: string[]): string[] => [...new Set(named.map(read))];
  return {
    ...records,
    sources: records.sources.map((source) =>
      source.teamIds === undefined
        ? source
        : { ...source, teamIds: all(source.teamIds) }
    ),
    tools: records.tools.map((tool) => ({
      ...tool,
      teamIds: all(tool.teamIds),
    })),
    statements: records.statements.map((statement) => ({
      ...statement,
      teamIds: all(statement.teamIds),
    })),
    teamCounts: records.teamCounts.map((count) => ({
      ...count,
      teamId: read(count.teamId),
    })),
    stakeholders: records.stakeholders.map((stakeholder) => ({
      ...stakeholder,
      teamId: read(stakeholder.teamId),
    })),
    gaps: records.gaps.map((gap) => ({ ...gap, about: all(gap.about) })),
    workflows: records.workflows.map((workflow) => ({
      ...workflow,
      ...(workflow.teamId === undefined
        ? {}
        : { teamId: read(workflow.teamId) }),
    })),
  };
};

/**
 * The board's goals (`goals`), each with the workflows linked to it that
 * `person` may see: the independent workflows they have a role in
 * (`listWorkflowResources`), none of them deleted. The rest are left out,
 * so a goal never names a workflow its reader couldn't open.
 */
const goalsFor = async (
  env: Env,
  person: Identity,
  goals: readonly Goal[]
): Promise<Goal[]> => {
  if (goals.every(({ workflows }) => workflows.length === 0)) {
    return [...goals];
  }
  const workflows = await listWorkflowResources(env, person);
  const seen = new Set(workflows.map(({ id }) => id));
  return goals.map((goal) => ({
    ...goal,
    workflows: goal.workflows.filter((workflow) => seen.has(workflow)),
  }));
};

/**
 * `source` as the company may read who gave it: their role only where
 * five or more in its own team hold that role now, else no one, so it
 * never points at one person (`speakerOf`). Every reader gets the same, so
 * the floor holds here, not only where the web labels it
 * (brain/speaker-label.ts).
 */
const witnessed = (teams: readonly Team[], source: Source): Source => {
  const { who, ...rest } = source;
  if (who === undefined) {
    return source;
  }
  return speakerOf(teams, source)?.role === who ? source : rest;
};

/**
 * `records` without the kickoff's teams it no longer names: one a
 * replaced kickoff named, named by an admin's source, tool or statement. Such a
 * team is no one's to read, so it is left out, never shown by its bare
 * id, as its counts and stakeholders already are (`teamsOf`). A source
 * whose first team is gone keeps the others it speaks for, but says its
 * speaker's team is missing (`speakerTeamMissing`): the first was its
 * speaker's (`speakerOf`), and the next is never theirs, so who spoke is
 * no team's.
 */
const withoutGoneKickoffTeams = (
  records: HeldRecords,
  kickoff: readonly Team[]
): HeldRecords => {
  const named = new Set(kickoff.map(({ id }) => id));
  const gone = (id: string | undefined): boolean =>
    id?.startsWith(kickoffTeamIdPrefix) === true && !named.has(id);
  const kept = (teamIds: readonly string[]): string[] =>
    teamIds.filter((id) => !gone(id));
  return {
    ...records,
    sources: records.sources.map((source) =>
      source.teamIds === undefined
        ? source
        : {
            ...source,
            teamIds: kept(source.teamIds),
            ...(gone(source.teamIds[0])
              ? { speakerTeamMissing: true as const }
              : {}),
          }
    ),
    tools: records.tools.map((tool) => ({
      ...tool,
      teamIds: kept(tool.teamIds),
    })),
    statements: records.statements.map((statement) => ({
      ...statement,
      teamIds: kept(statement.teamIds),
    })),
  };
};

/**
 * Members read conversations in pools (brain/conversations.ts).
 * Only `brain.work` counts them by individual id to assess confidence.
 * Each conversation is dated by the Monday of its own week.
 */
type Conversations = "pooled" | "counted";

/**
 * What every read of the brain starts from, as `person` may read it: the
 * onboarding (an admin's alone), the brain's records, and its teams.
 */
interface BrainCore {
  facts: OnboardingFacts | null;
  /** What every member reads of the kickoff; null before it is in. */
  kickoff: CompanyKickoff | null;
  records: ReturnType<typeof withSuccessors>;
  teams: Workspace["teams"];
  /** The one source the company's opinions name, while any stands (`opinionsSource`). */
  opinions: Source[];
}

const readBrainCore = async (
  env: Env,
  person: Pick<Identity, "role">,
  conversations: Conversations = "pooled"
): Promise<BrainCore> => {
  const store = onboardingStore(env);
  const [facts, kickoff, companyTeams, held, claims, drawings, opinions] =
    await Promise.all([
      onboardingFacts(env, person),
      store.companyKickoff(),
      store.companyTeams(),
      readBrainRecords(env),
      store.standingClaims(),
      store.standingDrawings(),
      store.standingOpinions(),
    ]);
  // An admin reads the roster whole: every team, roles counted and its
  // leads' roles. Everyone else reads the teams as the admin confirmed
  // them, which are the company's (GRA-1748, the owner on 17 November).
  const roster =
    facts === null ? confirmedTeams(companyTeams) : onboardingTeams(facts);
  const kickoffTeams = await kickoffTeamsOf(kickoff);
  const joins = kickoffJoins(roster, kickoffTeams, held.teams);
  const joined = withSuccessors(joins, {
    ...held,
    statements: [
      ...held.statements,
      ...(await claimStatements(claims)),
      ...opinionStatements(opinions),
    ],
    workflows: [...held.workflows, ...drawingWorkflows(drawings)],
  });
  const read = {
    records: withoutGoneKickoffTeams(joined, kickoffTeams),
    teams: teamsOf(roster, kickoffTeams, joins, joined, {
      roster: (facts === null ? companyTeams?.at : facts.rosterSavedAt) ?? "",
      kickoff: kickoff?.at ?? "",
    }),
  };
  return {
    facts,
    kickoff,
    ...(isAdmin(person.role)
      ? read
      : await (
          conversations === "pooled"
            ? pooledConversations
            : countedConversations
        )(read.records, read.teams)),
    opinions: opinionsSource(opinions),
  };
};

/**
 * The brain's gaps, with what became of each, as every member reads
 * them: what `brain.read` serves, and what a chat's agent reads too.
 */
export const brainGaps = async (
  env: Env,
  // The one access point the brain page and an agent share: per-team gaps
  // would be filtered here for both. Today every member reads every gap,
  // each naming its source as `brain.read` serves it to them.
  person: Pick<Identity, "userId" | "role" | "teams">,
  // The records `brain.read` loaded already, so it reads them once.
  loaded?: HeldRecords
): Promise<Gap[]> => {
  const { records } =
    loaded === undefined
      ? await readBrainCore(env, person)
      : { records: loaded };
  return await gapsWith(env, records.gaps);
};

/**
 * What gap `gapId` names, as `person` reads it (`brain.read`): its
 * source's pool and the week it was noticed in, for a member, and none of
 * what was taken out of the brain. Refuses a gap they don't read.
 */
export const gapAsRead = async (
  env: Env,
  person: Pick<Identity, "role">,
  gapId: unknown
): Promise<Pick<Gap, "sourceId" | "date" | "about">> => {
  const { records } = await readBrainCore(env, person);
  const gap = records.gaps.find(({ id }) => id === gapId);
  if (gap === undefined) {
    throw brainGapErrors.create("brain.gap_not_found");
  }
  return {
    sourceId: gap.sourceId,
    ...(gap.date === undefined ? {} : { date: gap.date }),
    about: gap.about,
  };
};

/**
 * The brain's teams, every one, as an admin reads them: the ones its
 * regions may name (brain/team-groups.ts). The one place that says which
 * teams the Brain has, for arranging them.
 */
export const brainTeams = async (env: Env): Promise<Team[]> => {
  const { teams } = await readBrainCore(env, { role: "admin" });
  return teams;
};

/**
 * The brain's teams, what they said and its workflows, as `person` may
 * read them, as `readBrain` reads them: what a step of a chat's thinking
 * may name (chat/assistant/thinking.ts). What a team said is a claim of how it
 * works, from what its people shared as how it works (GRA-1987), or none.
 */
export const readThinkingBrain = async (
  env: Env,
  person: Pick<Identity, "role">
): Promise<Pick<Workspace, "teams" | "statements" | "workflows">> => {
  const { records, teams } = await readBrainCore(env, person);
  return {
    teams,
    statements: records.statements,
    workflows: records.workflows,
  };
};

/**
 * The sources the brain's records came from, but Knowledge's transcripts:
 * an admin reads the onboarding's; a member only those the records they
 * read name, so a fact shows where it came from.
 */
const recordSources = async (
  env: Env,
  { facts, kickoff, records, teams, opinions }: BrainCore
): Promise<Source[]> => {
  const named = new Set(
    [
      ...namedSources(records, teams),
      ...(kickoff === null ? [] : [kickoffSourceId]),
    ].filter(
      (id) =>
        id === kickoffSourceId || id === rosterSourceId || isTeamInterviews(id)
    )
  );
  const sources =
    facts === null
      ? await sourcesForRecords(env, named)
      : onboardingSources(facts).map(({ source }) => source);
  return [...sources, ...opinions, ...records.sources];
};

/**
 * The brain's tools, from what `core` read: the shared documents' (an
 * admin's alone) and the records', as `readBrain` gives them.
 */
const toolsIn = ({ facts, records, teams }: BrainCore): Tool[] =>
  toolsOf(documentTools(facts, teamsByName(teams)), records.tools);

/**
 * The brain's tools and its teams' names, as `person` may read them, as
 * `readBrain` reads them (`brain.tools`). Narrower than `readBrain`: no
 * connections, so connect isn't asked, and a slow connect never holds
 * Integrations' Recommended back.
 */
export const readBrainTools = async (
  env: Env,
  person: Pick<Identity, "role">
): Promise<BrainTools> => {
  const core = await readBrainCore(env, person);
  return {
    tools: toolsIn(core),
    teams: core.teams.map(({ id, name }) => ({ id, name })),
  };
};

/**
 * What a piece of work's knowledge is told from, as `person` may read it
 * (`brain.work`). Narrower than `readBrain`: nothing of connections, so
 * connect isn't asked, and a slow connect never holds the tab back. Each
 * conversation counts by its own id.
 */
export const knowledgeGround = async (
  env: Env,
  person: Identity
): Promise<KnowledgeGround> => {
  const core = await readBrainCore(env, person, "counted");
  const { records, teams } = core;
  const sources = await recordSources(env, core);
  return {
    candidates: records.candidates,
    sources: sources.map((source) => witnessed(teams, source)),
    statements: records.statements,
    teams,
    workflows: records.workflows,
  };
};

/** The brain's workspace, as `person` may read it. */
export const readBrain = async (
  env: Env,
  person: Identity
): Promise<Workspace> => {
  const [core, name, connections, kept, weeks] = await Promise.all([
    readBrainCore(env, person),
    organizationName(env),
    connectionsOf(env, person),
    teamGroupsOf(env),
    onboardingStore(env).interviewWeeks(),
  ]);
  const { facts, kickoff, records, teams } = core;
  const sources = await recordSources(env, core);

  const company: Company = {
    name,
    sector: facts === null ? "" : kickoffSaid(facts.kickoff, "business"),
    people: facts?.view.roster?.people.length ?? 0,
  };

  return {
    company,
    vision: visionOf(kickoff, facts),
    goals: await goalsFor(env, person, records.goals),
    teams,
    // A group names only the teams this reader has; one left with none is
    // not theirs to see. One an admin saved with no team yet is everyone's.
    teamGroups: kept.groups.flatMap((group) => {
      const teamIds = group.teamIds.filter((id) =>
        teams.some((team) => team.id === id)
      );
      return teamIds.length === 0 && group.teamIds.length > 0
        ? []
        : [{ ...group, teamIds }];
    }),
    teamGroupsRevision: kept.revision,
    interviewWeeks: weeks,
    tools: toolsIn(core),
    sources: sources.map((source) => witnessed(teams, source)),
    statements: records.statements,
    candidates: records.candidates,
    gaps: await brainGaps(env, person, records),
    workflows: records.workflows,
    connections,
  };
};

/**
 * What a picture of a chat's thinking is drawn from, as `person` may read
 * it (`brain.thinking`): the teams, what each said with whoever gave its
 * source (`speakerOf`), and the workflows with their hours a week.
 * Narrower than `readBrain`: no Knowledge, nothing else of the brain.
 */
export const readThinkingGround = async (
  env: Env,
  person: Pick<Identity, "role">
): Promise<ThinkingGround> => {
  const core = await readBrainCore(env, person);
  const { records, teams } = core;
  const read = await recordSources(env, core);
  const sources = new Map(read.map((source) => [source.id, source]));
  return {
    teams: teams.map(({ id, name }) => ({ id, name })),
    statements: records.statements.map((statement) => {
      const speaker = speakerOf(teams, sources.get(statement.sourceId));
      const who = speaker?.role ?? undefined;
      return {
        id: statement.id,
        text: statement.text,
        kind: statement.kind,
        sourceId: statement.sourceId,
        teamId: speaker?.team.id ?? "",
        ...(who === undefined ? {} : { who }),
      };
    }),
    workflows: records.workflows.map((workflow) => ({
      id: workflow.id,
      name: workflow.name,
      hours: hoursPerWeek(workflow),
    })),
  };
};
