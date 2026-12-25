import type { BrainRecordInput } from "@grasp-os/shared/brain-records";
import type { WorkKnowledge } from "@grasp-os/shared/work-knowledge";
import { env } from "cloudflare:workers";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";

import { BrainRpc } from "../src/brain/rpc.ts";
import { mockIdp } from "./idp.ts";
import { drawingHeld } from "./onboarding-drawings.ts";
import { outcome, signedInApi, unique } from "./sign-in.ts";

// A piece of work's Knowledge tab (brain/work-rpc.ts), from its threat model
// (packages/shared/src/work-knowledge.ts): a sentence never carries a
// quote, a name or a day, only the brain's own words and the week; a role
// is named only where five or more of its team hold it, and only once
// the work is heard (a drawing of it stands, or five or more conversations
// told of it); how sure Grasp is says enough
// or not yet, never how many; and what the brain lets go of is gone from
// the tab with it. Asking for more voices is the company's admins'.
// Whether what it rests on is old goes by its newest week alone, never a
// day, and never by reading it.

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

/** Writes a record as the onboarding gives the brain one. */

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

  it("names who said a statement in their own source's team, never in a team the statement names first, by that team's newest count", async () => {
    const [admin, member] = await Promise.all([
      signedInApi(idp, "admin"),
      signedInApi(idp, "user"),
    ]);
    const list = `list-${unique()}`;
    const payable = `ap-${unique()}`;
    const receivable = `ar-${unique()}`;
    const candidate = `cand-${unique()}`;
    const sources = idsOf("src", 5);
    /** A count of `team`'s clerks on `date`. */
    const clerks = (
      team: string,
      date: string,
      people: number
    ): BrainRecordInput => ({
      type: "teamCount",
      id: `count-${unique()}`,
      teamId: team,
      sourceId: list,
      date,
      people: 12,
      roles: [{ name: "Clerk", people }],
    });
    /** A clerk of `team` (none: no team) who said `text`, naming `about`. */
    const told = (
      index: number,
      team: string | null,
      about: string[],
      text: string
    ): BrainRecordInput[] => [
      {
        type: "source",
        id: sources[index] ?? "",
        kind: "interview",
        title: `Interview ${index}`,
        date: day,
        who: "Clerk",
        teamIds: team === null ? [] : [team],
      },
      {
        type: "statement",
        id: `st-${unique()}`,
        kind: "blocker",
        text,
        sourceId: sources[index] ?? "",
        teamIds: about,
        toolIds: [],
        candidateId: candidate,
      },
    ];
    await admin.api.brain.addRecords([
      {
        type: "source",
        id: list,
        kind: "import",
        title: "Teams",
        date: day,
        teamIds: [],
      },
      { type: "team", id: payable, name: "Accounts payable", sourceId: list },
      {
        type: "team",
        id: receivable,
        name: "Accounts receivable",
        sourceId: list,
      },
      // Four clerks in payables: naming one would point at them. Five in
      // receivables.
      clerks(payable, day, 4),
      clerks(receivable, day, 5),
      { type: "candidate", id: candidate, name: "Matching payments" },
      // A receivables clerk, about payables first.
      ...told(0, receivable, [payable, receivable], "Payables send late."),
      // A payables clerk, about receivables first.
      ...told(1, payable, [receivable, payable], "Receivables ask twice."),
      // A clerk of no known team, about receivables.
      ...told(2, null, [receivable], "Remittances come as PDFs."),
      ...told(3, receivable, [payable], "Payables batch on Fridays."),
    ]);
    const by = async () => {
      const known = await member.api.brain.work(candidate);
      return known.sentences.map(({ text, by: who }) => [text, who]);
    };
    // Four conversations: no one is named yet.
    const four = await by();

    await admin.api.brain.addRecords(
      told(4, receivable, [payable], "Payables never say why.")
    );
    const five = await by();

    // An older count, added later, says less: the newest still counts.
    await admin.api.brain.addRecords([clerks(receivable, "2026-10-01", 9)]);
    const older = await by();

    // A newer count: four clerks in receivables now.
    await admin.api.brain.addRecords([clerks(receivable, "2026-10-21", 4)]);
    const newer = await by();

    const receivables = { team: "Accounts receivable", role: "Clerk" };
    const payables = { team: "Accounts payable", role: null };
    const heard = [
      ["Payables send late.", receivables],
      ["Receivables ask twice.", payables],
      ["Remittances come as PDFs.", null],
      ["Payables batch on Fridays.", receivables],
      ["Payables never say why.", receivables],
    ];
    expect({ four, five, older, newer }).toStrictEqual({
      four: heard.slice(0, 4).map(([text]) => [text, null]),
      five: heard,
      older: heard,
      newer: heard.map(([text, who]) => [
        text,
        who === receivables ? { ...receivables, role: null } : who,
      ]),
    });
  });

  it("tells a drawn piece of work as its newest drawing does, and lets go of what a drawing drawn again no longer says", async () => {
    const member = await signedInApi(idp, "user");
    const workflow = `onb-wf-${unique().replaceAll("-", "").slice(0, 32)}`;
    const drawing = (decides: string, date: string) => ({
      type: "workflowVersion",
      id: `onb-wv-${unique().replaceAll("-", "").slice(0, 32)}`,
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
    // The onboarding holds it, as its intake noted it (GRA-1748).
    const held = { workflow, team: "unknown", name: "Paying invoices" };
    await drawingHeld({
      ...held,
      drawing: drawing("The controller decides above the limit.", day),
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
    await drawingHeld({ ...held, drawing: drawing("", "2026-10-21") });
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
    expect({
      // The onboarding can't put it before anyone: never offered.
      canAskMore: asAdmin.canAskMore,
      // Nothing it rests on has a day: not old, not known.
      freshness: asAdmin.freshness,
    }).toStrictEqual({ canAskMore: false, freshness: "unknown" });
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

  it("is told without asking which systems the company connected", async () => {
    const admin = await signedInApi(idp, "admin");
    const person = await admin.api.whoami();
    const candidate = `cand-${unique()}`;
    await admin.api.brain.addRecords([
      { type: "candidate", id: candidate, name: "Closing the month" },
    ]);
    const connect = new Proxy(env.CONNECT, {
      get: (target, name): unknown => {
        if (name === "listConnections") {
          throw new Error("Connections were read");
        }
        return Reflect.get(target, name);
      },
    });
    const brain = new BrainRpc(
      { ...env, CONNECT: connect },
      async () => await Promise.resolve(person)
    );

    await expect(brain.work(candidate)).resolves.toMatchObject({
      name: "Closing the month",
    });
  });

  it("says what it rests on is old once its newest week ended more than 180 days ago, never offers to ask about it where the onboarding can't, and stays as sure and as old however often it is read", async () => {
    // Week 2026-W25 runs Monday 15 to Sunday 21 June 2026: old from 19
    // December, 180 days after it ends.
    const oldFrom = Date.parse("2026-12-19T00:00:00Z");
    vi.useFakeTimers({
      toFake: ["Date"],
      // Within a session's twelve hours of the reads below.
      now: oldFrom - 3_600_000,
      shouldAdvanceTime: true,
    });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const [admin, member] = await Promise.all([
      signedInApi(idp, "admin"),
      signedInApi(idp, "user"),
    ]);
    const told = ["Mon", "Tue", "Wed", "Thu", "Fri"].map((when) => ({
      role: "Clerk",
      text: `Invoices pile up by ${when}.`,
    }));
    const ids = {
      team: `ap-${unique()}`,
      sources: idsOf("src", 6),
      candidate: `cand-${unique()}`,
      statements: idsOf("st", 6),
    };
    // Five conversations told it, each on a day of week 2026-W25, Monday
    // through Friday.
    await admin.api.brain.addRecords(
      recordsOf(ids, [{ name: "Clerk", people: 6 }], told).map((record) =>
        record.type === "source" && record.kind === "interview"
          ? {
              ...record,
              date: `2026-06-${15 + ids.sources.indexOf(record.id)}`,
            }
          : record
      )
    );
    const read = async () => {
      const [asAdmin, asMember] = await Promise.all([
        admin.api.brain.work(ids.candidate),
        member.api.brain.work(ids.candidate),
      ]);
      return {
        freshness: [asAdmin.freshness, asMember.freshness],
        confidence: [asAdmin.confidence, asMember.confidence],
        canAskMore: [asAdmin.canAskMore, asMember.canAskMore],
        days: [...daysIn(asAdmin), ...daysIn(asMember)],
      };
    };

    // A minute before: Monday 15 June is more than 180 days ago, but its
    // week isn't, every day of it.
    vi.setSystemTime(oldFrom - 60_000);
    const recent = await read();
    vi.setSystemTime(oldFrom);
    const old = await read();
    const readAgain = await read();
    expect({ recent, old, readAgain }).toStrictEqual({
      recent: {
        freshness: ["recent", "recent"],
        confidence: ["heard", "heard"],
        // Heard, and not old: nothing to ask.
        canAskMore: [false, false],
        days: [],
      },
      old: {
        freshness: ["old", "old"],
        confidence: ["heard", "heard"],
        // A piece of work the brain was given, not one the onboarding
        // holds: nobody could put it before a newcomer, so it is never
        // offered, old or not.
        canAskMore: [false, false],
        days: [],
      },
      readAgain: {
        freshness: ["old", "old"],
        confidence: ["heard", "heard"],
        canAskMore: [false, false],
        days: [],
      },
    });
    await expect(
      outcome(member.api.brain.askMorePeople(ids.candidate))
    ).resolves.toBe("role.forbidden");

    // Someone tells it again, in December: it rests on that.
    await admin.api.brain.addRecords([
      {
        type: "source",
        id: ids.sources[5] ?? "",
        kind: "interview",
        title: "Interview 5",
        date: "2026-12-14",
        who: "Clerk",
        teamIds: [ids.team],
      },
      {
        type: "statement",
        id: ids.statements[5] ?? "",
        kind: "blocker",
        text: "Invoices still pile up.",
        sourceId: ids.sources[5] ?? "",
        teamIds: [ids.team],
        toolIds: [],
        candidateId: ids.candidate,
      },
    ]);
    await expect(read()).resolves.toStrictEqual({
      freshness: ["recent", "recent"],
      confidence: ["heard", "heard"],
      canAskMore: [false, false],
      days: [],
    });
  });
});
