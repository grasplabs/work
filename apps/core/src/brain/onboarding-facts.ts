import { addDays } from "@grasp-os/shared/admin/org-record";
import type {
  Source,
  Stakeholder,
  Statement,
  Team,
  Tool,
  Vision,
  Workflow,
} from "@grasp-os/shared/brain";
import {
  companyOpinionIdPrefix,
  companyOpinionsSourceId,
  onboardingIdPrefix,
  staffListSource,
} from "@grasp-os/shared/brain-records";
import type { KickoffView } from "@grasp-os/shared/kickoff";
import { teamNameKey } from "@grasp-os/shared/onboarding";
import type { OnboardingView } from "@grasp-os/shared/onboarding";
import type { OnboardingDocument } from "@grasp-os/shared/onboarding-documents";
import { isAdmin } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";

import { intakeIds, ownId } from "../onboarding/brain-intake.ts";
import type { CompanyTeam } from "../onboarding/company-teams.ts";
import type { CompanyKickoff } from "../onboarding/kickoff-company.ts";
import type { StandingOpinion } from "../onboarding/opinions.ts";
import { mondayOf } from "../onboarding/rules.ts";
import { onboardingStore } from "../onboarding/store-stub.ts";
import type { StandingClaim, StandingDrawing } from "../onboarding/store.ts";
import { stepsOf } from "./records.ts";
import type { OnboardingHeld } from "./records.ts";

// What the onboarding gives the Brain (brain/workspace.ts), and to whom.
//
// The onboarding (who works where, the kickoff, the interviews' progress,
// the documents shared) is the admin's: its own RPC shows the roster, the
// progress and the documents to admins alone, and the kickoff to Grasp's
// staff, who are admins. The kickoff is the company's sponsor speaking for the
// company: its vision and the teams it named are the company's, so the
// onboarding gives them to the brain as records every member reads
// (GRA-528), never its transcript or quotes. Its business reaches the
// company's admins here. Everyone else gets the brain without the rest. No
// interview's words reach the brain: the onboarding keeps them for staff
// alone, so sources carry no transcript. A team lead's interview shows as
// its team's stakeholder interview: only someone who led the team when
// their link went out, as the admin's progress counts them, and only by
// the week it finished in, from the week after. An employee's never does,
// as the admin sees employees only as counts per team. A shared document shows
// by its name and date, and the tools its reading names, used by the teams it
// names: what the admin's own list of them shows, never its text.

/** Who works where, as the admin gave it: the source of the teams' sizes. */
export const rosterSourceId = staffListSource.id;

/** The kickoff, as the source of the vision and of the teams it named. */
export const kickoffSourceId = "src-kickoff";

/**
 * Ids by where they come from. A roster team is the members' team it is,
 * by its id (letters, digits, - and _: `intakeIds.team`), so the others
 * take a `.` it can't have, or the onboarding's `onb-` (kickoff teams),
 * and never meet one of its.
 */
const ids = {
  rosterTeam: intakeIds.team,
  leadInterview: (rosterTeamId: string) => `src.lead-${rosterTeamId}`,
  document: (id: string) => `src.document-${id}`,
  documentTool: (slug: string) => `tool.document-${slug}`,
};

/** The day of an ISO 8601 moment: `YYYY-MM-DD`. */
const dayOf = (iso: string): string => iso.slice(0, 10);

/** A team's name as two sources can both mean it: trimmed, any case. */
export const nameKey = teamNameKey;

/** A tool's name as an id part: its letters and digits, any case, joined by `-`; empty when it has none. */
const slugOf = (name: string): string =>
  name
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}]+/gu, "-")
    .replaceAll(/^-+|-+$/gu, "");

/** What the onboarding gives the brain, for an admin; nothing for anyone else. */
export interface OnboardingFacts {
  view: OnboardingView;
  kickoff: KickoffView;
  /** When the kickoff the brain names came in (the store's `kickoffSourceAt`). */
  kickoffSourceAt: string | null;
  rosterSavedAt: string | null;
  sentLinks: { person: string; sentAt: string }[];
  /** Who talked as each roster team's lead, and the day they finished, as the view counts them. */
  leadsTalked: { team: string; person: string; day: string }[];
  /** The documents shared in the onboarding, newest first. */
  documents: OnboardingDocument[];
  /** Each team's interviews, while its results may show. */
  interviews: CameIn[];
}

