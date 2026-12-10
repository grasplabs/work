import type { Workspace } from "@grasp-os/shared/brain";
import type { BrainRecordInput } from "@grasp-os/shared/brain-records";
import type { WorkKnowledge } from "@grasp-os/shared/work-knowledge";
import { describe, expect, it } from "vite-plus/test";

import { mockIdp } from "./idp.ts";
import { teamsMade } from "./members-teams.ts";
import { drawingHeld } from "./onboarding-drawings.ts";
import { outcome, signedInApi, unique } from "./sign-in.ts";

// A piece of work's Knowledge tab (brain-work.ts), from its threat model
// (packages/shared/src/work-knowledge.ts): a sentence never carries a
// quote, a name or a day, only the brain's own words and the week; a role
// is named only where five or more of its team hold it, and only once
// the work is heard (a drawing of it stands, or five or more conversations
// told of it); how sure Grasp is says enough
// or not yet, never how many; and what the brain lets go of is gone from
// the tab with it. Asking for more voices is the company's admins'.
// `brain.read` and `brain.thinking` tie an admin's statement to its source
// and team only from the fifth conversation, for an admin as for a member,
// and say how far each piece of work and team is known by the same rule,
// the same for both (brain-known.ts).

const idp = mockIdp();

const day = "2026-10-14";
/** 14 October 2026 is a Wednesday of ISO week 42. */
const week = "2026-W42";

/** Records an admin adds, ids made unique for this test. */
const recordsOf = (
  ids: {
    team: string;
    sources: string[];
    candidate: string;
    statements: string[];
  },
  roles: { name: string; people: number }[],
  told: { role: string; text: string }[]
): BrainRecordInput[] => [
  // Where the team was first found: a list of the company's teams.
  {
    type: "source",
    id: `${ids.team}-list`,
    kind: "import",
    title: "Teams",
    date: day,
    teamIds: [],
  },
  {
    type: "team",
    id: ids.team,
    name: "Accounts payable",
    sourceId: `${ids.team}-list`,
  },
  {
    type: "teamCount",
    id: `count-${unique()}`,
    teamId: ids.team,
    sourceId: `${ids.team}-list`,
    date: day,
    people: 12,
    roles,
  },
  ...ids.sources.slice(0, told.length).map((id, index): BrainRecordInput => ({
    type: "source",
    id,
    kind: "interview",
    title: `Interview ${index}`,
    date: day,
    who: told[index]?.role ?? "Clerk",
    how: "Live, 45 minutes",
    interviewee: "employee",
    teamIds: [ids.team],
  })),
  { type: "candidate", id: ids.candidate, name: "Paying invoices" },
  ...told.map(({ text }, index): BrainRecordInput => ({
    type: "statement",
    id: ids.statements[index] ?? "",
    kind: "blocker",
    text,
    sourceId: ids.sources[index] ?? "",
    teamIds: [ids.team],
    toolIds: [],
    candidateId: ids.candidate,
  })),
];

/** `count` new ids with `prefix`. */
const idsOf = (prefix: string, count: number): string[] =>
  Array.from({ length: count }, () => `${prefix}-${unique()}`);

/** Every date in `value`, written as a day. */
const daysIn = (value: unknown): string[] =>
  JSON.stringify(value).match(/\d{4}-\d{2}-\d{2}/gu) ?? [];

/** A drawing of the piece of work `workflow`, as the onboarding draws one, in which `decides` says who decides. */
const drawingOf = (workflow: string, decides: string, date: string) => ({
  type: "workflowVersion",
  id: `onb-wv-${unique()}`,
  workflowId: workflow,
  sourceId: "onb-src-0123456789abcdef0123456789abcdef",
  date,
  state: "saturating",
  starts: "An invoice arrives by email.",
  steps: [
    {
      text: "Check the invoice against the order.",
      who: "",
      tool: "",
      minutes: null,
      documented: true,
    },
  ],
  waits: [],
  differently: [],
  decides,
  own: "",
  ai: "",
  right: "",
  ask: "",
  next: "",
  term: null,
  differs: null,
  volumes: [],
  takes: null,
  wrong: null,
  open: [],
});

/** A new piece of work's id, as the onboarding makes one. */
const workflowId = (): string => `onb-wf-${unique()}`;

