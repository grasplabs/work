import type { Workspace } from "@grasp-os/shared/brain";
import type { BrainRecordInput } from "@grasp-os/shared/brain-records";
import { describe, expect, it } from "vite-plus/test";

import { mockIdp } from "./idp.ts";
import { signedInApi, unique } from "./sign-in.ts";

// The conversations an admin adds to the brain, as a member reads them
// (core's brain-conversations.ts), from its threat model: a member
// counting who talked in a team, about a tool or a piece of work by its
// sources, or by what names them; a conversation's id, title, day, who or
// how reaching them; a link that leads nowhere; and a conversation added
// or taken out showing as more than its statements. An admin reads each
// as added, and how sure Grasp is of a piece of work rests on them as
// added (`brain.work`).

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

/** An employee's interview for `team`, said on `date`. */
const conversation = (
  id: string,
  team: string,
  date: string,
  who = "Clerk"
): BrainRecordInput => ({
  type: "source",
  id,
  kind: "interview",
  title: `Interview ${id}`,
  date,
  who,
  how: "7 people, live",
  step: 2,
  interviewee: "employee",
  teamIds: [team],
});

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

describe("the conversations an admin adds, as a member reads them", () => {
  it("are one source per team and kind of interviewee, which everything that named one names, and each as added for an admin", async () => {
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
      employees: `src.conversations.interview.employee.2.${ids.team}`,
      lead: `src.conversations.interview.stakeholder.2.${ids.team}`,
      chats: `src.conversations.chat.none.none.${ids.team}`,
    };
    const team = ofTeam(asMember, ids.team);
    expect({
      sources: team.sources,
      statements: team.statements.map(({ id, sourceId }) => ({
        id,
        sourceId,
      })),
      tools: team.tools.map(({ sourceId }) => sourceId),
      gaps: team.gaps.map(({ sourceId }) => sourceId),
      stakeholders: team.team?.stakeholders,
    }).toStrictEqual({
      sources: [
        {
          id: pools.employees,
          kind: "interview",
          title: `Interviews with Payables ${tag}`,
          date: monday,
          step: 2,
          interviewee: "employee",
          teamIds: [ids.team],
        },
        {
          id: pools.lead,
          kind: "interview",
          title: `Stakeholder interviews with Payables ${tag}`,
          date: "2026-10-19",
          step: 2,
          interviewee: "stakeholder",
          teamIds: [ids.team],
        },
        {
          id: pools.chats,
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
      // Every approved statement still counts, each with its own id.
      statements: [
        ...talks.map((_, index) => ({
          id: `st-${index}-${tag}`,
          sourceId: pools.employees,
        })),
        { id: `st-stakeholder-${tag}`, sourceId: pools.lead },
        { id: `st-manual-${tag}`, sourceId: manual },
      ],
      tools: [pools.employees],
      gaps: [pools.chats],
      stakeholders: [
        { sourceId: pools.lead, date: "2026-10-20", role: "Controller" },
      ],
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
      ...talks.map(() => ({ sourceId: pools.employees, who: undefined })),
      { sourceId: pools.lead, who: undefined },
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

    // Two more talk, later the same week and the week after, saying nothing the brain keeps.
    const hidden = [`talk-1-${tag}`, `talk-2-${tag}`];
    await admin.api.brain.addRecords([
      conversation(hidden[0] ?? "", ids.team, "2026-10-16", "Controller"),
      conversation(hidden[1] ?? "", ids.team, "2026-10-21"),
    ]);
    const withHidden = ofTeam(await member.api.brain.read(), ids.team);

    // A fourth says something: only its statement shows, in the same pool.
    const fourth = `talk-3-${tag}`;
    await admin.api.brain.addRecords([
      conversation(fourth, ids.team, "2026-10-22"),
      said(`st-3-${tag}`, fourth, ids.team, candidate),
    ]);
    const withFourth = ofTeam(await member.api.brain.read(), ids.team);

    // The hidden ones are taken out: still one pool of them, all of them.
    await admin.api.brain.forget({ source: hidden[1] ?? "" });
    const oneGone = await member.api.brain.read();
    await admin.api.brain.forget({ source: hidden[0] ?? "" });
    const bothGone = await member.api.brain.read();

    expect({
      withHidden,
      withFourth: {
        ...withFourth,
        statements: withFourth.statements.map(({ id, sourceId }) => ({
          id,
          sourceId,
        })),
      },
      oneGone: ofTeam(oneGone, ids.team),
      bothGone: ofTeam(bothGone, ids.team),
      removedOnce: removedOf(oneGone).length,
      removedStaysOne: removedOf(bothGone).length,
    }).toStrictEqual({
      withHidden: before,
      withFourth: {
        ...before,
        statements: [
          {
            id: `st-0-${tag}`,
            sourceId: before.sources[0]?.id,
          },
          { id: `st-3-${tag}`, sourceId: before.sources[0]?.id },
        ],
      },
      oneGone: withFourth,
      bothGone: withFourth,
      removedOnce: 1,
      removedStaysOne: 1,
    });
  });

  it("leave how sure Grasp is of a piece of work, and the roles it names, to the conversations as added", async () => {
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
    const told = (index: number): BrainRecordInput[] => {
      const talk = talks[index] ?? "";
      return [
        conversation(talk, ids.team, day, index === 1 ? "Controller" : "Clerk"),
        said(`st-${index}-${tag}`, talk, ids.team, candidate),
      ];
    };
    await admin.api.brain.addRecords([
      ...records,
      { type: "candidate", id: candidate, name: "Paying invoices" },
      ...[0, 1, 2, 3].flatMap(told),
    ]);
    const four = await member.api.brain.work(candidate);
    const fourRead = ofTeam(await member.api.brain.read(), ids.team).sources;
    await admin.api.brain.addRecords(told(4));
    const five = await member.api.brain.work(candidate);
    const fiveRead = ofTeam(await member.api.brain.read(), ids.team).sources;

    expect({
      four: {
        confidence: four.confidence,
        by: four.sentences.map(({ by }) => by),
      },
      five: {
        confidence: five.confidence,
        by: five.sentences.map(({ by }) => by),
      },
      // The brain page reads one pool all along.
      pools: [fourRead.length, fiveRead.length],
    }).toStrictEqual({
      four: { confidence: "waiting", by: [null, null, null, null] },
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
      },
      pools: [1, 1],
    });
  });
});