/** A source the onboarding gives the brain, and when it came in (ISO 8601). */
interface CameIn {
  source: Source;
  at: string;
}

/**
 * Each team's interviews while its results may show, as the one source
 * its claims and drawings name (onboarding/brain-intake.ts): the week the
 * first agreed, never who, nor how many: a team's work shows from the
 * first person who told it (GRA-1987), so a count would say whose it is.
 */
const teamInterviews = async (env: Env): Promise<CameIn[]> => {
  const teams = await onboardingStore(env).interviewSources();
  return await Promise.all(
    teams.map(async ({ team, name, since }) => ({
      source: {
        id: await intakeIds.interviews(team),
        kind: "interview",
        title: `Interviews with ${name}`,
        date: mondayOf(since),
        step: 2,
        interviewee: "employee",
        teamIds: [ids.rosterTeam(team)],
      },
      at: `${mondayOf(since)}T00:00:00.000Z`,
    }))
  );
};

export const onboardingFacts = async (
  env: Env,
  person: Pick<Identity, "role">
): Promise<OnboardingFacts | null> => {
  if (!isAdmin(person.role)) {
    return null;
  }
  const store = onboardingStore(env);
  const [
    view,
    kickoff,
    kickoffSourceAt,
    rosterSavedAt,
    sentLinks,
    leadsTalked,
    documents,
    interviews,
  ] = await Promise.all([
    store.view(),
    store.kickoff(),
    store.kickoffSourceAt(),
    store.rosterSavedAt(),
    store.sentLinks(),
    store.leadsTalked(),
    store.documents(),
    teamInterviews(env),
  ]);
  return {
    view,
    kickoff,
    kickoffSourceAt,
    rosterSavedAt,
    sentLinks,
    leadsTalked,
    documents,
    interviews,
  };
};

/** A team lead's role, never their name: their title, or "Team lead" without one. */
const roleOf = (lead: { title: string }): string =>
  lead.title === "" ? "Team lead" : lead.title;

/** The brain's teams by name (`nameKey`), as a reading names them. */
type TeamsByName = ReadonlyMap<string, string>;

/** The first of `teams` of each name: the roster's before the records'. */
export const teamsByName = (teams: readonly Team[]): TeamsByName =>
  new Map(teams.toReversed().map(({ id, name }) => [nameKey(name), id]));

/** The ids of the brain's teams `names` name, once each; names it has no team for are left out. */
const teamIdsNamed = (
  names: readonly string[],
  byName: TeamsByName
): string[] => [
  ...new Set(
    names.flatMap((name) => {
      const id = byName.get(nameKey(name));
      return id === undefined ? [] : [id];
    })
  ),
];

/**
 * Each roster team's lead's finished interview, as its stakeholder
 * interview: for which team, by what role and in which week, never what
 * was said. Only someone who led the team when their link went out and
 * gave a lead's interview for that team counts (onboarding/rules.ts,
 * `leadsTalked`): that is what keeps anyone else's interview out. The week
 * is presentation, not a privacy bound (the admin's progress already shows
 * the day): the interview is dated by the Monday of the week it finished
 * in, and shown from the Monday after.
 */
const leadInterviews = (
  facts: OnboardingFacts | null,
  today: string
): CameIn[] => {
  const roster = facts?.view.roster;
  if (facts === null || roster === null || roster === undefined) {
    return [];
  }
  return facts.leadsTalked.flatMap(({ team: teamId, person, day }) => {
    const team = roster.teams.find(({ id }) => id === teamId);
    const week = mondayOf(day);
    const shownFrom = addDays(week, 7);
    if (team === undefined || today < shownFrom) {
      return [];
    }
    const lead = roster.people.find(({ id }) => id === person);
    return [
      {
        source: {
          id: ids.leadInterview(team.id),
          kind: "interview",
          title: `Interview with ${team.name}`,
          date: week,
          who: lead === undefined ? "Team lead" : roleOf(lead),
          step: 2,
          interviewee: "stakeholder",
          teamIds: [ids.rosterTeam(team.id)],
        },
        at: `${shownFrom}T00:00:00.000Z`,
      },
    ];
  });
};

/**
 * The documents shared in the onboarding, oldest first: their names and
 * when they were shared. Not the teams their readings name: a source's
 * teams are the teams it speaks for, which makes them interviewed, and a
 * document isn't an interview. Those teams use the tools it names.
 */