describe("a piece of work's knowledge", () => {
  it("tells only the brain's own sentences and their week, and names who only once five or more told it, by a role five or more hold", async () => {
    const [admin, member] = await Promise.all([
      signedInApi(idp, "admin"),
      signedInApi(idp, "user"),
    ]);
    const told = [
      {
        role: "Clerk",
        text: "Invoices wait for approval when the manager is away.",
      },
      { role: "Controller", text: "Approvals get lost in email." },
      { role: "Clerk", text: "Supplier numbers are typed in by hand." },
      { role: "Clerk", text: "Credit notes are matched by hand." },
    ];
    const ids = {
      team: `ap-${unique()}`,
      sources: idsOf("src", 5),
      candidate: `cand-${unique()}`,
      statements: idsOf("st", 5),
    };
    const roles = [
      { name: "Clerk", people: 6 },
      // Two hold it: naming it would point at them.
      { name: "Controller", people: 2 },
    ];
    // Four people told about the work.
    await admin.api.brain.addRecords(recordsOf(ids, roles, told));

    const four = await member.api.brain.work(ids.candidate);
    expect({
      sentences: four.sentences.map(({ text, restsOn, week: at, by }) => ({
        text,
        restsOn,
        week: at,
        by,
      })),
      confidence: four.confidence,
      canAskMore: four.canAskMore,
    }).toStrictEqual({
      sentences: told.map(({ text }) => ({
        text,
        restsOn: "said",
        week,
        by: null,
      })),
      confidence: "waiting",
      // Asking for more voices is the admins'.
      canAskMore: false,
    });
    // Never a day, a source's title or how it was told.
    const said = JSON.stringify(four);
    expect({
      days: daysIn(four),
      titles: said.includes("Interview "),
      how: said.includes("45 minutes"),
    }).toStrictEqual({ days: [], titles: false, how: false });

    // A fifth tells it: who said each shows, by a role five or more hold.
    await admin.api.brain.addRecords([
      {
        type: "source",
        id: ids.sources[4] ?? "",
        kind: "interview",
        title: "Interview 4",
        date: day,
        who: "Clerk",
        teamIds: [ids.team],
      },
      {
        type: "statement",
        id: ids.statements[4] ?? "",
        kind: "wish",
        text: "Would like approvals in one place.",
        sourceId: ids.sources[4] ?? "",
        teamIds: [ids.team],
        toolIds: [],
        candidateId: ids.candidate,
      },
    ]);
    const five = await member.api.brain.work(ids.candidate);
    expect({
      by: five.sentences.map(({ by }) => by),
      confidence: five.confidence,
    }).toStrictEqual({
      by: [
        { team: "Accounts payable", role: "Clerk" },
        // Two controllers: the team alone.
        { team: "Accounts payable", role: null },
        { team: "Accounts payable", role: "Clerk" },
        { team: "Accounts payable", role: "Clerk" },
        { team: "Accounts payable", role: "Clerk" },
      ],
      confidence: "heard",
    });
    // How sure, never how many.
    expect(JSON.stringify(five)).not.toMatch(/"(?:people|tellers|count)"/u);
  });

  it("tells a drawn piece of work as its newest drawing does, and lets go of what a drawing drawn again no longer says", async () => {
    const member = await signedInApi(idp, "user");
    const workflow = workflowId();
    // The onboarding holds it, as its intake noted it (GRA-1748).
    const held = { workflow, team: "unknown", name: "Paying invoices" };
    await drawingHeld({
      ...held,
      drawing: drawingOf(
        workflow,
        "The controller decides above the limit.",
        day
      ),
    });
    const first = await member.api.brain.work(workflow);
    expect({
      sentences: first.sentences.map(({ about, text, restsOn, week: at }) => ({
        about,
        text,
        restsOn,
        week: at,
      })),
      confidence: first.confidence,
    }).toStrictEqual({
      sentences: [
        {
          about: "today",
          text: "An invoice arrives by email.",
          restsOn: "said",
          week,
        },
        {
          about: "today",
          text: "Check the invoice against the order.",
          restsOn: "written",
          week,
        },
        {
          about: "rule",
          text: "The controller decides above the limit.",
          restsOn: "said",
          week,
        },
      ],
      confidence: "heard",
    });
    // Drawn again once someone was erased: nobody decides. It stands, so
    // it is heard, however few told it (GRA-1987).
    await drawingHeld({
      ...held,
      drawing: drawingOf(workflow, "", "2026-10-21"),
    });
    const again = await member.api.brain.work(workflow);
    expect({
      decides: again.sentences.some(({ about }) => about === "rule"),
      weeks: [...new Set(again.sentences.map(({ week: at }) => at))],
      confidence: again.confidence,
    }).toStrictEqual({
      decides: false,
      weeks: ["2026-W43"],
      confidence: "heard",
    });
  });

  it("ties an admin's statement to its source and team in the brain's reads only from the fifth conversation, the same for an admin and a member", async () => {
    const [admin, member] = await Promise.all([
      signedInApi(idp, "admin"),
      signedInApi(idp, "user"),
    ]);
    const told = [
      { role: "Clerk", text: "Invoices wait for approval." },
      { role: "Clerk", text: "Approvals get lost in email." },
      { role: "Clerk", text: "Supplier numbers are typed in by hand." },
      { role: "Clerk", text: "Credit notes are matched by hand." },
    ];
    const ids = {
      team: `ap-${unique()}`,
      sources: idsOf("src", 5),
      candidate: `cand-${unique()}`,
      statements: idsOf("st", 5),
    };
    await admin.api.brain.addRecords(
      recordsOf(ids, [{ name: "Clerk", people: 6 }], told)
    );
    /** What `read` says of this test's work, team and statements. */
    const ours = (read: Workspace) => ({
      statements: read.statements.filter(({ id }) =>
        ids.statements.includes(id)
      ),
      work: read.known.work[ids.candidate],
      team: read.known.teams[ids.team],
    });
    /** What a picture of a chat's thinking may draw of this test's statements. */
    const pictured = async (api: typeof member.api) => {
      const { statements } = await api.brain.thinking();
      return statements.filter(({ id }) => ids.statements.includes(id));
    };
    /** How far a picture of a chat's thinking says this test's team is known. */
    const picturedTeam = async (api: typeof member.api) => {
      const { teams } = await api.brain.thinking();
      return teams.find(({ id }) => id === ids.team)?.known;
    };

    // Four conversations: what each rests on and its week alone.
    const four = {
      admin: ours(await admin.api.brain.read()),
      member: ours(await member.api.brain.read()),
      pictured: [
        ...(await pictured(admin.api)),
        ...(await pictured(member.api)),
      ],
      picturedTeam: [
        await picturedTeam(admin.api),
        await picturedTeam(member.api),
      ],
    };
    const below = {
      statements: told.map(({ text }, index) => ({
        id: ids.statements[index],
        kind: "blocker",
        text,
        restsOn: "said",
        week,
        teamIds: [],
        toolIds: [],
        candidateId: ids.candidate,
      })),
      work: "waiting",
      team: "waiting",
    };
    expect(four).toStrictEqual({
      admin: below,
      member: below,
      pictured: [],
      picturedTeam: ["waiting", "waiting"],
    });
    // The sources stay listed, as the company's records: only the tie goes.
    const { sources } = await member.api.brain.read();
    expect(sources.filter(({ id }) => ids.sources.includes(id))).toHaveLength(
      4
    );

    // A fifth conversation: each tied to its source and its team, for
    // everyone, and the work and its team heard.
    await admin.api.brain.addRecords([
      {
        type: "source",
        id: ids.sources[4] ?? "",
        kind: "interview",
        title: "Interview 4",
        date: day,
        who: "Clerk",
        teamIds: [ids.team],
      },
      {
        type: "statement",
        id: ids.statements[4] ?? "",
        kind: "wish",
        text: "Would like approvals in one place.",
        sourceId: ids.sources[4] ?? "",
        teamIds: [ids.team],
        toolIds: [],
        candidateId: ids.candidate,
      },
    ]);
    const five = {
      admin: ours(await admin.api.brain.read()),
      member: ours(await member.api.brain.read()),
      picturedTeam: [
        await picturedTeam(admin.api),
        await picturedTeam(member.api),
      ],
    };
    const above = {
      statements: [...told, { text: "Would like approvals in one place." }].map(
        ({ text }, index) => ({
          id: ids.statements[index],
          kind: index === 4 ? "wish" : "blocker",
          text,
          restsOn: "said",
          week,
          sourceId: ids.sources[index],
          teamIds: [ids.team],
          toolIds: [],
          candidateId: ids.candidate,
        })
      ),
      work: "heard",
      team: "heard",
    };
    expect(five).toStrictEqual({
      admin: above,
      member: above,
      picturedTeam: ["heard", "heard"],
    });
    const drawn = await pictured(member.api);
    expect({
      member: drawn.map(({ id, sourceId, teamId }) => ({
        id,
        sourceId,
        teamId,
      })),
      admin: await pictured(admin.api),
    }).toStrictEqual({
      member: ids.statements.map((id, index) => ({
        id,
        sourceId: ids.sources[index],
        teamId: ids.team,
      })),
      admin: drawn,
    });
  });

  it("says how far each piece of work and team is known, heard by a drawing or by five conversations, the same for every reader and never how many", async () => {
    const [admin, member] = await Promise.all([
      signedInApi(idp, "admin"),
      signedInApi(idp, "user"),
    ]);
    // Ops has a piece of its work drawn; Legal has none.
    await admin.api.onboarding.confirmRoster(
      await teamsMade({
        teams: [
          { id: "ops", name: "Ops", lead: null },
          { id: "legal", name: "Legal", lead: null },
        ],
        people: [
          { id: "olu", name: "Olu", team: "ops", title: "Planner" },
          { id: "lin", name: "Lin", team: "legal", title: "Counsel" },
        ],
      })
    );
    const workflow = workflowId();
    await drawingHeld({
      workflow,
      team: "ops",
      name: "Planning shifts",
      drawing: drawingOf(workflow, "", day),
    });
    // A piece of work four conversations told, of a team of the records.
    const ids = {
      team: `ap-${unique()}`,
      sources: idsOf("src", 4),
      candidate: `cand-${unique()}`,
      statements: idsOf("st", 4),
    };
    await admin.api.brain.addRecords(
      recordsOf(
        ids,
        [],
        ids.statements.map(() => ({ role: "Clerk", text: "It waits." }))
      )
    );
    const [asAdmin, asMember] = await Promise.all([
      admin.api.brain.read(),
      member.api.brain.read(),
    ]);
    /** What `read` says of this test's work and teams. */
    const states = (read: Workspace) => ({
      drawn: read.known.work[workflow],
      told: read.known.work[ids.candidate],
      ops: read.known.teams.ops,
      legal: read.known.teams.legal,
      records: read.known.teams[ids.team],
    });
    const expected = {
      drawn: "heard",
      told: "waiting",
      ops: "heard",
      legal: "waiting",
      records: "waiting",
    };
    expect({
      admin: states(asAdmin),
      member: states(asMember),
      // Every team both read, read the same.
      same: asMember.teams.every(
        ({ id }) => asMember.known.teams[id] === asAdmin.known.teams[id]
      ),
      // Heard or not yet, never how many.
      words: [
        ...new Set(
          [asAdmin, asMember].flatMap(({ known }) => [
            ...Object.values(known.work),
            ...Object.values(known.teams),
          ])
        ),
      ].toSorted(),
    }).toStrictEqual({
      admin: expected,
      member: expected,
      same: true,
      words: ["heard", "waiting"],
    });
  });

  it("asks for more voices only for the company's admins, and only about a piece of work the onboarding has", async () => {
    const [admin, member] = await Promise.all([
      signedInApi(idp, "admin"),
      signedInApi(idp, "user"),
    ]);
    const candidate = `cand-${unique()}`;
    await admin.api.brain.addRecords([
      { type: "candidate", id: candidate, name: "Closing the month" },
    ]);
    const asAdmin: WorkKnowledge = await admin.api.brain.work(candidate);
    expect(asAdmin.canAskMore).toBeTruthy();
    await expect(
      outcome(member.api.brain.askMorePeople(candidate))
    ).resolves.toBe("role.forbidden");
    // A piece of work the brain was given, not one the onboarding draws.
    await expect(
      outcome(admin.api.brain.askMorePeople(candidate))
    ).resolves.toBe("brain.work_not_found");
    await expect(
      outcome(member.api.brain.work(`cand-${unique()}`))
    ).resolves.toBe("brain.work_not_found");
  });
});
