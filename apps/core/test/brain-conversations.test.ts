import type { Workspace } from "@grasp-os/shared/brain";
import { inHistoryOrder } from "@grasp-os/shared/brain";
import type { BrainRecordInput } from "@grasp-os/shared/brain-records";
import { describe, expect, it } from "vite-plus/test";

import { mockIdp } from "./idp.ts";
import { signedInApi, unique } from "./sign-in.ts";

// The conversations an admin adds to the brain, as a member reads them
// (core's brain-conversations.ts), from its threat model: a member
// counting who talked in a team, about a tool or a piece of work by its
// sources, or by what names them; a conversation's id, title, day, who or
// how reaching them, or a stakeholder it gave; a link that leads nowhere;
// a conversation nothing names, added or taken out, showing as more than
// its statements; and conversations told from different sides read as
// one. An admin reads each as added, and how sure Grasp is of a piece of
// work rests on them as added (`brain.work`), each by the week it came in.

const idp = mockIdp();

/** A Monday, and a Wednesday of its week. */
const monday = "2026-10-12";
const day = "2026-10-14";

/** A team of its own for one test, and the list it was found in. */
const teamOf = (tag: string) => {
  const ids = { team: `payables-${tag}`, list: `list-${tag}` };
  const records: BrainRecordInput[] = [
    {
      type: "source",
      id: ids.list,
      kind: "import",
      title: "Teams",
      date: day,
      teamIds: [],
    },
    { type: "team", id: ids.team, name: `Payables ${tag}`, sourceId: ids.list },
    {
      type: "teamCount",
      id: `count-${tag}`,
      teamId: ids.team,
      sourceId: ids.list,
      date: day,
      people: 12,
      roles: [
        { name: "Clerk", people: 6 },
        { name: "Controller", people: 2 },
      ],
    },
  ];
  return { ids, records };
};

/** An employee's interview for `teams` (the first the one it was with), said on `date`. */
const conversation = (
  id: string,
  teams: string | string[],
  date: string,
  {
    who = "Clerk",
    step = 2,
    interviewee = "employee",
  }: {
    who?: string;
    step?: 2 | 3;
    interviewee?: "stakeholder" | "employee";
  } = {}
): BrainRecordInput => ({
  type: "source",
  id,
  kind: "interview",
  title: `Interview ${id}`,
  date,
  who,
  how: "7 people, live",
  step,
  interviewee,
  teamIds: typeof teams === "string" ? [teams] : teams,
});

/** A pool's id: a hash of what it pools by, never a conversation's. */
const poolId: unknown = expect.stringMatching(
  /^src\.conversations\.[0-9a-f]{32}$/u
);

/** The id of `ws`'s pool of `kind`, as `interviewee`, for `team`. */
const poolIn = (
  ws: Workspace,
  team: string,
  kind: "interview" | "chat",
  interviewee?: "stakeholder" | "employee"
): string =>
  ws.sources.find(
    (source) =>
      source.kind === kind &&
      source.interviewee === interviewee &&
      source.teamIds?.includes(team) === true
  )?.id ?? "";

/** A blocker `source` said about `candidate`. */
const said = (
  id: string,
  source: string,
  team: string,
  candidate: string
): BrainRecordInput => ({
  type: "statement",
  id,
  kind: "blocker",
  text: `Invoices wait (${id}).`,
  sourceId: source,
  teamIds: [team],
  toolIds: [],
  candidateId: candidate,
});

/** `role` as `team`'s stakeholder, from `source` on `date`. */
const holder = (
  team: string,
  source: string,
  date: string,
  role: string
): BrainRecordInput => ({
  type: "stakeholder",
  id: `holder-${role.toLowerCase().replaceAll(" ", "-")}-${team}`,
  teamId: team,
  sourceId: source,
  date,
  role,
});

/** Every source id `ws` names anywhere. */
const named = (ws: Workspace): string[] => [
  ...ws.tools.map(({ sourceId }) => sourceId),
  ...ws.statements.map(({ sourceId }) => sourceId),
  ...ws.gaps.map(({ sourceId }) => sourceId),
  ...ws.teams.flatMap(({ sourceId, counts, stakeholders }) => [
    sourceId,
    ...counts.map((count) => count.sourceId),
    ...stakeholders.map((stakeholder) => stakeholder.sourceId),
  ]),
];

/** `ws`'s sources speaking for `team`, and what names them. */
const ofTeam = (ws: Workspace, team: string) => ({
  sources: ws.sources.filter(({ teamIds }) => teamIds?.includes(team) === true),
  statements: ws.statements.filter(({ teamIds }) => teamIds.includes(team)),
  tools: ws.tools.filter(({ teamIds }) => teamIds.includes(team)),
  gaps: ws.gaps.filter(({ about }) => about.includes(team)),
  team: ws.teams.find(({ id }) => id === team),
});

/** `ws`'s one source of every interview taken out. */
const removedOf = (ws: Workspace): Workspace["sources"] =>
  ws.sources.filter(({ id }) => id === "src.conversations-removed.interview");

/** Goal `id` set as `title` in `source` on `date`. */
const setIn = (
  id: string,
  title: string,
  source: string,
  date: string
): BrainRecordInput => ({
  type: "goal",
  id,
  title,
  howWeNotice: "",
  sourceId: source,
  date,
});

/** Goal `id` worded again as `title` in `source` for `date`. */
const wordedAgain = (
  id: string,
  title: string,
  source: string,
  date: string
): BrainRecordInput => ({
  type: "goalVersion",
  id: `${id}-${title.toLowerCase().replaceAll(" ", "-")}`,
  goalId: id,
  title,
  howWeNotice: "",
  sourceId: source,
  date,
});