const documentSources = (facts: OnboardingFacts | null): CameIn[] =>
  (facts?.documents ?? []).toReversed().map((document) => ({
    source: {
      id: ids.document(document.id),
      kind: "document",
      title: document.name,
      date: dayOf(document.at),
      step: 2,
    },
    at: document.at,
  }));

/**
 * The tools the shared documents' readings name, one per name as people
 * mean it (`nameKey`: trimmed, any case), each with an id of its own,
 * found in the oldest document naming it, used by every team a document
 * naming it is about. Whether it has AI nobody said: left out.
 */
export const documentTools = (
  facts: OnboardingFacts | null,
  byName: TeamsByName
): Tool[] => {
  const tools = new Map<string, Tool>();
  // Two names whose letters and digits read alike ("Microsoft Project",
  // "Microsoft.Project") are two tools: the later one's id takes a number.
  // Documents are read oldest first, so an id never changes.
  const slugs = new Set<string>();
  const idFor = (name: string): string => {
    const base = slugOf(name) || "tool";
    let slug = base;
    for (let count = 2; slugs.has(slug); count += 1) {
      slug = `${base}-${count}`;
    }
    slugs.add(slug);
    return ids.documentTool(slug);
  };
  for (const document of (facts?.documents ?? []).toReversed()) {
    const teamIds = teamIdsNamed(document.reading.teams, byName);
    for (const name of document.reading.tools) {
      const key = nameKey(name);
      if (key === "") {
        continue;
      }
      const held = tools.get(key);
      tools.set(
        key,
        held === undefined
          ? {
              id: idFor(name),
              name: name.trim(),
              teamIds,
              sourceId: ids.document(document.id),
            }
          : { ...held, teamIds: [...new Set([...held.teamIds, ...teamIds])] }
      );
    }
  }
  return [...tools.values()];
};

/**
 * The onboarding's sources, each with when it came in: the kickoff when
 * its transcript came in, the staff list when it was last saved, the team
 * leads' interviews and the documents shared. The one definition of which
 * sources there are and what they are called, for `brain.read`; none
 * for anyone but an admin, who alone has `facts`.
 */
export const onboardingSources = (
  facts: OnboardingFacts | null,
  today: string = dayOf(new Date().toISOString())
): CameIn[] => {
  // A kickoff a purge forgot stays a source by its title and day alone:
  // the records the purge rewrote still name it.
  const kickoffAt = facts?.kickoffSourceAt ?? undefined;
  return [
    ...(kickoffAt === undefined
      ? []
      : [
          {
            source: {
              id: kickoffSourceId,
              kind: "interview",
              title: "Kickoff",
              date: dayOf(kickoffAt),
              step: 1,
            },
            at: kickoffAt,
          } satisfies CameIn,
        ]),
    // The roster is the list of who works where the admin gave: as the
    // brain reads a directory, the source of the teams' sizes and roles.
    ...(facts === null ||
    facts.view.roster === null ||
    facts.rosterSavedAt === null
      ? []
      : [
          {
            source: {
              ...staffListSource,
              date: dayOf(facts.rosterSavedAt),
              step: 2,
            },
            at: facts.rosterSavedAt,
          } satisfies CameIn,
        ]),
    ...leadInterviews(facts, today),
    ...documentSources(facts),
    ...(facts?.interviews ?? []),
  ];
};

/** Whether `id` is a team's interviews, as the onboarding gives them the brain. */
export const isTeamInterviews = (id: string): boolean =>
  id.startsWith(`${onboardingIdPrefix}src-`);

/**
 * The onboarding's sources `named` (the kickoff, the staff list, a team's
 * interviews), for a
 * member whose brain holds records naming them: only what
 * `onboardingSources` says of each (its title and when it came in),
 * never what it says.
 */
export const sourcesForRecords = async (
  env: Env,
  named: ReadonlySet<string>
): Promise<Source[]> => {
  if (named.size === 0) {
    return [];
  }
  const store = onboardingStore(env);
  const [kickoff, kickoffSourceAt, view, rosterSavedAt, interviews] =
    await Promise.all([
      store.kickoff(),
      store.kickoffSourceAt(),
      store.view(),
      store.rosterSavedAt(),
      [...named].some(isTeamInterviews) ? teamInterviews(env) : [],
    ]);
  const facts: OnboardingFacts = {
    view,
    kickoff,
    kickoffSourceAt,
    rosterSavedAt,
    sentLinks: [],
    leadsTalked: [],
    documents: [],
    interviews,
  };
  return onboardingSources(facts).flatMap(({ source }) =>
    named.has(source.id) ? [source] : []
  );
};

/**
 * The roster's teams as every member reads them (onboarding/company-teams.ts):
 * each confirmed team taking part, the admin's own description, and its head
 * count on the roster, never who is in it, their titles or its lead.
 */
export const confirmedTeams = (
  confirmed: { at: string; teams: readonly CompanyTeam[] } | null
): Team[] =>
  (confirmed?.teams ?? []).map(({ id, name, does, people }) => ({
    id: ids.rosterTeam(id),
    name,
    ...(does === "" ? {} : { does }),
    sourceId: rosterSourceId,
    counts: [
      { sourceId: rosterSourceId, date: dayOf(confirmed?.at ?? ""), people },
    ],
    stakeholders: [],
  }));

/**
 * The roster's teams. Each one's size is its people, its roles their
 * titles counted (how many, never who), and its stakeholder its lead, as
 * their title.
 */
export const onboardingTeams = (facts: OnboardingFacts | null): Team[] => {
  if (facts === null) {
    return [];
  }
  const { view, rosterSavedAt, sentLinks } = facts;
  const roster = view.roster ?? { teams: [], people: [] };
  const rosterDay = rosterSavedAt === null ? null : dayOf(rosterSavedAt);
  const sentAt = new Map(
    sentLinks.map(({ person, sentAt: at }) => [person, at])
  );
  return roster.teams.map((team): Team => {
    const members = roster.people.filter(({ team: id }) => id === team.id);
    const titles = new Map<string, number>();
    for (const { title } of members) {
      if (title !== "") {
        titles.set(title, (titles.get(title) ?? 0) + 1);
      }
    }
    const lead = members.find(({ id }) => id === team.lead);
    const invitedAt = lead === undefined ? undefined : sentAt.get(lead.id);
    const stakeholders: Stakeholder[] =
      lead === undefined || rosterDay === null
        ? []
        : [
            {
              // A role, never the lead's name.
              role: roleOf(lead),
              sourceId: rosterSourceId,
              date: rosterDay,
              ...(invitedAt === undefined
                ? {}
                : { invitedAt: dayOf(invitedAt) }),
            },
          ];
    return {
      id: ids.rosterTeam(team.id),
      name: team.name,
      ...(team.does === "" ? {} : { does: team.does }),
      sourceId: rosterSourceId,
      counts:
        rosterDay === null
          ? []
          : [
              {
                sourceId: rosterSourceId,
                date: rosterDay,
                people: members.length,
                roles: [...titles].map(([name, people]) => ({
                  name,
                  people,
                })),
              },
            ],
      stakeholders,
    };
  });
};

/**
 * The vision page: the kickoff's vision, as every member reads it
 * (onboarding/kickoff-company.ts); empty, but for its teams, until the
 * kickoff is in. Its history is the new Brain's, as versions of the
 * kickoff's source.
 */
export const visionOf = (
  kickoff: CompanyKickoff | null,
  facts: OnboardingFacts | null
): Vision => ({
  // The kickoff's goals are "the goals for the next one to two years,
  // and why AI now"; its pain, "the work the sponsor already suspects
  // costs too much time", is why now.
  ambition: kickoff?.ambition ?? "",
  whyNow: kickoff?.whyNow ?? "",
  // The teams the interviews go to: every roster team taking part.
  inviteTeamIds: (facts?.view.roster?.teams ?? [])
    .filter(({ off }) => !off)
    .map(({ id }) => ids.rosterTeam(id)),
  // Nothing asks the board for a budget or who approves tools yet.
  budget: [],
  toolApproval: [],
  sourceId: kickoff === null ? "" : kickoffSourceId,
  // Nobody confirms a vision page yet.
  version: kickoff === null ? 0 : 1,
});

/** What starts the id of each team the kickoff names (`kickoffTeamsOf`). */
export const kickoffTeamIdPrefix = `${onboardingIdPrefix}kt-`;

/**
 * The teams the kickoff named, each with the size the sponsor gave it,
 * as every member reads them (onboarding/kickoff-company.ts). Each one's
 * id follows from its name alone, as people mean it (`teamNameKey`), so a
 * transcript brought in again that names it, in any case, keeps it, with
 * what an admin's records added for it.
 */