describe("the conversations an admin adds, as a member reads them", () => {
  it("are one source per team and kind, whoever was interviewed, which everything that named one names, each dated by its own week, and each as added for an admin", async () => {
    const [admin, member] = await Promise.all([
      signedInApi(idp, "admin"),
      signedInApi(idp, "user"),
    ]);
    const tag = unique();
    const { ids, records } = teamOf(tag);
    const talks = ["a", "b", "c"].map((each) => `talk-${each}-${tag}`);
    const lead = `lead-${tag}`;
    const chat = `chat-${tag}`;
    const manual = `manual-${tag}`;
    const candidate = `cand-${tag}`;
    await admin.api.brain.addRecords([
      ...records,
      ...talks.map((id, index) =>
        conversation(id, ids.team, `2026-10-${14 + index}`)
      ),
      {
        type: "source",
        id: lead,
        kind: "interview",
        title: "Interview with the head of payables",
        date: "2026-10-20",
        who: "Controller",
        how: "Live, 45 minutes",
        step: 2,
        interviewee: "stakeholder",
        teamIds: [ids.team],
      },
      {
        type: "source",
        id: chat,
        kind: "chat",
        title: "A chat about approvals",
        date: "2026-10-21",
        how: "Chat link",
        teamIds: [ids.team],
      },
      {
        type: "source",
        id: manual,
        kind: "document",
        title: "Payables manual",
        date: day,
        teamIds: [ids.team],
      },
      { type: "candidate", id: candidate, name: "Paying invoices" },
      ...talks.map((talk, index) =>
        said(`st-${index}-${tag}`, talk, ids.team, candidate)
      ),
      said(`st-stakeholder-${tag}`, lead, ids.team, candidate),
      said(`st-manual-${tag}`, manual, ids.team, candidate),
      {
        type: "tool",
        id: `tool-${tag}`,
        name: `Ledger ${tag}`,
        teamIds: [ids.team],
        sourceId: talks[1] ?? "",
      },
      {
        type: "stakeholder",
        id: `holder-${tag}`,
        teamId: ids.team,
        sourceId: lead,
        date: "2026-10-20",
        role: "Controller",
      },
      {
        type: "gap",
        id: `gap-${tag}`,
        question: "Who approves a late invoice?",
        owner: "Controller",
        sourceId: chat,
        about: [ids.team],
      },
    ]);

    const [asMember, asAdmin, thinking] = await Promise.all([
      member.api.brain.read(),
      admin.api.brain.read(),
      member.api.brain.thinking(),
    ]);
    const pools = {
      interviews: poolIn(asMember, ids.team, "interview", "employee"),
      chats: poolIn(asMember, ids.team, "chat"),
    };
    const team = ofTeam(asMember, ids.team);
    const adminTeam = ofTeam(asAdmin, ids.team);
    expect({
      distinct: new Set(Object.values(pools)).size,
      sources: team.sources,
      statements: team.statements.map(({ id, sourceId, date }) => ({
        id,
        sourceId,
        date,
      })),
      tools: team.tools.map(({ sourceId, date }) => ({ sourceId, date })),
      gaps: team.gaps.map(({ sourceId, date }) => ({ sourceId, date })),
      stakeholders: team.team?.stakeholders,
      stakeholdersToAdmin: adminTeam.team?.stakeholders,
      datesToAdmin: [
        ...adminTeam.statements,
        ...adminTeam.tools,
        ...adminTeam.gaps,
      ].flatMap(({ date }) => date ?? []),
    }).toStrictEqual({
      distinct: 2,
      sources: [
        // The stakeholder's interview too: no pool says it holds a
        // team's one stakeholder.
        {
          id: poolId,
          kind: "interview",
          title: `Interviews with Payables ${tag}`,
          date: monday,
          step: 2,
          interviewee: "employee",
          teamIds: [ids.team],
        },
        {
          id: poolId,
          kind: "chat",
          title: `Chats with Payables ${tag}`,
          date: "2026-10-19",
          teamIds: [ids.team],
        },
        // A document is no one's conversation: it shows as added.
        {
          id: manual,
          kind: "document",
          title: "Payables manual",
          date: day,
          teamIds: [ids.team],
          forgettable: true,
        },
      ],
      // Every approved statement still counts, each with its own id, and
      // the week its own conversation came in, not its pool's first: the
      // stakeholder's a week after the pool's.
      statements: [
        ...talks.map((_, index) => ({
          id: `st-${index}-${tag}`,
          sourceId: pools.interviews,
          date: monday,
        })),
        {
          id: `st-stakeholder-${tag}`,
          sourceId: pools.interviews,
          date: "2026-10-19",
        },
        { id: `st-manual-${tag}`, sourceId: manual, date: undefined },
      ],
      tools: [{ sourceId: pools.interviews, date: monday }],
      gaps: [{ sourceId: pools.chats, date: "2026-10-19" }],
      // The one head of payables interviewed, by role and day: an
      // admin's to read, never a member's.
      stakeholders: [],
      stakeholdersToAdmin: [
        { sourceId: lead, date: "2026-10-20", role: "Controller" },
      ],
      // An admin reads each by its source's own day.
      datesToAdmin: [],
    });
    // Nothing of one conversation, anywhere a member reads: its id, title or how.
    const read = JSON.stringify([asMember, thinking]);
    expect(
      [...talks, lead, chat, "Interview ", "7 people", "45 minutes"].filter(
        (each) => read.includes(each)
      )
    ).toStrictEqual([]);
    // Every link leads to a source the member reads.
    const sources = new Set(asMember.sources.map(({ id }) => id));
    expect(named(asMember).filter((id) => !sources.has(id))).toStrictEqual([]);
    expect(
      thinking.statements
        .filter(({ teamId }) => teamId === ids.team)
        .map(({ sourceId, who }) => ({ sourceId, who }))
    ).toStrictEqual([
      ...talks.map(() => ({ sourceId: pools.interviews, who: undefined })),
      { sourceId: pools.interviews, who: undefined },
      { sourceId: manual, who: undefined },
    ]);
    // An admin, who manages the brain's sources, reads each as added.
    expect(
      ofTeam(asAdmin, ids.team).sources.map(({ id, how }) => ({ id, how }))
    ).toStrictEqual([
      ...talks.map((id) => ({ id, how: "7 people, live" })),
      { id: lead, how: "Live, 45 minutes" },
      { id: chat, how: "Chat link" },
      { id: manual, how: undefined },
    ]);
  });

  it("date what a later conversation of a pool gave by its own week, also once a member answered its gap", async () => {
    const [admin, member] = await Promise.all([
      signedInApi(idp, "admin"),
      signedInApi(idp, "user"),
    ]);
    const tag = unique();
    const { ids, records } = teamOf(tag);
    const candidate = `cand-${tag}`;
    const first = `talk-first-${tag}`;
    const later = `talk-later-${tag}`;
    const gaps = { member: `gap-member-${tag}`, admin: `gap-admin-${tag}` };
    const gap = (id: string): BrainRecordInput => ({
      type: "gap",
      id,
      question: `Who approves a late invoice (${id})?`,
      owner: "Controller",
      sourceId: later,
      about: [ids.team],
    });
    await admin.api.brain.addRecords([
      ...records,
      { type: "candidate", id: candidate, name: "Paying invoices" },
      // Week 42 starts the pool; week 46 is the team's stakeholder, in
      // another step: the same pool all the same.
      conversation(first, ids.team, day),
      conversation(later, ids.team, "2026-11-12", {
        step: 3,
        interviewee: "stakeholder",
      }),
      said(`st-first-${tag}`, first, ids.team, candidate),
      said(`st-later-${tag}`, later, ids.team, candidate),
      gap(gaps.member),
      gap(gaps.admin),
    ]);
    const answered = await member.api.brain.answerGap(
      gaps.member,
      "The controller."
    );
    const answeredByAdmin = await admin.api.brain.answerGap(
      gaps.admin,
      "The controller."
    );
    const [asMember, asAdmin] = await Promise.all([
      member.api.brain.read(),
      admin.api.brain.read(),
    ]);
    const pool = poolIn(asMember, ids.team, "interview", "employee");
    const dated = (ws: Workspace) => ({
      statements: ws.statements
        .filter(({ id }) => id.endsWith(tag))
        .map(({ id, sourceId, date }) => ({ id, sourceId, date })),
      gaps: ws.gaps
        .filter(({ id }) => Object.values(gaps).includes(id))
        .map(({ sourceId, date, closedAt }) => ({
          sourceId,
          date,
          closed: closedAt !== undefined,
        })),
    });

    expect({
      pools: ofTeam(asMember, ids.team).sources.map(({ id, date }) => ({
        id,
        date,
      })),
      member: dated(asMember),
      answered: { sourceId: answered.sourceId, date: answered.date },
      admin: dated(asAdmin),
      answeredByAdmin: {
        sourceId: answeredByAdmin.sourceId,
        date: answeredByAdmin.date,
      },
    }).toStrictEqual({
      // One pool, dated by its first week.
      pools: [{ id: pool, date: monday }],
      member: {
        statements: [
          { id: `st-first-${tag}`, sourceId: pool, date: monday },
          { id: `st-later-${tag}`, sourceId: pool, date: "2026-11-09" },
        ],
        gaps: [
          { sourceId: pool, date: "2026-11-09", closed: true },
          { sourceId: pool, date: "2026-11-09", closed: true },
        ],
      },
      // As `brain.read` gives it them after.
      answered: { sourceId: pool, date: "2026-11-09" },
      // An admin reads each by its own source's day.
      admin: {
        statements: [
          { id: `st-first-${tag}`, sourceId: first, date: undefined },
          { id: `st-later-${tag}`, sourceId: later, date: undefined },
        ],
        gaps: [
          { sourceId: later, date: undefined, closed: true },
          { sourceId: later, date: undefined, closed: true },
        ],
      },
      answeredByAdmin: { sourceId: later, date: undefined },
    });
  });

  it("change for a member by no more than their statements as conversations are added or taken out", async () => {
    const [admin, member] = await Promise.all([
      signedInApi(idp, "admin"),
      signedInApi(idp, "user"),
    ]);
    const tag = unique();
    const { ids, records } = teamOf(tag);
    const candidate = `cand-${tag}`;
    const first = `talk-0-${tag}`;
    await admin.api.brain.addRecords([
      ...records,
      { type: "candidate", id: candidate, name: "Paying invoices" },
      conversation(first, ids.team, day),
      said(`st-0-${tag}`, first, ids.team, candidate),
    ]);
    const before = ofTeam(await member.api.brain.read(), ids.team);

    // More talk, saying nothing the brain keeps: the week before, later the
    // same week, the week after, and in another step.
    const hidden = [
      conversation(`talk-1-${tag}`, ids.team, "2026-10-07"),
      conversation(`talk-2-${tag}`, ids.team, "2026-10-16", {
        who: "Controller",
      }),
      conversation(`talk-3-${tag}`, ids.team, "2026-10-21"),
      conversation(`talk-4-${tag}`, ids.team, "2026-10-08", { step: 3 }),
    ];
    await admin.api.brain.addRecords(hidden);
    const withHidden = ofTeam(await member.api.brain.read(), ids.team);

    // Another says something: only its statement shows, in the same pool.
    const told = `talk-5-${tag}`;
    await admin.api.brain.addRecords([
      conversation(told, ids.team, "2026-10-22"),
      said(`st-5-${tag}`, told, ids.team, candidate),
    ]);
    const withTold = ofTeam(await member.api.brain.read(), ids.team);

    // The hidden ones are taken out, one at a time: nothing shows of it.
    const gone: Workspace[] = [];
    for (const { id } of hidden) {
      // oxlint-disable-next-line no-await-in-loop -- one after another, as an admin would
      await admin.api.brain.forget({ source: id });
      // oxlint-disable-next-line no-await-in-loop -- each read after its own
      gone.push(await member.api.brain.read());
    }

    expect({
      withHidden,
      withTold: {
        ...withTold,
        statements: withTold.statements.map(({ id, sourceId }) => ({
          id,
          sourceId,
        })),
      },
      gone: gone.map((ws) => ofTeam(ws, ids.team)),
      removed: gone.map((ws) => removedOf(ws).length),
    }).toStrictEqual({
      withHidden: before,
      withTold: {
        ...before,
        statements: [
          { id: `st-0-${tag}`, sourceId: before.sources[0]?.id },
          { id: `st-5-${tag}`, sourceId: before.sources[0]?.id },
        ],
      },
      gone: hidden.map(() => withTold),
      removed: hidden.map(() => 0),
    });
    expect(before.sources.map(({ date }) => date)).toStrictEqual([monday]);
  });

  it("leave how sure Grasp is of a piece of work, and the roles it names, to the conversations as added, each dated by its own week", async () => {
    const [admin, member] = await Promise.all([
      signedInApi(idp, "admin"),
      signedInApi(idp, "user"),
    ]);
    const tag = unique();
    const { ids, records } = teamOf(tag);
    const candidate = `cand-${tag}`;
    const talks = Array.from(
      { length: 5 },
      (_, index) => `talk-${index}-${tag}`
    );
    // The first in week 42, the rest a week or two later.
    const days = [day, "2026-10-21", "2026-10-22", "2026-10-28", "2026-10-29"];
    const told = (index: number): BrainRecordInput[] => {
      const talk = talks[index] ?? "";
      return [
        conversation(talk, ids.team, days[index] ?? day, {
          who: index === 1 ? "Controller" : "Clerk",
        }),
        said(`st-${index}-${tag}`, talk, ids.team, candidate),
      ];
    };
    await admin.api.brain.addRecords([
      ...records,
      { type: "candidate", id: candidate, name: "Paying invoices" },
      ...[0, 1, 2, 3].flatMap(told),
      // Earlier still, saying nothing the brain keeps.
      conversation(`talk-hidden-${tag}`, ids.team, "2026-10-01"),
    ]);
    const four = await member.api.brain.work(candidate);
    const fourRead = ofTeam(await member.api.brain.read(), ids.team).sources;
    await admin.api.brain.addRecords(told(4));
    const [five, fiveToAdmin] = await Promise.all([
      member.api.brain.work(candidate),
      admin.api.brain.work(candidate),
    ]);
    const fiveRead = ofTeam(await member.api.brain.read(), ids.team).sources;

    expect({
      four: {
        confidence: four.confidence,
        by: four.sentences.map(({ by }) => by),
        weeks: four.sentences.map(({ week }) => week),
      },
      five: {
        confidence: five.confidence,
        by: five.sentences.map(({ by }) => by),
        weeks: five.sentences.map(({ week }) => week),
      },
      weeksToAdmin: fiveToAdmin.sentences.map(({ week }) => week),
      // The brain page reads one pool all along, dated by its first week.
      pools: [fourRead, fiveRead].map((read) => read.map(({ date }) => date)),
    }).toStrictEqual({
      four: {
        confidence: "waiting",
        by: [null, null, null, null],
        // Each the ISO week it came in, never a day, as an admin reads it.
        weeks: ["2026-W42", "2026-W43", "2026-W43", "2026-W44"],
      },
      five: {
        confidence: "heard",
        by: [
          { team: `Payables ${tag}`, role: "Clerk" },
          // Two controllers: the team alone.
          { team: `Payables ${tag}`, role: null },
          { team: `Payables ${tag}`, role: "Clerk" },
          { team: `Payables ${tag}`, role: "Clerk" },
          { team: `Payables ${tag}`, role: "Clerk" },
        ],
        weeks: ["2026-W42", "2026-W43", "2026-W43", "2026-W44", "2026-W44"],
      },
      // An admin, who manages the sources, reads each one's week.
      weeksToAdmin: [
        "2026-W42",
        "2026-W43",
        "2026-W43",
        "2026-W44",
        "2026-W44",
      ],
      pools: [[monday], [monday]],
    });
  });

  it("date what a conversation gave by its week, ordering that week by its Monday with every other value on its own day, so the newest still counts", async () => {
    const [admin, member] = await Promise.all([
      signedInApi(idp, "admin"),
      signedInApi(idp, "user"),
    ]);
    const tag = unique();
    const { ids, records } = teamOf(tag);
    const talks = { early: `talk-early-${tag}`, late: `talk-late-${tag}` };
    const manual = `manual-${tag}`;
    const goals = {
      told: `goal-told-${tag}`,
      written: `goal-written-${tag}`,
      backdated: `goal-backdated-${tag}`,
      earlier: `goal-earlier-${tag}`,
    };
    /** A count of the team from `source`, with its clerks. */
    const count = (
      source: string,
      date: string,
      people: number,
      clerks: number
    ): BrainRecordInput => ({
      type: "teamCount",
      id: `count-${people}-${tag}`,
      teamId: ids.team,
      sourceId: source,
      date,
      people,
      roles: [{ name: "Clerk", people: clerks }],
    });
    /** The goal `id`, set in the manual on the list's day. */
    const goal = (id: string): BrainRecordInput => ({
      type: "goal",
      id,
      title: `Pay on time ${id}`,
      howWeNotice: "",
      sourceId: manual,
      date: day,
    });
    await admin.api.brain.addRecords([
      ...records,
      conversation(talks.early, ids.team, "2026-10-13"),
      conversation(talks.late, ids.team, "2026-10-27"),
      {
        type: "source",
        id: manual,
        kind: "document",
        title: "Payables manual",
        date: day,
        who: "Clerk",
        teamIds: [ids.team],
      },
      // Week 41: no conversation in it.
      count(manual, "2026-10-07", 11, 6),
      // Week 42: the list's count on Wednesday (`teamOf`), one told on
      // Tuesday, added after it, and the manual's on Friday.
      count(talks.early, "2026-10-13", 10, 6),
      count(manual, "2026-10-16", 13, 5),
      // Week 44: one day, the manual's count first, then one told.
      count(manual, "2026-10-27", 14, 2),
      count(talks.late, "2026-10-27", 15, 6),
      goal(goals.told),
      {
        type: "goalVersion",
        id: `goal-told-again-${tag}`,
        goalId: goals.told,
        title: "Pay within a week",
        howWeNotice: "",
        sourceId: talks.early,
        date: "2026-10-15",
      },
      goal(goals.written),
      // Worded again in an interview for a day the week before it was
      // set: where it was set stays first.
      goal(goals.backdated),
      {
        type: "goalVersion",
        id: `goal-backdated-again-${tag}`,
        goalId: goals.backdated,
        title: "Pay within a week",
        howWeNotice: "",
        sourceId: talks.early,
        date: "2026-10-07",
      },
      // Worded again in an interview for the day before it was set, that
      // week: where it was set stays first, and keeps its day, the newer.
      goal(goals.earlier),
      {
        type: "goalVersion",
        id: `goal-earlier-again-${tag}`,
        goalId: goals.earlier,
        title: "Pay within a week",
        howWeNotice: "",
        sourceId: talks.early,
        date: "2026-10-13",
      },
    ]);

    const [asMember, asAdmin] = await Promise.all([
      member.api.brain.read(),
      admin.api.brain.read(),
    ]);
    const pool = poolIn(asMember, ids.team, "interview", "employee");
    const read = (ws: Workspace) => {
      const counts = ofTeam(ws, ids.team).team?.counts ?? [];
      const versions = Object.values(goals).map(
        (id) => ws.goals.find((each) => each.id === id)?.versions ?? []
      );
      return {
        counts: counts.map(({ sourceId, date, week, people }) => ({
          sourceId,
          date,
          week,
          people,
        })),
        // What a reader of a history reads, oldest first (history.ts,
        // `speakerOf`): the same for a member as an admin.
        inOrder: inHistoryOrder(counts).map(({ people }) => people),
        goals: versions.map((each) =>
          each.map(({ sourceId, date, week }) => ({ sourceId, date, week }))
        ),
        goalsInOrder: versions.map((each) =>
          inHistoryOrder(each).map(({ title }) => title)
        ),
        // Who wrote the manual, as the role floor reads the newest count.
        manualBy: ws.sources.find(({ id }) => id === manual)?.who,
      };
    };
    const inOrder = [11, 10, 12, 13, 14, 15];
    const goalsInOrder = [
      [`Pay on time ${goals.told}`, "Pay within a week"],
      [`Pay on time ${goals.written}`],
      ["Pay within a week", `Pay on time ${goals.backdated}`],
      ["Pay within a week", `Pay on time ${goals.earlier}`],
    ];
    expect({ member: read(asMember), admin: read(asAdmin) }).toStrictEqual({
      member: {
        counts: [
          { sourceId: manual, date: "2026-10-07", week: undefined, people: 11 },
          // Week 42, ordered by its Monday in the order of their days:
          // Tuesday's told one as of Monday, the list and the manual on
          // their own days.
          { sourceId: pool, date: monday, week: monday, people: 10 },
          { sourceId: ids.list, date: day, week: monday, people: 12 },
          {
            sourceId: manual,
            date: "2026-10-16",
            week: monday,
            people: 13,
          },
          // One day, as added: the manual's on its day, then the told
          // one as of Monday, still the newest.
          {
            sourceId: manual,
            date: "2026-10-27",
            week: "2026-10-26",
            people: 14,
          },
          {
            sourceId: pool,
            date: "2026-10-26",
            week: "2026-10-26",
            people: 15,
          },
        ],
        inOrder,
        goals: [
          [
            { sourceId: manual, date: day, week: monday },
            { sourceId: pool, date: monday, week: monday },
          ],
          // No conversation in it: as it came in.
          [{ sourceId: manual, date: day, week: undefined }],
          // Where it was set stays first: the told one is in another week.
          [
            { sourceId: manual, date: day, week: undefined },
            { sourceId: pool, date: "2026-10-05", week: "2026-10-05" },
          ],
          // Of one week, in the order of their days.
          [
            { sourceId: pool, date: monday, week: monday },
            { sourceId: manual, date: day, week: monday },
          ],
        ],
        goalsInOrder,
        manualBy: "Clerk",
      },
      admin: {
        counts: [
          { sourceId: manual, date: "2026-10-07", week: undefined, people: 11 },
          {
            sourceId: talks.early,
            date: "2026-10-13",
            week: undefined,
            people: 10,
          },
          { sourceId: ids.list, date: day, week: undefined, people: 12 },
          {
            sourceId: manual,
            date: "2026-10-16",
            week: undefined,
            people: 13,
          },
          {
            sourceId: manual,
            date: "2026-10-27",
            week: undefined,
            people: 14,
          },
          {
            sourceId: talks.late,
            date: "2026-10-27",
            week: undefined,
            people: 15,
          },
        ],
        inOrder,
        goals: [
          [
            { sourceId: manual, date: day, week: undefined },
            { sourceId: talks.early, date: "2026-10-15", week: undefined },
          ],
          [{ sourceId: manual, date: day, week: undefined }],
          [
            { sourceId: manual, date: day, week: undefined },
            { sourceId: talks.early, date: "2026-10-07", week: undefined },
          ],
          [
            { sourceId: manual, date: day, week: undefined },
            { sourceId: talks.early, date: "2026-10-13", week: undefined },
          ],
        ],
        goalsInOrder,
        manualBy: "Clerk",
      },
    });
  });

  it("keep a goal's wordings for a member in the order their days gave them, however they came in", async () => {
    const [admin, member] = await Promise.all([
      signedInApi(idp, "admin"),
      signedInApi(idp, "user"),
    ]);
    const tag = unique();
    const { ids, records } = teamOf(tag);
    const talk = `talk-${tag}`;
    const manuals = [`manual-1-${tag}`, `manual-2-${tag}`];
    const goals = {
      toldFirst: `goal-told-first-${tag}`,
      twiceBackdated: `goal-twice-${tag}`,
      weekBefore: `goal-week-before-${tag}`,
      dayBefore: `goal-day-before-${tag}`,
    };
    await admin.api.brain.addRecords([
      ...records,
      conversation(talk, ids.team, "2026-10-15"),
      ...manuals.map((id): BrainRecordInput => ({
        type: "source",
        id,
        kind: "document",
        title: "Payables manual",
        date: "2026-10-13",
        teamIds: [ids.team],
      })),
      // Set in Thursday's interview, then worded as it was on Tuesday.
      setIn(goals.toldFirst, "Current wording", talk, "2026-10-15"),
      wordedAgain(
        goals.toldFirst,
        "Old wording",
        manuals[0] ?? "",
        "2026-10-13"
      ),
      // Set on Wednesday, worded as it was on Tuesday, then in Thursday's
      // interview.
      setIn(goals.twiceBackdated, "Middle wording", manuals[0] ?? "", day),
      wordedAgain(
        goals.twiceBackdated,
        "Oldest wording",
        manuals[1] ?? "",
        "2026-10-13"
      ),
      wordedAgain(goals.twiceBackdated, "Newest wording", talk, "2026-10-15"),
      // Told for the week before it was set, and for the day before.
      setIn(goals.weekBefore, "Set wording", manuals[0] ?? "", day),
      wordedAgain(goals.weekBefore, "Told wording", talk, "2026-10-07"),
      setIn(goals.dayBefore, "Set wording", manuals[0] ?? "", day),
      wordedAgain(goals.dayBefore, "Told wording", talk, "2026-10-13"),
    ]);

    const [asMember, asAdmin] = await Promise.all([
      member.api.brain.read(),
      admin.api.brain.read(),
    ]);
    const pool = poolIn(asMember, ids.team, "interview", "employee");
    /** Each goal's wordings, and what the web reads of them (history.ts `changes`). */
    const read = (ws: Workspace) =>
      Object.values(goals).map((id) => {
        const versions =
          ws.goals.find((goal) => goal.id === id)?.versions ?? [];
        const ordered = inHistoryOrder(versions);
        return {
          versions: versions.map(({ title, sourceId, date, week }) => ({
            title,
            sourceId,
            date,
            week,
          })),
          first: ordered[0]?.title,
          before: ordered.at(-2)?.title,
          now: ordered.at(-1)?.title,
        };
      });
    const [memberReads, adminReads] = [read(asMember), read(asAdmin)];
    const told = (reads: typeof memberReads) =>
      reads.map(({ first, before, now }) => ({ first, before, now }));
    expect({
      // What the web reads of each: the same for a member as an admin.
      read: told(memberReads),
      sameForAdmin: told(adminReads),
      versions: memberReads.map(({ versions }) => versions),
    }).toStrictEqual({
      read: [
        { first: "Old wording", before: "Old wording", now: "Current wording" },
        {
          first: "Oldest wording",
          before: "Middle wording",
          now: "Newest wording",
        },
        { first: "Told wording", before: "Told wording", now: "Set wording" },
        { first: "Told wording", before: "Told wording", now: "Set wording" },
      ],
      sameForAdmin: [
        { first: "Old wording", before: "Old wording", now: "Current wording" },
        {
          first: "Oldest wording",
          before: "Middle wording",
          now: "Newest wording",
        },
        { first: "Told wording", before: "Told wording", now: "Set wording" },
        { first: "Told wording", before: "Told wording", now: "Set wording" },
      ],
      versions: [
        // Of one week: in the order of their days, in the places they
        // held, ordered by its Monday; only the told one says no day.
        [
          {
            title: "Old wording",
            sourceId: manuals[0],
            date: "2026-10-13",
            week: monday,
          },
          {
            title: "Current wording",
            sourceId: pool,
            date: monday,
            week: monday,
          },
        ],
        [
          {
            title: "Oldest wording",
            sourceId: manuals[1],
            date: "2026-10-13",
            week: monday,
          },
          {
            title: "Middle wording",
            sourceId: manuals[0],
            date: day,
            week: monday,
          },
          {
            title: "Newest wording",
            sourceId: pool,
            date: monday,
            week: monday,
          },
        ],
        // Where it was set stays first, on its day: the told one is in
        // the week before.
        [
          {
            title: "Set wording",
            sourceId: manuals[0],
            date: day,
            week: undefined,
          },
          {
            title: "Told wording",
            sourceId: pool,
            date: "2026-10-05",
            week: "2026-10-05",
          },
        ],
        [
          {
            title: "Told wording",
            sourceId: pool,
            date: monday,
            week: monday,
          },
          {
            title: "Set wording",
            sourceId: manuals[0],
            date: day,
            week: monday,
          },
        ],
      ],
    });
  });

  it("name who wrote a document for a member by the same count as for an admin, in a week a conversation counted the team too", async () => {
    const [admin, member] = await Promise.all([
      signedInApi(idp, "admin"),
      signedInApi(idp, "user"),
    ]);
    /** Monday's document by a clerk, then Wednesday's interview, each with its count, added in `order`. */
    const told = async (order: "interview first" | "document first") => {
      const tag = unique();
      const ids = {
        list: `list-${tag}`,
        team: `payables-${tag}`,
        talk: `talk-${tag}`,
        manual: `manual-${tag}`,
        candidate: `cand-${tag}`,
      };
      const count = (
        source: string,
        date: string,
        clerks: number
      ): BrainRecordInput => ({
        type: "teamCount",
        id: `count-${clerks}-${tag}`,
        teamId: ids.team,
        sourceId: source,
        date,
        people: 12,
        roles: [{ name: "Clerk", people: clerks }],
      });
      // Five tell the work, so who said it may be named (`brain.work`).
      const talks = Array.from(
        { length: 5 },
        (_, index) => `${ids.talk}-${index}`
      );
      const interview: BrainRecordInput[] = [
        ...talks.flatMap((talk, index) => [
          conversation(talk, ids.team, day),
          said(`st-${index}-${tag}`, talk, ids.team, ids.candidate),
        ]),
        // Six clerks by Wednesday's interview: the newest count.
        count(talks[0] ?? "", day, 6),
      ];
      const document: BrainRecordInput[] = [
        {
          type: "source",
          id: ids.manual,
          kind: "document",
          title: "Payables manual",
          date: monday,
          who: "Clerk",
          teamIds: [ids.team],
        },
        count(ids.manual, monday, 4),
        said(`st-${tag}`, ids.manual, ids.team, ids.candidate),
      ];
      await admin.api.brain.addRecords([
        {
          type: "source",
          id: ids.list,
          kind: "import",
          title: "Teams",
          date: monday,
          teamIds: [],
        },
        {
          type: "team",
          id: ids.team,
          name: `Payables ${tag}`,
          sourceId: ids.list,
        },
        { type: "candidate", id: ids.candidate, name: "Paying invoices" },
        ...(order === "interview first"
          ? [...interview, ...document]
          : [...document, ...interview]),
      ]);
      const [asMember, asAdmin, thinking, thinkingToAdmin, work] =
        await Promise.all([
          member.api.brain.read(),
          admin.api.brain.read(),
          member.api.brain.thinking(),
          admin.api.brain.thinking(),
          member.api.brain.work(ids.candidate),
        ]);
      const by = (ws: Workspace) =>
        ws.sources.find(({ id }) => id === ids.manual)?.who;
      const thought = (ground: typeof thinking) =>
        ground.statements.find(({ id }) => id === `st-${tag}`)?.who;
      return {
        member: by(asMember),
        admin: by(asAdmin),
        thinking: thought(thinking),
        thinkingToAdmin: thought(thinkingToAdmin),
        work: work.sentences.find(({ id }) => id === `st-${tag}`)?.by?.role,
      };
    };
    const clerk = {
      member: "Clerk",
      admin: "Clerk",
      thinking: "Clerk",
      thinkingToAdmin: "Clerk",
      work: "Clerk",
    };
    expect({
      interviewFirst: await told("interview first"),
      documentFirst: await told("document first"),
    }).toStrictEqual({ interviewFirst: clerk, documentFirst: clerk });
  });

  it("show a member no stakeholder older than one a conversation gave, and those named after it", async () => {
    const [admin, member] = await Promise.all([
      signedInApi(idp, "admin"),
      signedInApi(idp, "user"),
    ]);
    const tag = unique();
    const told = teamOf(`told-${tag}`);
    const renamed = teamOf(`renamed-${tag}`);
    const manual = `manual-${tag}`;
    const lead = `lead-${tag}`;
    await admin.api.brain.addRecords([
      ...told.records,
      ...renamed.records,
      {
        type: "source",
        id: manual,
        kind: "document",
        title: "Payables manual",
        date: "2026-10-13",
        teamIds: [told.ids.team, renamed.ids.team],
      },
      {
        type: "source",
        id: lead,
        kind: "interview",
        title: "Interview with the lead",
        date: "2026-10-20",
        step: 2,
        interviewee: "stakeholder",
        teamIds: [told.ids.team, renamed.ids.team],
      },
      // The manual named a Controller; an interview named another since.
      holder(told.ids.team, manual, "2026-10-13", "Controller"),
      holder(told.ids.team, lead, "2026-10-20", "Head of payables"),
      // So too, and the manual named a role later still.
      holder(renamed.ids.team, manual, "2026-10-13", "Controller"),
      holder(renamed.ids.team, lead, "2026-10-20", "Head of payables"),
      holder(renamed.ids.team, manual, "2026-10-22", "Payables lead"),
    ]);

    const [asMember, asAdmin] = await Promise.all([
      member.api.brain.read(),
      admin.api.brain.read(),
    ]);
    const read = (ws: Workspace) =>
      [told, renamed].map(({ ids }) =>
        ofTeam(ws, ids.team).team?.stakeholders.map(
          ({ sourceId, date, role }) => ({ sourceId, date, role })
        )
      );
    expect({ member: read(asMember), admin: read(asAdmin) }).toStrictEqual({
      member: [
        // The Controller is no longer who is interviewed: none is shown.
        [],
        // Only what came after the interview's.
        [{ sourceId: manual, date: "2026-10-22", role: "Payables lead" }],
      ],
      admin: [
        [
          { sourceId: manual, date: "2026-10-13", role: "Controller" },
          { sourceId: lead, date: "2026-10-20", role: "Head of payables" },
        ],
        [
          { sourceId: manual, date: "2026-10-13", role: "Controller" },
          { sourceId: lead, date: "2026-10-20", role: "Head of payables" },
          { sourceId: manual, date: "2026-10-22", role: "Payables lead" },
        ],
      ],
    });
  });

  it("keep apart conversations told from different sides, and one told twice from the same side together", async () => {
    const [admin, member] = await Promise.all([
      signedInApi(idp, "admin"),
      signedInApi(idp, "user"),
    ]);
    const tag = unique();
    const list = `list-${tag}`;
    const zeta = `zeta-${tag}`;
    const alpha = `alpha-${tag}`;
    const candidate = `cand-${tag}`;
    // Told by Zeta, by Alpha, and by Zeta again with Zeta named twice.
    const talks = {
      zeta: { id: `talk-z-${tag}`, teams: [zeta, alpha] },
      alpha: { id: `talk-a-${tag}`, teams: [alpha, zeta] },
      again: { id: `talk-zz-${tag}`, teams: [zeta, zeta, alpha] },
    };
    await admin.api.brain.addRecords([
      {
        type: "source",
        id: list,
        kind: "import",
        title: "Teams",
        date: day,
        teamIds: [],
      },
      { type: "team", id: zeta, name: `Zeta ${tag}`, sourceId: list },
      { type: "team", id: alpha, name: `Alpha ${tag}`, sourceId: list },
      { type: "candidate", id: candidate, name: "Handing invoices over" },
      ...Object.values(talks).flatMap(({ id, teams }): BrainRecordInput[] => [
        conversation(id, teams, day),
        {
          type: "statement",
          id: `st-${id}`,
          kind: "handover",
          text: `Invoices go over (${id}).`,
          sourceId: id,
          teamIds: [zeta, alpha],
          toolIds: [],
          candidateId: candidate,
        },
      ]),
    ]);
    const [asMember, thinking, thinkingToAdmin] = await Promise.all([
      member.api.brain.read(),
      member.api.brain.thinking(),
      admin.api.brain.thinking(),
    ]);
    const mine = (id: string) =>
      asMember.statements.find((statement) => statement.id === `st-${id}`)
        ?.sourceId;
    const toldBy = (ground: typeof thinking) =>
      Object.values(talks).map(
        ({ id }) =>
          ground.statements.find((statement) => statement.id === `st-${id}`)
            ?.teamId
      );

    expect({
      pools: asMember.sources
        .filter(({ teamIds }) => teamIds?.includes(zeta) === true)
        .map(({ id, title, teamIds }) => ({ id, title, teamIds })),
      samePool: mine(talks.zeta.id) === mine(talks.again.id),
      apart: mine(talks.zeta.id) === mine(talks.alpha.id),
      toldBy: toldBy(thinking),
      toldByToAdmin: toldBy(thinkingToAdmin),
    }).toStrictEqual({
      pools: [
        {
          id: poolId,
          title: `Interviews with Zeta ${tag}`,
          teamIds: [zeta, alpha],
        },
        {
          id: poolId,
          title: `Interviews with Alpha ${tag}`,
          teamIds: [alpha, zeta],
        },
      ],
      samePool: true,
      apart: false,
      // Each told from the side it was told from, for every reader.
      toldBy: [zeta, alpha, zeta],
      toldByToAdmin: [zeta, alpha, zeta],
    });
  });

  it("pool a team's conversations as one, whatever other teams each names, titled by its own team alone", async () => {
    const [admin, member] = await Promise.all([
      signedInApi(idp, "admin"),
      signedInApi(idp, "user"),
    ]);
    const tag = unique();
    const { ids, records } = teamOf(tag);
    const [legal, hr] = [`zlegal-${tag}`, `hr-${tag}`];
    const candidate = `cand-${tag}`;
    // Told by Payables alone, naming Legal too, and naming HR too: added
    // in neither the order of their days nor of the teams they name.
    const talks = [
      { id: `talk-legal-${tag}`, teams: [ids.team, legal], date: "2026-10-21" },
      { id: `talk-own-${tag}`, teams: [ids.team], date: day },
      { id: `talk-hr-${tag}`, teams: [ids.team, hr], date: "2026-10-15" },
    ];
    await admin.api.brain.addRecords([
      ...records,
      { type: "team", id: legal, name: `Legal ${tag}`, sourceId: ids.list },
      { type: "team", id: hr, name: `HR ${tag}`, sourceId: ids.list },
      { type: "candidate", id: candidate, name: "Paying invoices" },
      ...talks.flatMap(({ id, teams, date }, index) => [
        conversation(id, teams, date),
        said(`st-${index}-${tag}`, id, ids.team, candidate),
      ]),
      {
        type: "gap",
        id: `gap-${tag}`,
        question: "Who approves a late invoice?",
        owner: "Controller",
        sourceId: talks[2]?.id ?? "",
        about: [ids.team],
      },
    ]);
    const [asMember, asAdmin] = await Promise.all([
      member.api.brain.read(),
      admin.api.brain.read(),
    ]);
    const team = ofTeam(asMember, ids.team);
    expect({
      sources: team.sources,
      statements: team.statements.map(({ sourceId, date }) => ({
        pool: sourceId === team.sources[0]?.id,
        date,
      })),
      gaps: team.gaps.map(({ sourceId, date }) => ({
        pool: sourceId === team.sources[0]?.id,
        date,
      })),
      toAdmin: ofTeam(asAdmin, ids.team).sources.map(({ id, teamIds }) => ({
        id,
        teamIds,
      })),
    }).toStrictEqual({
      sources: [
        {
          id: poolId,
          kind: "interview",
          title: `Interviews with Payables ${tag}`,
          date: monday,
          step: 2,
          interviewee: "employee",
          teamIds: [ids.team, hr, legal],
        },
      ],
      // Each dated by its own conversation's week.
      statements: [
        { pool: true, date: "2026-10-19" },
        { pool: true, date: monday },
        { pool: true, date: monday },
      ],
      gaps: [{ pool: true, date: monday }],
      toAdmin: talks.map(({ id, teams }) => ({ id, teamIds: teams })),
    });
  });

  it("pool the board's interviews apart as the board's, every other interview as a team's, and a chat as a chat whoever it names", async () => {
    const [admin, member] = await Promise.all([
      signedInApi(idp, "admin"),
      signedInApi(idp, "user"),
    ]);
    const tag = unique();
    const { ids, records } = teamOf(tag);
    const candidate = `cand-${tag}`;
    const talk = (
      id: string,
      kind: "interview" | "chat",
      date: string,
      fields: {
        step?: 1 | 2;
        interviewee?: "stakeholder" | "employee";
        teamIds?: string[];
      }
    ): BrainRecordInput => ({
      type: "source",
      id,
      kind,
      title: `Talk ${id}`,
      date,
      who: "Controller",
      teamIds: [ids.team],
      ...fields,
    });
    const board = [`board-a-${tag}`, `board-b-${tag}`];
    const team = [`emp-${tag}`, `lead-${tag}`, `unsaid-${tag}`];
    const chat = `chat-${tag}`;
    // The board's, speaking for no team: its pool names none.
    const teamless = `board-none-${tag}`;
    await admin.api.brain.addRecords([
      ...records,
      { type: "candidate", id: candidate, name: "Paying invoices" },
      talk(teamless, "interview", day, { step: 1, teamIds: [] }),
      said(`st-none-${tag}`, teamless, ids.team, candidate),
      // The board, in step 1, in weeks 42 and 41.
      talk(board[0] ?? "", "interview", day, { step: 1 }),
      talk(board[1] ?? "", "interview", "2026-10-07", { step: 1 }),
      // A team's: an employee, a stakeholder in step 1 and one that names
      // no interviewee outside step 1, which is no sign of the board.
      talk(team[0] ?? "", "interview", "2026-10-15", {
        step: 2,
        interviewee: "employee",
      }),
      talk(team[1] ?? "", "interview", "2026-10-20", {
        step: 1,
        interviewee: "stakeholder",
      }),
      talk(team[2] ?? "", "interview", "2026-10-21", { step: 2 }),
      talk(chat, "chat", "2026-10-22", { interviewee: "employee" }),
      ...[...board, ...team, chat].map((source, index) =>
        said(`st-${index}-${tag}`, source, ids.team, candidate)
      ),
    ]);
    const [asMember, asAdmin] = await Promise.all([
      member.api.brain.read(),
      admin.api.brain.read(),
    ]);
    const { sources, statements } = ofTeam(asMember, ids.team);
    const poolOf = (statement: string) =>
      asMember.sources.find(
        ({ id }) =>
          id === statements.find((each) => each.id === statement)?.sourceId
      );
    expect({
      sources,
      // Which of them each conversation's statement names.
      pools: statements
        .filter(({ id }) => id !== `st-none-${tag}`)
        .map(({ sourceId }) => sources.findIndex(({ id }) => id === sourceId)),
      teamless: poolOf(`st-none-${tag}`)?.title,
    }).toStrictEqual({
      sources: [
        // Dated by its own first week, not the team's interviews'.
        {
          id: poolId,
          kind: "interview",
          title: `Interviews with Payables ${tag}`,
          date: "2026-10-05",
          step: 1,
          teamIds: [ids.team],
        },
        {
          id: poolId,
          kind: "interview",
          title: `Interviews with Payables ${tag}`,
          date: monday,
          step: 2,
          interviewee: "employee",
          teamIds: [ids.team],
        },
        {
          id: poolId,
          kind: "chat",
          title: `Chats with Payables ${tag}`,
          date: "2026-10-19",
          teamIds: [ids.team],
        },
      ],
      pools: [0, 0, 1, 1, 1, 2],
      teamless: "Board interviews",
    });
    // An admin reads each as added.
    expect(
      ofTeam(asAdmin, ids.team).sources.map(({ id, step, interviewee }) => ({
        id,
        step,
        interviewee,
      }))
    ).toStrictEqual([
      { id: board[0], step: 1, interviewee: undefined },
      { id: board[1], step: 1, interviewee: undefined },
      { id: team[0], step: 2, interviewee: "employee" },
      { id: team[1], step: 1, interviewee: "stakeholder" },
      { id: team[2], step: 2, interviewee: undefined },
      { id: chat, step: undefined, interviewee: "employee" },
    ]);
  });
});