export const kickoffTeamsOf = async (
  kickoff: CompanyKickoff | null
): Promise<Team[]> => {
  if (kickoff === null) {
    return [];
  }
  const date = dayOf(kickoff.at);
  return await Promise.all(
    kickoff.teams.map(async ({ name, people }): Promise<Team> => ({
      id: await ownId("kt", teamNameKey(name)),
      name,
      sourceId: kickoffSourceId,
      counts:
        people === undefined
          ? []
          : [{ sourceId: kickoffSourceId, date, people }],
      stakeholders: [],
    }))
  );
};

/**
 * What the onboarding gives the brain now, that a record may name: its
 * sources, the kickoff once brought in and the staff list once saved, and
 * its teams: the roster's, by the ids the admin gave them, and the
 * kickoff's (`kickoffTeamsOf`).
 */
export const onboardingHeld = async (env: Env): Promise<OnboardingHeld> => {
  const store = onboardingStore(env);
  const [kickoff, view, rosterSavedAt] = await Promise.all([
    store.companyKickoff(),
    store.view(),
    store.rosterSavedAt(),
  ]);
  const rosterTeams = view.roster?.teams ?? [];
  const kickoffTeams = await kickoffTeamsOf(kickoff);
  return {
    sources: new Set([
      ...(kickoff === null ? [] : [kickoffSourceId]),
      ...(view.roster === null || rosterSavedAt === null
        ? []
        : [rosterSourceId]),
    ]),
    teams: new Set([
      ...rosterTeams.map(({ id }) => ids.rosterTeam(id)),
      ...kickoffTeams.map(({ id }) => id),
    ]),
  };
};

/**
 * The team claims standing now (onboarding/store.ts `standingClaims`) as
 * the page's statements, for every member (GRA-1748): each in its team,
 * citing the team's interviews, never who backs it. Its id starts with the
 * onboarding's prefix, which no record an admin adds may take, and by
 * which the page knows a team's claim (apps/web `isTeamClaim`).
 */
export const claimStatements = async (
  claims: readonly StandingClaim[]
): Promise<Statement[]> =>
  await Promise.all(
    claims.map(async ({ source, team, kind, text }) => ({
      id: `${onboardingIdPrefix}claim-${source}`,
      kind,
      text,
      sourceId: await intakeIds.interviews(team),
      teamIds: [intakeIds.team(team)],
      toolIds: [],
    }))
  );

/**
 * The company's opinions standing now (onboarding/store.ts
 * `standingOpinions`, GRA-1987) as the page's statements, for every
 * member: each of no team, citing the one source of them all
 * (`opinionsSource`), never who or how many back it. Its id starts with
 * the onboarding's prefix, so the page never quotes it as someone's words.
 */
export const opinionStatements = (
  opinions: readonly StandingOpinion[]
): Statement[] =>
  opinions.map(({ source, kind, text }) => ({
    id: `${companyOpinionIdPrefix}${source}`,
    kind,
    text,
    sourceId: companyOpinionsSourceId,
    teamIds: [],
    toolIds: [],
  }));

/**
 * The one source the company's opinions name on the page, while any
 * stands: no team, no count of anyone, and the day of the earliest one
 * standing, which a run of five people's changes put together, never one
 * person's moment. The page words its title in the reader's language.
 */
export const opinionsSource = (
  opinions: readonly StandingOpinion[]
): Source[] => {
  const [first] = opinions.map(({ at }) => at).toSorted();
  return first === undefined
    ? []
    : [
        {
          id: companyOpinionsSourceId,
          kind: "interview",
          title: "What people across the company say",
          date: first,
          step: 2,
        },
      ];
};

/**
 * The drawings standing now (onboarding/store.ts `standingDrawings`) as
 * the page's workflows, for every member (GRA-1748): each piece of work in
 * its team with its one drawing, the drawing its baseline, citing the
 * team's interviews; never who told what. Its id is the one the
 * onboarding gives the piece of work, so what names it keeps naming it
 * through every drawing.
 */
export const drawingWorkflows = (
  drawings: readonly StandingDrawing[]
): Workflow[] =>
  drawings.map(({ workflow, team, name, local, drawing, heard }) => {
    const { type: _type, workflowId: _workflow, ...value } = drawing;
    return {
      id: workflow,
      name,
      ...(local === undefined ? {} : { local }),
      teamId: intakeIds.team(team),
      status: "drawn",
      baseline: { steps: stepsOf(value) },
      // How old it is, by the week it rests on, never when it was drawn.
      drawings: [{ ...value, ...(heard === undefined ? {} : { heard }) }],
    };
  });
