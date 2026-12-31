import type { BrainTools } from "@grasp-os/shared/brain";
import type { BrainRecordInput } from "@grasp-os/shared/brain-records";
import { visionFields } from "@grasp-os/shared/kickoff";
import type { VisionField } from "@grasp-os/shared/kickoff";
import type { RosterInput } from "@grasp-os/shared/onboarding";
import { env } from "cloudflare:workers";
import { zipSync } from "fflate";
import {
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vite-plus/test";

import { mondayOf } from "../src/onboarding/rules.ts";
import { onboardingStore } from "../src/onboarding/store-stub.ts";
import { adminKickoff } from "./admin-kickoff.ts";
import { mockIdp } from "./idp.ts";
import { holdAlarm } from "./interview-link.ts";
import { appConnection } from "./mail-connection.ts";
import { teamsMade } from "./members-teams.ts";
import { fakeProvider } from "./model-provider.ts";
import { interviewed } from "./onboarding-state.ts";
import { signedInApi, unique } from "./sign-in.ts";
import { connectDb } from "./test-env.ts";

// The company brain's workspace (`brain.read`, brain/workspace.ts), assembled
// from what core holds: the onboarding (the kickoff, who works where)
// and the connections. Each is put in here as the product puts it in:
// staff bring in the kickoff, the admin gives the roster. The model
// provider behind connect is the outside system, a fake. What can go wrong,
// tried here: a team counted twice when two sources name it; the
// onboarding, which only admins see, reaching anyone else, beyond the
// kickoff's vision and teams, which every member reads; a replaced
// transcript's vision and teams still read; an interview
// shown before the admin's progress counts it, an employee's shown at
// all, or anything said in one reaching the brain; a tool counted twice
// when two documents, or a document and a brain record, name it; a
// hidden entry's connection lost; an empty
// deployment failing to give the brain anything to build from.

const idp = mockIdp();

/** A pool of conversations' id (brain/conversations.ts): a hash, never a conversation's. */
const poolId: unknown = expect.stringMatching(
  /^src\.conversations\.[0-9a-f]{32}$/u
);

const today = (): string => new Date().toISOString().slice(0, 10);

/** Grasp's first conversation with the company. */
const kickoffTranscript = `Anna (CEO): We are an accounting firm in Utrecht with two teams.
Jakob (Grasp): Where do you want to be in two years?
Anna (CEO): We want every client to get their numbers within a week, and AI should help us get there.
Anna (CEO): Our Finance team has 8 people and spends days copying invoices by hand.
Anna (CEO): Our Legal team of 3 handles the contracts.`;

/** What the model reads in it. */
const kickoffReading = {
  fields: [
    {
      field: "business",
      text: "An accounting firm in Utrecht.",
      quote: "We are an accounting firm in Utrecht",
      ask: "",
    },
    {
      field: "goals",
      text: "Every client gets their numbers within a week.",
      quote: "We want every client to get their numbers within a week",
      ask: "",
    },
    {
      field: "pain",
      text: "Copying invoices by hand.",
      quote: "spends days copying invoices by hand",
      ask: "",
    },
  ],
  teams: [
    { name: "Finance", does: "Bookkeeping", people: 8 },
    { name: "Legal", does: "Contracts", people: 3 },
  ],
};

/**
 * Staff bring the kickoff in, read by the fake provider as `reading`, and
 * keep the sponsor's `answers`.
 */
const bringInKickoff = async (
  answers: Partial<Record<VisionField, string>> = {},
  reading: typeof kickoffReading = kickoffReading,
  transcript = kickoffTranscript
): Promise<void> => {
  const staff = adminKickoff();
  await fakeProvider({
    text: JSON.stringify(reading),
    inputTokens: 900,
    outputTokens: 300,
  });
  await staff.saveKickoff({
    locale: "en",
    transcript: { text: transcript },
  });
  for (const field of visionFields) {
    const text = answers[field];
    if (text !== undefined) {
      // oxlint-disable-next-line no-await-in-loop -- one answer after another
      await staff.answerKickoff(field, text);
    }
  }
};

const roster: RosterInput = {
  teams: [
    { id: "finance", name: "Finance", lead: "ann" },
    { id: "ops", name: "Operations", lead: null, off: true },
  ],
  people: [
    { id: "ann", name: "Ann", team: "finance", title: "Head of finance" },
    { id: "ben", name: "Ben", team: "finance", title: "Accountant" },
    { id: "cas", name: "Cas", team: "finance", title: "Accountant" },
    { id: "dee", name: "Dee", team: "ops" },
  ],
};

/** Who works where: Finance, Legal, Ops and HR, each with a lead, and Sales without one. */
const twoLeads: RosterInput = {
  teams: [
    { id: "finance", name: "Finance", lead: "ann" },
    { id: "legal", name: "Legal", lead: "lea" },
    { id: "ops", name: "Ops", lead: "olu" },
    { id: "hr", name: "HR", lead: "hal" },
    { id: "sales", name: "Sales", lead: null },
  ],
  people: [
    {
      id: "ann",
      name: "Ann",
      email: "ann@acme.test",
      team: "finance",
      title: "Head of finance",
    },
    {
      id: "ben",
      name: "Ben",
      email: "ben@acme.test",
      team: "finance",
      title: "Accountant",
    },
    {
      id: "lea",
      name: "Lea",
      email: "lea@acme.test",
      team: "legal",
      title: "",
    },
    {
      id: "olu",
      name: "Olu",
      email: "olu@acme.test",
      team: "ops",
      title: "Ops lead",
    },
    {
      id: "hal",
      name: "Hal",
      email: "hal@acme.test",
      team: "hr",
      title: "HR lead",
    },
    {
      id: "sam",
      name: "Sam",
      email: "sam@acme.test",
      team: "sales",
      title: "Seller",
    },
  ],
};

/** The roster after the links went out: Hal moved to lead Sales, HR and Ops left without a lead. */
const halMoved: RosterInput = {
  teams: twoLeads.teams.map((team) => {
    if (team.id === "hr" || team.id === "ops") {
      return { ...team, lead: null };
    }
    return team.id === "sales" ? { ...team, lead: "hal" } : team;
  }),
  people: twoLeads.people.map((one) =>
    one.id === "hal" ? { ...one, team: "sales" } : one
  ),
};

/** A Word file holding one paragraph of `text`. */
const wordFile = (text: string): Uint8Array<ArrayBuffer> => {
  const encoder = new TextEncoder();
  const namespace =
    "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  return Uint8Array.from(
    zipSync({
      "word/document.xml": encoder.encode(
        `<?xml version="1.0"?><w:document xmlns:w="${namespace}"><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`
      ),
      "word/styles.xml": encoder.encode(
        `<?xml version="1.0"?><w:styles xmlns:w="${namespace}"/>`
      ),
    })
  );
};

/** The admin shares a document the fake provider reads as naming `tools` and `teams`. */
const shareDocument = async (
  admin: Awaited<ReturnType<typeof signedInApi>>,
  name: string,
  tools: string[],
  teams: string[]
) => {
  await fakeProvider({
    text: JSON.stringify({
      about: "How invoices are booked.",
      tools,
      teams,
      unclear: ["Who checks the booking."],
      question: "",
      options: [],
    }),
    inputTokens: 1200,
    outputTokens: 150,
  });
  return await admin.api.onboarding.shareDocument({
    locale: "en",
    name,
    bytes: wordFile(
      "Invoices are typed into Exact Online by Finance, after a check in ClaimsPro."
    ),
  });
};

/** Linear, a built-in serving its vendor's MCP server, as the brain lists it. */
const linearAs = (status: string) => ({
  name: "Linear",
  status,
  matches: ["Linear"],
  // A connector's connection can't tell Grasp what changed in it.
  ...(status === "connected" ? { activityGap: true } : {}),
});

/** The native connections `person`'s Brain page lists as connected, each with its mark. */
const nativeConnected = async (
  person: Awaited<ReturnType<typeof signedInApi>>
) => {
  const { connections } = await person.api.brain.read();
  return (
    connections
      // Earlier tests' shared connections (mail, Linear) aside.
      .filter(
        ({ name, status }) =>
          status === "connected" &&
          (name === "Google Workspace" || name === "Microsoft 365")
      )
      .map(({ name, keepsReads }) => ({ name, keepsReads }))
      .toSorted((a, b) => a.name.localeCompare(b.name))
  );
};

/** The native connections `person`'s Brain page lists as connected, each with whether it is a gap. */
const gaps = async (person: Awaited<ReturnType<typeof signedInApi>>) => {
  const { connections } = await person.api.brain.read();
  return connections
    .filter(
      ({ name, status }) =>
        status === "connected" &&
        ["Google Workspace", "google-directory", "Microsoft 365"].includes(name)
    )
    .map(({ name, activityGap }) => ({ name, activityGap }))
    .toSorted((a, b) => a.name.localeCompare(b.name));
};

/** `teams` with the id of each team the kickoff named as `kickoff`: a hash of its name. */
const kickoffAs = <T extends { id: string }>(teams: T[]): T[] =>
  teams.map((team) =>
    team.id.startsWith("onb-kt-") ? { ...team, id: "kickoff" } : team
  );

/**
 * The names of the teams the kickoff named: found in it first, alone or
 * joined to the confirmed roster's team of their name, which every member
 * reads too (GRA-1748).
 */
const kickoffTeams = (teams: { sourceId: string; name: string }[]) =>
  teams.flatMap(({ sourceId, name }) =>
    sourceId === "src-kickoff" ? [name] : []
  );

/** What `read` answers, and how many calls core made to connect meanwhile. */
const withConnectCalls = async <T>(
  read: () => Promise<T>
): Promise<{ answer: T; calls: number }> => {
  const connect = env.CONNECT;
  let calls = 0;
  Reflect.set(
    env,
    "CONNECT",
    new Proxy(connect, {
      get: (target, name): unknown => {
        const value: unknown = Reflect.get(target, name);
        if (typeof value !== "function") {
          return value;
        }
        return async (...args: unknown[]): Promise<unknown> => {
          calls += 1;
          return await Reflect.apply(value, target, args);
        };
      },
    })
  );
  try {
    return { answer: await read(), calls };
  } finally {
    Reflect.set(env, "CONNECT", connect);
  }
};

describe("the brain's workspace", { timeout: 120_000 }, () => {
  // The onboarding store's own alarm, set half a second on by every save
  // of the staff list, agreement or drawing, would otherwise draw or
  // arrange what a test saved, outside its fake provider or with a reply
  // queued for the test's own call (`holdAlarm`).
  beforeEach(holdAlarm);

  it("is a valid empty workspace while the deployment holds nothing for it", async () => {
    const admin = await signedInApi(idp, "admin");
    const workspace = await admin.api.brain.read();
    expect({
      ...workspace,
      connections: workspace.connections.every(
        ({ status }) => status === "available"
      ),
    }).toStrictEqual({
      company: { name: "Acme", sector: "", people: 0 },
      vision: {
        ambition: "",
        whyNow: "",
        inviteTeamIds: [],
        budget: [],
        toolApproval: [],
        sourceId: "",
        version: 0,
      },
      goals: [],
      teams: [],
      teamGroups: [],
      teamGroupsRevision: null,
      interviewWeeks: [],
      tools: [],
      sources: [],
      statements: [],
      candidates: [],
      gaps: [],
      workflows: [],
      connections: true,
    });
  });

  it("maps the kickoff, the roster and the connections, and shows the onboarding but its vision and teams to admins alone", async () => {
    const admin = await signedInApi(idp, "admin");
    // The sponsor answers what the kickoff already said something about:
    // the brain keeps both.
    await bringInKickoff({ pain: "Clients wait weeks for their numbers." });
    await admin.api.onboarding.confirmRoster(await teamsMade(roster));
    await appConnection([], ["mail.send"], { name: "Mailbox" });

    const workspace = await admin.api.brain.read();
    const member = await signedInApi(idp, "user");
    const asMember = await member.api.brain.read();

    expect({
      company: workspace.company,
      // Earlier tests brought the kickoff in too: each change a version.
      vision: { ...workspace.vision, version: workspace.vision.version > 0 },
      teams: kickoffAs(workspace.teams),
      sources: workspace.sources,
      statements: workspace.statements,
      workflows: workspace.workflows,
      mail: workspace.connections.filter(({ name }) => name === "Mailbox"),
      others: workspace.connections
        .filter(({ name }) => name !== "Mailbox")
        .every(({ status }) => status === "available"),
    }).toStrictEqual({
      company: {
        name: "Acme",
        sector: "An accounting firm in Utrecht.",
        people: 4,
      },
      vision: {
        ambition: "Every client gets their numbers within a week.",
        whyNow:
          "Copying invoices by hand.\nClients wait weeks for their numbers.",
        inviteTeamIds: ["finance"],
        budget: [],
        toolApproval: [],
        sourceId: "src-kickoff",
        version: true,
      },
      teams: [
        {
          id: "finance",
          name: "Finance",
          sourceId: "src-kickoff",
          counts: [
            { sourceId: "src-kickoff", date: today(), people: 8 },
            {
              sourceId: "src-roster",
              date: today(),
              people: 3,
              roles: [
                { name: "Head of finance", people: 1 },
                { name: "Accountant", people: 2 },
              ],
            },
          ],
          stakeholders: [
            { role: "Head of finance", sourceId: "src-roster", date: today() },
          ],
        },
        {
          id: "ops",
          name: "Operations",
          sourceId: "src-roster",
          counts: [
            { sourceId: "src-roster", date: today(), people: 1, roles: [] },
          ],
          stakeholders: [],
        },
        {
          id: "kickoff",
          name: "Legal",
          sourceId: "src-kickoff",
          counts: [{ sourceId: "src-kickoff", date: today(), people: 3 }],
          stakeholders: [],
        },
      ],
      sources: [
        {
          id: "src-kickoff",
          kind: "interview",
          title: "Kickoff",
          date: today(),
          step: 1,
        },
        {
          id: "src-roster",
          kind: "import",
          connection: "directory",
          title: "Staff list",
          date: today(),
          step: 2,
        },
      ],
      statements: [],
      workflows: [],
      mail: [
        {
          name: "Mailbox",
          status: "connected",
          matches: ["Mailbox"],
          activityGap: true,
        },
      ],
      others: true,
    });

    // Someone who isn't an admin gets the connections, the kickoff's
    // vision and teams with the sizes the sponsor gave them, and the
    // confirmed roster's teams taking part with their head counts (GRA-1748,
    // the owner on 17 November): never anyone on the roster, its roles or
    // leads, a team switched off (Operations), the business, or the
    // company's head count (`company.people`).
    const companySources = workspace.sources.filter(
      ({ id }) => id === "src-kickoff" || id === "src-roster"
    );
    expect({
      company: asMember.company,
      vision: asMember.vision,
      teams: kickoffAs(asMember.teams),
      sources: asMember.sources,
      mail: asMember.connections.filter(({ name }) => name === "Mailbox"),
    }).toStrictEqual({
      company: { name: "Acme", sector: "", people: 0 },
      vision: { ...workspace.vision, inviteTeamIds: [] },
      teams: [
        {
          id: "finance",
          name: "Finance",
          sourceId: "src-kickoff",
          counts: [
            { sourceId: "src-kickoff", date: today(), people: 8 },
            { sourceId: "src-roster", date: today(), people: 3 },
          ],
          stakeholders: [],
        },
        kickoffAs(workspace.teams).find(({ name }) => name === "Legal"),
      ],
      sources: companySources,
      mail: workspace.connections.filter(({ name }) => name === "Mailbox"),
    });
  });

  it("shows each team lead's interview by its week and the documents shared, with their tools, to admins alone", async () => {
    // One clock for the test's days (`daysAgo`, `today`, `mondayOf`) and
    // core's, which runs in the tests' isolate, held: what is shared and
    // finished today is read today. On the real clock a run across
    // midnight finished Legal's lead and shared both documents on one day
    // and read them on the next. Held a second or more before midnight, so
    // the millisecond it moves on between the two documents keeps the day.
    const now = Date.now();
    const midnight = new Date(now).setUTCHours(24, 0, 0, 0);
    vi.useFakeTimers({ toFake: ["Date"], now: Math.min(now, midnight - 1000) });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const admin = await signedInApi(idp, "admin");
    const member = await signedInApi(idp, "user");
    await admin.api.onboarding.saveRoster(await teamsMade(twoLeads));
    const day = 24 * 60 * 60 * 1000;
    const daysAgo = (count: number) =>
      new Date(Date.now() - count * day).toISOString();
    const store = onboardingStore(env);
    const by = { type: "system" } as const;
    await store.savePlan({ start: daysAgo(20).slice(0, 10), days: 28 }, by);
    await store.setAgreements(
      { processing: true, assessment: true, council: "none" },
      by
    );
    // Every link goes out now: Ann and Lea as their teams' leads, Ben as
    // one of Finance.
    await store.releaseDue();
    // Hal, HR's lead when the links went out, moves to lead Sales before
    // he talks: his lead's interview is for Sales, and neither team counts
    // it as its lead's.
    await admin.api.onboarding.saveRoster(await teamsMade(halMoved));
    // Finance's lead finished two weeks ago, in a week that is over;
    // Legal's lead today, in this week; Ben, an employee, two weeks ago;
    // Olu, Ops's lead when the links went out, two weeks ago, but as an
    // employee, as he was no longer its lead when he talked.
    const finished: [person: string, at: string][] = [
      ["ann", daysAgo(14)],
      ["lea", new Date().toISOString()],
      ["ben", daysAgo(14)],
      ["olu", daysAgo(14)],
      ["hal", daysAgo(14)],
    ];
    for (const [person, at] of finished) {
      // oxlint-disable-next-line no-await-in-loop -- one at a time
      await interviewed(store, person, at);
    }
    // Then Olu leads Ops again, and the admin makes Ben the only member and
    // lead of a team of his own: it tells them nothing about his interview.
    await admin.api.onboarding.saveRoster(
      await teamsMade({
        ...halMoved,
        teams: [
          ...halMoved.teams.map((team) =>
            team.id === "ops" ? { ...team, lead: "olu" } : team
          ),
          { id: "solo", name: "Solo", lead: "ben" },
        ],
        people: halMoved.people.map((one) =>
          one.id === "ben" ? { ...one, team: "solo" } : one
        ),
      })
    );
    // The file's tests share one store, and a retry the store its failed
    // attempt left: this test's documents and tools by its own tag.
    const tag = unique();
    const first = await shareDocument(
      admin,
      `booking-${crypto.randomUUID()}.docx`,
      [
        `Exact Online ${tag}`,
        `ClaimsPro ${tag}`,
        `Microsoft Project ${tag}`,
        `Microsoft.Project ${tag}`,
      ],
      ["finance", "Nobody"]
    );
    // Shared after the first: documents are told apart by when.
    vi.setSystemTime(Date.now() + 1);
    const second = await shareDocument(
      admin,
      `contracts-${crypto.randomUUID()}.docx`,
      [`claimspro ${tag}`],
      ["Legal"]
    );
    const ours = new Set(
      [first.id, second.id].map((id) => `src.document-${id}`)
    );
    /** The onboarding's sources but documents shared outside this test. */
    const shown = (sources: readonly { id: string }[]) =>
      sources.filter(
        ({ id }) =>
          id.startsWith("src.") &&
          (!id.startsWith("src.document-") || ours.has(id))
      );

    const workspace = await admin.api.brain.read();
    const asMember = await member.api.brain.read();
    const { progress } = await admin.api.onboarding.view();
    const finishedWeek = mondayOf(daysAgo(14));

    expect({
      leadTalked: progress?.teams.map(({ id, leadTalked }) => [id, leadTalked]),
      sources: shown(workspace.sources),
      tools: workspace.tools.filter(({ name }) => name.includes(tag)),
      member: {
        // The kickoff an earlier test brought in is the company's: this
        // test's sources alone.
        sources: shown(asMember.sources),
        tools: asMember.tools,
      },
    }).toStrictEqual({
      leadTalked: [
        ["finance", true],
        ["legal", false],
        ["ops", false],
        ["hr", false],
        ["sales", false],
        ["solo", false],
      ],
      sources: [
        {
          id: "src.lead-finance",
          kind: "interview",
          title: "Interview with Finance",
          date: finishedWeek,
          // The lead's role alone would point at them: never sent.
          step: 2,
          interviewee: "stakeholder",
          teamIds: ["finance"],
        },
        {
          id: `src.document-${first.id}`,
          kind: "document",
          title: first.name,
          date: today(),
          step: 2,
        },
        {
          id: `src.document-${second.id}`,
          kind: "document",
          title: second.name,
          date: today(),
          step: 2,
        },
      ],
      tools: [
        {
          id: `tool.document-exact-online-${tag}`,
          name: `Exact Online ${tag}`,
          teamIds: ["finance"],
          sourceId: `src.document-${first.id}`,
        },
        {
          id: `tool.document-claimspro-${tag}`,
          name: `ClaimsPro ${tag}`,
          teamIds: ["finance", "legal"],
          sourceId: `src.document-${first.id}`,
        },
        // Two names whose letters read alike stay two tools.
        {
          id: `tool.document-microsoft-project-${tag}`,
          name: `Microsoft Project ${tag}`,
          teamIds: ["finance"],
          sourceId: `src.document-${first.id}`,
        },
        {
          id: `tool.document-microsoft-project-${tag}-2`,
          name: `Microsoft.Project ${tag}`,
          teamIds: ["finance"],
          sourceId: `src.document-${first.id}`,
        },
      ],
      member: { sources: [], tools: [] },
    });
  });

  it("shows a tool a document and a brain record both name once, as the record, used by the teams of both", async () => {
    const admin = await signedInApi(idp, "admin");
    const member = await signedInApi(idp, "user");
    await admin.api.onboarding.saveRoster(await teamsMade(roster));
    const tag = crypto.randomUUID().slice(0, 8);
    const record: Extract<BrainRecordInput, { type: "tool" }> = {
      type: "tool",
      id: `tool-${tag}`,
      name: `ledger ${tag}`,
      teamIds: ["ops"],
      sourceId: `src-${tag}`,
      ai: "none",
    };
    await admin.api.brain.addRecords([
      {
        type: "source",
        id: `src-${tag}`,
        kind: "interview",
        title: "Operations interview",
        date: today(),
      },
      record,
    ]);
    const document = await shareDocument(
      admin,
      `booking-${crypto.randomUUID()}.docx`,
      [`Ledger ${tag}`, `Claims ${tag}`],
      ["Finance"]
    );

    const workspace = await admin.api.brain.read();
    const asMember = await member.api.brain.read();
    // Other tests' documents name tools too: this test's alone.
    const tools = workspace.tools.filter(({ name }) => name.includes(tag));

    expect({ tools, member: asMember.tools }).toStrictEqual({
      tools: [
        {
          id: `tool.document-claims-${tag}`,
          name: `Claims ${tag}`,
          teamIds: ["finance"],
          sourceId: `src.document-${document.id}`,
        },
        // The record keeps its id, name and source.
        {
          id: record.id,
          name: record.name,
          teamIds: ["ops", "finance"],
          sourceId: record.sourceId,
          ai: "none",
        },
      ],
      // A member reads no shared document: the record as it was added,
      // naming the pool of its interview (brain/conversations.ts).
      member: [
        {
          id: record.id,
          name: record.name,
          teamIds: ["ops"],
          sourceId: poolId,
          // The week its own interview came in.
          date: mondayOf(today()),
          ai: "none",
        },
      ],
    });
  });

  it("gives each member the tools and the teams' names as their workspace does, nothing taken out of the brain, without asking connect", async () => {
    const admin = await signedInApi(idp, "admin");
    const member = await signedInApi(idp, "user");
    // The kickoff names Finance and Legal; an admin's tool record names
    // both, and two shared documents a tool each.
    await bringInKickoff();
    const { teams: named } = await member.api.brain.read();
    const idOf = (name: string): string =>
      named.find((team) => team.name === name)?.id ?? "";
    const tag = unique();
    await admin.api.brain.addRecords([
      {
        type: "source",
        id: `src-${tag}`,
        kind: "interview",
        title: "Finance interview",
        date: today(),
      },
      {
        type: "tool",
        id: `tool-${tag}`,
        name: `ledger ${tag}`,
        teamIds: [idOf("Legal"), idOf("Finance")],
        sourceId: `src-${tag}`,
      },
    ]);
    await shareDocument(
      admin,
      `kept-${crypto.randomUUID()}.docx`,
      [`Claims ${tag}`],
      ["Finance"]
    );
    const gone = await shareDocument(
      admin,
      `gone-${crypto.randomUUID()}.docx`,
      [`Gone ${tag}`],
      ["Finance"]
    );
    // Taken out of the brain: the second document, and Legal, which the
    // next kickoff names no more. The roster names Finance, which the
    // kickoff's Finance joins.
    await admin.api.onboarding.removeDocument(gone.id);
    await bringInKickoff(
      {},
      {
        ...kickoffReading,
        teams: [{ name: "Finance", does: "Bookkeeping", people: 8 }],
      }
    );
    await admin.api.onboarding.confirmRoster(await teamsMade(roster));

    /** `person`'s tools, as `brain.tools` and as `brain.read` give them, and whether each asked connect. */
    const readsOf = async (person: typeof admin) => {
      const tools = await withConnectCalls(
        async () => await person.api.brain.tools()
      );
      const read = await withConnectCalls(
        async () => await person.api.brain.read()
      );
      return {
        tools: tools.answer,
        read: {
          tools: read.answer.tools,
          teams: read.answer.teams.map(({ id, name }) => ({ id, name })),
        },
        asked: { tools: tools.calls, read: read.calls > 0 },
      };
    };
    /** This test's tools in `read`, each with its teams' names. */
    const ours = ({ tools, teams }: BrainTools) =>
      tools
        .filter(({ name }) => name.includes(tag))
        .map(({ name, teamIds }) => ({
          name,
          teams: teamIds.map(
            (id) => teams.find((team) => team.id === id)?.name ?? id
          ),
        }));

    const asAdmin = await readsOf(admin);
    const asMember = await readsOf(member);

    expect({
      admin: asAdmin.tools,
      member: asMember.tools,
      ours: { admin: ours(asAdmin.tools), member: ours(asMember.tools) },
      asked: { admin: asAdmin.asked, member: asMember.asked },
    }).toStrictEqual({
      // Field for field what each one's workspace gives.
      admin: asAdmin.read,
      member: asMember.read,
      ours: {
        // The removed document's tool is gone; the record names Finance
        // alone, the roster's, which the kickoff's Finance joined.
        admin: [
          { name: `Claims ${tag}`, teams: ["Finance"] },
          { name: `ledger ${tag}`, teams: ["Finance"] },
        ],
        // A member reads no shared document: the record alone.
        member: [{ name: `ledger ${tag}`, teams: ["Finance"] }],
      },
      // The workspace asks connect for the connections; the tools never do.
      asked: {
        admin: { tools: 0, read: true },
        member: { tools: 0, read: true },
      },
    });
  });

  it("leaves out a team an admin's records name that the kickoff names no more, never showing it by its id", async () => {
    const admin = await signedInApi(idp, "admin");
    const member = await signedInApi(idp, "user");
    // The kickoff names Finance and Legal; an admin's records name Legal.
    await bringInKickoff();
    const { teams: named } = await member.api.brain.read();
    const idOf = (name: string): string =>
      named.find((team) => team.name === name)?.id ?? "";
    const legal = idOf("Legal");
    const finance = idOf("Finance");
    const tag = unique();
    const source = `src-${tag}`;
    await admin.api.brain.addRecords([
      {
        type: "source",
        id: source,
        kind: "interview",
        title: "Legal interview",
        date: today(),
        teamIds: [legal, finance],
      },
      {
        type: "tool",
        id: `tool-${tag}`,
        name: `ledger ${tag}`,
        teamIds: [legal],
        sourceId: source,
      },
      {
        type: "statement",
        id: `st-${tag}`,
        kind: "goal",
        text: `Close the books in ${tag} days.`,
        sourceId: source,
        teamIds: [legal, finance],
      },
    ]);
    // The next kickoff names Finance alone: Legal is gone, as an earlier
    // release's kickoff teams are since migration 0259.
    await bringInKickoff(
      {},
      {
        ...kickoffReading,
        teams: [{ name: "Finance", does: "Bookkeeping", people: 8 }],
      }
    );

    /** Where `read` names Legal, by any record. */
    const legalIn = (
      read: Awaited<ReturnType<typeof admin.api.brain.read>>
    ) => ({
      team: read.teams.some(({ id }) => id === legal),
      sources: read.sources
        .filter(({ id }) => id === source)
        .map(({ teamIds, speakerTeamMissing }) => [
          teamIds,
          speakerTeamMissing,
        ]),
      tools: read.tools
        .filter(({ id }) => id === `tool-${tag}`)
        .map(({ teamIds }) => teamIds),
      statements: read.statements
        .filter(({ id }) => id === `st-${tag}`)
        .map(({ teamIds }) => teamIds),
      anywhere: JSON.stringify(read).includes(legal),
    });

    const asAdmin = await admin.api.brain.read();
    // Finance as the admin reads it: the roster's, when a roster has it.
    const financeNow =
      asAdmin.teams.find(({ name }) => name === "Finance")?.id ?? "";

    expect({
      legal: legal === "" ? "" : "named",
      admin: legalIn(asAdmin),
      member: legalIn(await member.api.brain.read()).anywhere,
    }).toStrictEqual({
      legal: "named",
      // Finance, which the kickoff still names, stays on each. The source
      // spoke as Legal first: it still speaks for Finance, but who spoke
      // is no team's now, never Finance's.
      admin: {
        team: false,
        sources: [[[financeNow], true]],
        tools: [[]],
        statements: [[financeNow]],
        anywhere: false,
      },
      member: false,
    });
  });

  it("keeps a connection to an entry an admin hid, by its catalog name, and offers the entry no more", async () => {
    const admin = await signedInApi(idp, "admin");
    const member = await signedInApi(idp, "user");
    const linear = async () => {
      const { connections } = await member.api.brain.read();
      return connections.filter(({ matches }) =>
        matches.some((each) => each.toLowerCase() === "linear")
      );
    };
    const offered = await linear();

    await admin.api.connections.setOffered("connector", "linear", false);
    const hidden = await linear();

    // A shared Linear connection, as connect keeps one, made before it was hidden.
    const id = `connection-${crypto.randomUUID()}`;
    const now = Date.now();
    await connectDb()
      .prepare(
        "INSERT INTO connections (id, provider, scope, status, server_kind, server, created_at, updated_at) VALUES (?, 'linear', 'shared', 'active', 'connector', 'https://mcp.linear.app/mcp', ?, ?)"
      )
      .bind(id, now, now)
      .run();
    const connected = await linear();
    await admin.api.connections.setOffered("connector", "linear", true);
    await connectDb()
      .prepare("DELETE FROM connections WHERE id = ?")
      .bind(id)
      .run();

    expect({ offered, hidden, connected }).toStrictEqual({
      offered: [linearAs("available")],
      hidden: [],
      connected: [linearAs("connected")],
    });
  });

  it("marks the connections the Brain keeps a person's reads from: their own, to a provider with a tool that answers one item", async () => {
    const owner = await signedInApi(idp, "user");
    const other = await signedInApi(idp, "user");
    const now = Date.now();
    /** A native connection, as connect keeps one: `ownerUserId`'s, or shared. */
    const connected = async (provider: string, ownerUserId: string | null) => {
      await connectDb()
        .prepare(
          "INSERT INTO connections (id, provider, scope, owner_user_id, status, server_kind, server, created_at, updated_at) VALUES (?, ?, ?, ?, 'active', 'native', ?, ?, ?)"
        )
        .bind(
          `connection-${crypto.randomUUID()}`,
          provider,
          ownerUserId === null ? "shared" : "personal",
          ownerUserId,
          `${provider}-server`,
          now,
          now
        )
        .run();
    };
    // The owner's own Google, and a shared Microsoft 365 they reach too.
    await connected("google", owner.userId);
    await connected("microsoft", null);
    expect({
      owner: await nativeConnected(owner),
      other: await nativeConnected(other),
    }).toStrictEqual({
      owner: [
        { name: "Google Workspace", keepsReads: true },
        { name: "Microsoft 365", keepsReads: undefined },
      ],
      // Someone else: the shared one alone, and no mark on it.
      other: [{ name: "Microsoft 365", keepsReads: undefined }],
    });
  });

  it("shows as a gap each connection that can't tell Grasp what changed in it: all but a person's own to a native connector with a sync", async () => {
    const owner = await signedInApi(idp, "user");
    const other = await signedInApi(idp, "user");
    const now = Date.now();
    /** A native connection, as connect keeps one: `ownerUserId`'s, or shared. */
    const connected = async (provider: string, ownerUserId: string | null) => {
      await connectDb()
        .prepare(
          "INSERT INTO connections (id, provider, scope, owner_user_id, status, server_kind, server, created_at, updated_at) VALUES (?, ?, ?, ?, 'active', 'native', ?, ?, ?)"
        )
        .bind(
          `connection-${crypto.randomUUID()}`,
          provider,
          ownerUserId === null ? "shared" : "personal",
          ownerUserId,
          `${provider}-server`,
          now,
          now
        )
        .run();
    };
    // The owner's own Google, which syncs; their own directory, a native
    // connector with no sync; and a shared Microsoft 365, which syncs
    // nothing until someone picks its places.
    await connected("google", owner.userId);
    await connected("google-directory", owner.userId);
    await connected("microsoft", null);

    expect({
      owner: await gaps(owner),
      other: await gaps(other),
    }).toStrictEqual({
      owner: [
        { name: "Google Workspace", activityGap: undefined },
        { name: "google-directory", activityGap: true },
        { name: "Microsoft 365", activityGap: true },
      ],
      other: [{ name: "Microsoft 365", activityGap: true }],
    });
  });

  it("shows every member the kickoff's vision as the sponsor answers it, and its teams, which an admin's records may name", async () => {
    const admin = await signedInApi(idp, "admin");
    const member = await signedInApi(idp, "user");
    const staff = adminKickoff();
    await bringInKickoff();
    const said = `Clients wait ${unique()} weeks.`;

    await staff.answerKickoff("pain", said);
    const answered = await member.api.brain.read();
    const legal = answered.teams.find(({ name }) => name === "Legal");
    // A team the kickoff named has an id: an admin can add what is known
    // of it. (A stakeholder from an interview is an admin's alone to read:
    // brain/conversations.ts.)
    const source = `src-${unique()}`;
    const stakeholder = await admin.api.brain.addRecords([
      {
        type: "source",
        id: source,
        kind: "document",
        title: "Legal org chart",
        date: today(),
      },
      {
        type: "stakeholder",
        id: `${source}-lead`,
        teamId: legal?.id ?? "",
        sourceId: source,
        date: today(),
        role: "Head of legal",
      },
    ]);
    const { teams } = await member.api.brain.read();

    expect({
      vision: {
        ambition: answered.vision.ambition,
        whyNow: answered.vision.whyNow,
        sourceId: answered.vision.sourceId,
      },
      teams: kickoffTeams(answered.teams),
      kickoff: answered.sources.some(({ id }) => id === "src-kickoff"),
      legal: legal?.counts.map(({ people }) => people),
      stakeholder,
      legalRoles: teams
        .find(({ id }) => id === legal?.id)
        ?.stakeholders.map(({ role }) => role),
    }).toStrictEqual({
      vision: {
        ambition: "Every client gets their numbers within a week.",
        whyNow: `Copying invoices by hand.\n${said}`,
        sourceId: "src-kickoff",
      },
      teams: ["Finance", "Legal"],
      kickoff: true,
      legal: [3],
      stakeholder: { added: 2, unchanged: 0 },
      legalRoles: ["Head of legal"],
    });
  });

  it("reads a replaced kickoff's vision and teams alone, a team it names again keeping what an admin added for it", async () => {
    const admin = await signedInApi(idp, "admin");
    const member = await signedInApi(idp, "user");
    const staff = adminKickoff();
    // A first transcript, without the sponsor's answer about the pain.
    await bringInKickoff();
    await staff.answerKickoff("pain", "");
    await bringInKickoff();
    const first = await member.api.brain.read();
    // An admin adds what is known of Legal: it stays with Legal when the
    // next transcript names it again.
    const firstLegal =
      first.teams.find(({ name }) => name === "Legal")?.id ?? "";
    const source = `src-${unique()}`;
    await admin.api.brain.addRecords([
      {
        type: "source",
        id: source,
        kind: "document",
        title: "Legal org chart",
        date: today(),
      },
      {
        type: "stakeholder",
        id: `${source}-lead`,
        teamId: firstLegal,
        sourceId: source,
        date: today(),
        role: "General counsel",
      },
      {
        type: "statement",
        id: `${source}-st`,
        kind: "blocker",
        text: "Contracts wait for a signature.",
        sourceId: source,
        teamIds: [firstLegal],
      },
    ]);

    // The second transcript reads other goals, and Legal alone, now of 8.
    await bringInKickoff(
      {},
      {
        fields: [
          {
            field: "goals",
            text: "AI helps the firm get there.",
            quote: "AI should help us get there",
            ask: "",
          },
        ],
        teams: [{ name: "Legal", does: "Contracts", people: 8 }],
      }
    );
    const second = await member.api.brain.read();
    const secondLegal = second.teams.find(({ name }) => name === "Legal");

    expect({
      first: {
        ambition: first.vision.ambition,
        teams: kickoffTeams(first.teams),
      },
      second: {
        ambition: second.vision.ambition,
        whyNow: second.vision.whyNow,
        teams: second.teams
          .filter(({ id }) => id.startsWith("onb-kt-"))
          .map(({ name, counts }) => [
            name,
            counts.map(({ people }) => people),
          ]),
      },
      // What the admin added for Legal is still Legal's: its newest
      // stakeholder (an earlier test's Legal gave it one too).
      legalRole: secondLegal?.stakeholders.at(-1)?.role,
      statementTeams: second.statements
        .find(({ id }) => id === `${source}-st`)
        ?.teamIds.map((id) => id === secondLegal?.id),
    }).toStrictEqual({
      first: {
        ambition: "Every client gets their numbers within a week.",
        teams: ["Finance", "Legal"],
      },
      second: {
        ambition: "AI helps the firm get there.",
        whyNow: "",
        teams: [["Legal", [8]]],
      },
      legalRole: "General counsel",
      statementTeams: [true],
    });
  });

  it("names no one's team for a source whose speaker's team a replaced kickoff dropped, never the next team it speaks for", async () => {
    const admin = await signedInApi(idp, "admin");
    const member = await signedInApi(idp, "user");
    // A kickoff of teams no other test names: the next one's kickoff
    // replaces them.
    const transcript = `${kickoffTranscript}
Anna (CEO): Payables pays the bills and Receivables sends the invoices.`;
    const receivablesAlone = {
      ...kickoffReading,
      teams: [{ name: "Receivables", does: "Invoices", people: 0 }],
    };
    await bringInKickoff(
      {},
      {
        ...kickoffReading,
        teams: [
          { name: "Payables", does: "Bills", people: 0 },
          ...receivablesAlone.teams,
        ],
      },
      transcript
    );
    const { teams: named } = await member.api.brain.read();
    const teamOf = (name: string) =>
      named.find((each) => each.name === name)?.id ?? "";
    const [payables, receivables] = [teamOf("Payables"), teamOf("Receivables")];
    const candidate = `cand-${unique()}`;
    const sources = Array.from({ length: 5 }, () => `src-${unique()}`);
    /** Clerks of `team` counted today: last of their day, so the newest. */
    const clerks = (team: string, people: number): BrainRecordInput => ({
      type: "teamCount",
      id: `count-${unique()}`,
      teamId: team,
      sourceId: sources[0] ?? "",
      date: today(),
      people: 12,
      roles: [{ name: "Clerk", people }],
    });
    // A clerk who speaks for `teams`, the first their own, about `about`.
    const told = (
      index: number,
      teams: string[],
      about: string[]
    ): BrainRecordInput[] => [
      {
        type: "source",
        id: sources[index] ?? "",
        kind: "interview",
        title: `Clerk interview ${index}`,
        date: today(),
        who: "Clerk",
        teamIds: teams,
      },
      {
        type: "statement",
        id: `${sources[index]}-st`,
        kind: "blocker",
        text: `Said in interview ${index}.`,
        sourceId: sources[index] ?? "",
        teamIds: about,
        toolIds: [],
        candidateId: candidate,
      },
    ];
    await admin.api.brain.addRecords([
      { type: "candidate", id: candidate, name: "Matching invoices" },
      ...told(0, [payables, receivables], [payables, receivables]),
      ...told(1, [receivables, payables], [receivables]),
      ...told(2, [payables], [receivables]),
      ...told(3, [receivables], [receivables]),
      ...told(4, [receivables], [receivables]),
      // Four clerks in Payables: naming one would point at them. Five in
      // Receivables.
      clerks(payables, 4),
      clerks(receivables, 5),
    ]);
    const mine = new Set(sources);
    // Each source and statement by its own id as an admin reads them; who
    // said what to a member as the piece of work tells it.
    const readAll = async () => {
      const [read, thinking, work, memberRead, memberThinking] =
        await Promise.all([
          admin.api.brain.read(),
          admin.api.brain.thinking(),
          member.api.brain.work(candidate),
          member.api.brain.read(),
          member.api.brain.thinking(),
        ]);
      return {
        sources: read.sources
          .filter(({ id }) => mine.has(id))
          .map(({ teamIds, who, speakerTeamMissing }) => [
            teamIds,
            who,
            speakerTeamMissing,
          ]),
        about: read.statements
          .filter(({ sourceId }) => mine.has(sourceId))
          .map(({ teamIds }) => teamIds),
        thinking: thinking.statements
          .filter(({ sourceId }) => mine.has(sourceId))
          .map(({ teamId, who }) => [teamId, who]),
        by: work.sentences.map(({ by }) => by),
        gone: [read, thinking, work, memberRead, memberThinking].some(
          (answer) => JSON.stringify(answer).includes(payables)
        ),
      };
    };
    const before = await readAll();

    // The next kickoff names Receivables alone: Payables is gone.
    await bringInKickoff({}, receivablesAlone, transcript);
    const after = await readAll();
    // One that never spoke for a team, said after: what it said reads in
    // the same pool as what the one whose only team is gone said, so a
    // member can't tell a team was replaced.
    const teamless = `src-${unique()}`;
    await admin.api.brain.addRecords([
      {
        type: "source",
        id: teamless,
        kind: "interview",
        title: "Clerk interview",
        date: today(),
        who: "Clerk",
        teamIds: [],
      },
      {
        type: "statement",
        id: `${teamless}-st`,
        kind: "blocker",
        text: "Said in no team's interview.",
        sourceId: teamless,
        teamIds: [receivables],
        toolIds: [],
        candidateId: candidate,
      },
    ]);
    const members = await member.api.brain.read();
    const thinking = await member.api.brain.thinking();
    const pooled = (source: string | undefined) => {
      const statement = thinking.statements.find(
        ({ id }) => id === `${source}-st`
      );
      const pool = members.sources.find(({ id }) => id === statement?.sourceId);
      // A pool with no speaker's team is every such conversation's of its
      // kind, so it also names the teams other tests' conversations name.
      return [
        pool?.teamIds?.filter((id) => id === payables || id === receivables),
        pool?.speakerTeamMissing,
        statement?.teamId,
        pool?.title,
      ];
    };
    const poolOf = (source: string | undefined) =>
      members.statements.find(({ id }) => id === `${source}-st`)?.sourceId;
    expect({
      pools: [sources[0], sources[1], sources[2], teamless].map(pooled),
      teamlessAlike: poolOf(sources[2]) === poolOf(teamless),
    }).toStrictEqual({
      pools: [
        // Titled by its speaker's team alone: none where theirs is gone,
        // never one it only names.
        [[receivables], true, "", "Interviews"],
        [[receivables], undefined, receivables, "Interviews with Receivables"],
        [[], undefined, "", "Interviews"],
        [[], undefined, "", "Interviews"],
      ],
      teamlessAlike: true,
    });

    const payablesBy = { team: "Payables", role: null };
    const receivablesBy = { team: "Receivables", role: "Clerk" };
    expect({
      ids: [payables, receivables].map((id) => id !== ""),
      before,
      after,
    }).toStrictEqual({
      ids: [true, true],
      before: {
        sources: [
          [[payables, receivables], undefined, undefined],
          [[receivables, payables], "Clerk", undefined],
          [[payables], undefined, undefined],
          [[receivables], "Clerk", undefined],
          [[receivables], "Clerk", undefined],
        ],
        about: [
          [payables, receivables],
          [receivables],
          [receivables],
          [receivables],
          [receivables],
        ],
        thinking: [
          [payables, undefined],
          [receivables, "Clerk"],
          [payables, undefined],
          [receivables, "Clerk"],
          [receivables, "Clerk"],
        ],
        by: [
          payablesBy,
          receivablesBy,
          payablesBy,
          receivablesBy,
          receivablesBy,
        ],
        gone: true,
      },
      // Who spoke in Payables is no one's team now, never Receivables,
      // which they named second and their source still speaks for; what
      // they said about Receivables stays theirs.
      after: {
        sources: [
          [[receivables], undefined, true],
          [[receivables], "Clerk", undefined],
          [[], undefined, true],
          [[receivables], "Clerk", undefined],
          [[receivables], "Clerk", undefined],
        ],
        about: [
          [receivables],
          [receivables],
          [receivables],
          [receivables],
          [receivables],
        ],
        thinking: [
          ["", undefined],
          [receivables, "Clerk"],
          ["", undefined],
          [receivables, "Clerk"],
          [receivables, "Clerk"],
        ],
        by: [null, receivablesBy, null, receivablesBy, receivablesBy],
        gone: false,
      },
    });
  });

  it("keeps a team the kickoff names again in another case one team, with what an admin added for it", async () => {
    const admin = await signedInApi(idp, "admin");
    const member = await signedInApi(idp, "user");
    await bringInKickoff();
    const before = await member.api.brain.read();
    const legal = before.teams.find(({ name }) => name === "Legal")?.id ?? "";
    const source = `src-${unique()}`;
    await admin.api.brain.addRecords([
      {
        type: "source",
        id: source,
        kind: "document",
        title: "Legal org chart",
        date: today(),
      },
      {
        type: "stakeholder",
        id: `${source}-lead`,
        teamId: legal,
        sourceId: source,
        date: today(),
        role: "Head of contracts",
      },
    ]);

    // The transcript read again names it twice more, in other cases.
    await bringInKickoff(
      {},
      {
        ...kickoffReading,
        teams: [
          { name: "LEGAL", does: "Contracts", people: 3 },
          { name: "legal ", does: "Contracts", people: 3 },
        ],
      }
    );
    const after = await member.api.brain.read();
    const named = after.teams.filter(
      ({ name }) => name.trim().toLowerCase() === "legal"
    );

    expect({
      named: named.map(({ id, name }) => ({ same: id === legal, name })),
      role: named[0]?.stakeholders.at(-1)?.role,
    }).toStrictEqual({
      named: [{ same: true, name: "LEGAL" }],
      role: "Head of contracts",
    });
  });

  it("reads a kickoff team joined to a team record of its name by every value an admin added in the order they were added, whichever of the two each names", async () => {
    const admin = await signedInApi(idp, "admin");
    const tag = unique();
    // Names no other test's team records take: the records stay.
    const legal = `Legal ${tag}`;
    const tax = `Tax ${tag}`;
    const audit = `Audit ${tag}`;
    const names = [legal, tax, audit];
    await bringInKickoff(
      {},
      {
        ...kickoffReading,
        teams: names.map((name) => ({ name, does: "Clerks", people: 0 })),
      },
      `${kickoffTranscript}
Anna (CEO): ${legal}, ${tax} and ${audit} each keep their own clerks.`
    );
    // The records as they stand, each by its own id: as an admin reads them.
    const { teams: kickoff } = await admin.api.brain.read();
    const kickoffOf = (name: string): string =>
      kickoff.find((team) => team.name === name)?.id ?? "";
    const source = `src-${tag}`;
    // A team record of each name, which the kickoff's team joins.
    const own = (name: string): string => `t-${tag}-${names.indexOf(name)}`;
    const yesterday = new Date(Date.parse(today()) - 86_400_000)
      .toISOString()
      .slice(0, 10);
    const clerks = (
      teamId: string,
      people: number,
      date = today()
    ): BrainRecordInput => ({
      type: "teamCount",
      id: `count-${unique()}`,
      teamId,
      sourceId: source,
      date,
      people: 12,
      roles: [{ name: "Clerk", people }],
    });
    const lead = (teamId: string, role: string): BrainRecordInput => ({
      type: "stakeholder",
      id: `lead-${unique()}`,
      teamId,
      sourceId: source,
      date: today(),
      role,
    });
    await admin.api.brain.addRecords([
      {
        type: "source",
        id: source,
        kind: "interview",
        title: "Clerk interviews",
        date: today(),
      },
      ...names.flatMap((name): BrainRecordInput[] => [
        { type: "team", id: own(name), name, sourceId: source },
        {
          type: "source",
          id: `${own(name)}-clerk`,
          kind: "interview",
          title: `${name} clerk interview`,
          date: today(),
          who: "Clerk",
          teamIds: [own(name)],
        },
      ]),
    ]);
    // One after the other, each by the id it names: the later of one day
    // counts, whichever id named it.
    await admin.api.brain.addRecords([
      clerks(own(legal), 5),
      lead(own(legal), "Head of contracts"),
      clerks(kickoffOf(tax), 5),
      lead(kickoffOf(tax), "Tax partner"),
      clerks(own(audit), 4),
    ]);
    // Two writes can reach D1 in the opposite order to their start times.
    // Give the first committed counts and leads a later worker clock.
    await env.DB.prepare(
      "UPDATE brain_records SET added_at = added_at + 60000 WHERE type IN ('teamCount', 'stakeholder') AND body LIKE ?"
    )
      .bind(`%${tag}%`)
      .run();
    await admin.api.brain.addRecords([
      clerks(kickoffOf(legal), 4),
      lead(kickoffOf(legal), "General counsel"),
      clerks(own(tax), 4),
      lead(own(tax), "Tax lead"),
      // Added later for an earlier day: never the newest.
      clerks(kickoffOf(audit), 9, yesterday),
    ]);

    const read = await admin.api.brain.read();
    // The file's other tests share the database and read every team: the
    // team records go again.
    await env.DB.prepare("DELETE FROM brain_records WHERE body LIKE ?")
      .bind(`%${tag}%`)
      .run();
    const of = (name: string) => {
      const teams = read.teams.filter((team) => team.name === name);
      return {
        teams: teams.map(({ id }) => id === own(name)),
        clerks: teams.flatMap(({ counts }) =>
          counts.flatMap(
            ({ roles }) => roles?.map(({ people }) => people) ?? []
          )
        ),
        lead: teams[0]?.stakeholders.at(-1)?.role,
        who: read.sources.find(({ id }) => id === `${own(name)}-clerk`)?.who,
      };
    };

    expect(names.map(of)).toStrictEqual([
      // Four clerks, added last: naming one would point at them.
      {
        teams: [true],
        clerks: [5, 4],
        lead: "General counsel",
        who: undefined,
      },
      { teams: [true], clerks: [5, 4], lead: "Tax lead", who: undefined },
      { teams: [true], clerks: [9, 4], lead: undefined, who: undefined },
    ]);
  });

  it("reads a team's count from the roster and an admin's records by when each came in, of one day too, so a count the roster replaced never names a role", async () => {
    const admin = await signedInApi(idp, "admin");
    const member = await signedInApi(idp, "user");
    const tag = unique();
    // Names no other test's teams take. The kickoff names Legal alone.
    const legal = `Legal ${tag}`;
    const tax = `Tax ${tag}`;
    await bringInKickoff(
      {},
      {
        ...kickoffReading,
        teams: [{ name: legal, does: "Contracts", people: 0 }],
      },
      `${kickoffTranscript}
Anna (CEO): ${legal} keeps its own clerks.`
    );
    const teamOf = async (name: string): Promise<string> => {
      const { teams } = await admin.api.brain.read();
      return teams.find((team) => team.name === name)?.id ?? "";
    };
    const kickoffLegal = await teamOf(legal);
    const candidate = `cand-${tag}`;
    const list = `src-${tag}`;
    const clerks = (teamId: string, people: number): BrainRecordInput => ({
      type: "teamCount",
      id: `count-${unique()}`,
      teamId,
      sourceId: list,
      date: today(),
      people: 12,
      roles: [{ name: "Clerk", people }],
    });
    /** Five clerks of `teamId` telling `candidate`: it is heard. */
    const told = (teamId: string, name: string): BrainRecordInput[] =>
      Array.from({ length: 5 }, (_, index): BrainRecordInput[] => [
        {
          type: "source",
          id: `src-${tag}-${name}-${index}`,
          kind: "interview",
          title: `${name} clerk interview ${index}`,
          date: today(),
          who: "Clerk",
          teamIds: [teamId],
        },
        {
          type: "statement",
          id: `st-${tag}-${name}-${index}`,
          kind: "blocker",
          text: `${name} clerk ${index} waits for a signature.`,
          sourceId: `src-${tag}-${name}-${index}`,
          teamIds: [teamId],
          toolIds: [],
          candidateId: candidate,
        },
      ]).flat();
    // Five clerks in the kickoff's Legal, as an admin counted them.
    await admin.api.brain.addRecords([
      {
        type: "source",
        id: list,
        kind: "import",
        title: "Clerk counts",
        date: today(),
        teamIds: [],
      },
      { type: "candidate", id: candidate, name: `Signing ${tag}` },
      clerks(kickoffLegal, 5),
      ...told(kickoffLegal, "legal"),
    ]);
    // Later that day the admin confirms the roster: four clerks in Legal,
    // which the kickoff's Legal joins, and four in Tax.
    const fourClerks = (team: "legal" | "tax") =>
      Array.from({ length: 4 }, (_, index) => ({
        id: `${team}-${tag}-${index}`,
        name: `Clerk ${index}`,
        team: `${team}-${tag}`,
        title: "Clerk",
      }));
    await admin.api.onboarding.confirmRoster(
      await teamsMade({
        teams: [
          { id: `legal-${tag}`, name: legal, lead: null },
          { id: `tax-${tag}`, name: tax, lead: null },
        ],
        people: [...fourClerks("legal"), ...fourClerks("tax")],
      })
    );
    // Later still, an admin counts five clerks in Tax.
    const rosterTax = await teamOf(tax);
    await admin.api.brain.addRecords([
      clerks(rosterTax, 5),
      ...told(rosterTax, "tax"),
    ]);

    const [read, work] = await Promise.all([
      admin.api.brain.read(),
      member.api.brain.work(candidate),
    ]);
    // The file's other tests share the database and read every team.
    await env.DB.prepare("DELETE FROM brain_records WHERE body LIKE ?")
      .bind(`%${tag}%`)
      .run();
    const of = (name: string, key: string) => {
      const teams = read.teams.filter((team) => team.name === name);
      return {
        teams: teams.map(({ id }) => id.startsWith("onb-kt-")),
        clerks: teams.flatMap(({ counts }) =>
          counts.flatMap(
            ({ roles }) => roles?.map(({ people }) => people) ?? []
          )
        ),
        who: read.sources
          .filter(({ id }) => id.startsWith(`src-${tag}-${key}-`))
          .map((source) => source.who ?? null),
        by: [
          ...new Set(
            work.sentences
              .filter(({ by }) => by?.team === name)
              .map(({ by }) => JSON.stringify(by))
          ),
        ],
      };
    };

    expect([of(legal, "legal"), of(tax, "tax")]).toStrictEqual([
      // The roster's four came in after the admin's five: naming a clerk
      // would point at one of four.
      {
        teams: [false],
        clerks: [5, 4],
        who: Array.from({ length: 5 }, () => null),
        by: [JSON.stringify({ team: legal, role: null })],
      },
      // The admin's five came in after the roster's four.
      {
        teams: [false],
        clerks: [4, 5],
        who: Array.from({ length: 5 }, () => "Clerk"),
        by: [JSON.stringify({ team: tax, role: "Clerk" })],
      },
    ]);
  });

  it("shows no team of the kickoff once the admin deletes it, the roster's teams alone", async () => {
    const admin = await signedInApi(idp, "admin");
    const member = await signedInApi(idp, "user");
    await admin.api.onboarding.confirmRoster(await teamsMade(roster));
    await bringInKickoff();
    const before = await member.api.brain.read();

    await admin.api.onboarding.deleteKickoff();
    const asAdmin = await admin.api.brain.read();
    const asMember = await member.api.brain.read();

    expect({
      before: before.teams.map(({ name }) => name),
      admin: asAdmin.teams.map(({ name, sourceId, counts }) => ({
        name,
        sourceId,
        sources: [...new Set(counts.map((count) => count.sourceId))],
      })),
      member: asMember.teams.map(({ name, sourceId, counts }) => ({
        name,
        sourceId,
        sources: [...new Set(counts.map((count) => count.sourceId))],
      })),
      vision: asMember.vision.sourceId,
    }).toStrictEqual({
      before: ["Finance", "Legal"],
      admin: [
        { name: "Finance", sourceId: "src-roster", sources: ["src-roster"] },
        {
          name: "Operations",
          sourceId: "src-roster",
          sources: ["src-roster"],
        },
      ],
      // The confirmed roster's team taking part, not the one switched off.
      member: [
        { name: "Finance", sourceId: "src-roster", sources: ["src-roster"] },
      ],
      vision: "",
    });
  });

  it("names a kickoff team's statement as the roster team it joined, once the roster names it", async () => {
    const admin = await signedInApi(idp, "admin");
    // The kickoff names Legal, as its transcript does; the roster doesn't
    // yet.
    const name = "Legal";
    await admin.api.onboarding.saveRoster(await teamsMade(roster));
    await bringInKickoff(
      {},
      { ...kickoffReading, teams: [{ name, does: "Contracts", people: 3 }] }
    );
    const before = await admin.api.brain.read();
    const kickoffTeam = before.teams.find((team) => team.name === name);
    const source = `src-${unique()}`;
    await admin.api.brain.addRecords([
      {
        type: "source",
        id: source,
        kind: "interview",
        title: "Legal interview",
        date: today(),
      },
      {
        type: "statement",
        id: `${source}-st`,
        kind: "blocker",
        text: "Contracts wait for a signature.",
        sourceId: source,
        teamIds: [kickoffTeam?.id ?? ""],
      },
    ]);
    // The roster names the team too: the kickoff's joins it.
    await admin.api.onboarding.saveRoster(
      await teamsMade({
        teams: [{ id: "legal-team", name, lead: "lex" }],
        people: [{ id: "lex", name: "Lex", team: "legal-team", title: "" }],
      })
    );
    const after = await admin.api.brain.read();
    const joined = after.teams.filter((team) => team.name === name);
    const statement = after.statements.find(({ id }) => id === `${source}-st`);

    expect({
      kickoffTeam: kickoffTeam?.id.startsWith("onb-kt-"),
      joined: joined.map(({ id }) => id.startsWith("onb-kt-")),
      // The statement names the team that is read, never the one joined.
      statementTeams: statement?.teamIds.map((id) => id === joined[0]?.id),
    }).toStrictEqual({
      kickoffTeam: true,
      joined: [false],
      statementTeams: [true],
    });
  });

  it("gives the brain the kickoff as it is once saves overlap, the newest transcript's records alone", async () => {
    const member = await signedInApi(idp, "user");
    const store = onboardingStore(env);
    // Two readings, each of a team its transcript names, as the store
    // keeps them.
    await bringInKickoff(
      {},
      {
        ...kickoffReading,
        teams: [{ name: "Finance", does: "Work", people: 2 }],
      }
    );
    const finance = await store.kickoff();
    await bringInKickoff(
      {},
      { ...kickoffReading, teams: [{ name: "Legal", does: "Work", people: 4 }] }
    );
    const legal = await store.kickoff();
    // Two saves at once, as two staff bringing a transcript in.
    const mark = await store.purgeMark();
    const by = { type: "system" } as const;
    const readings = [finance.reading, legal.reading].flatMap((each) =>
      each === null ? [] : [each]
    );
    await Promise.all(
      readings.map(
        async (reading) =>
          await store.saveKickoff(
            { transcript: kickoffTranscript, fileName: null, reading },
            by,
            mark
          )
      )
    );
    const kept = await store.kickoff();
    const { teams } = await member.api.brain.read();

    expect(
      kickoffTeams(teams).filter(
        (each) => each === "Finance" || each === "Legal"
      )
    ).toStrictEqual((kept.reading?.teams ?? []).map(({ name }) => name));
  });

  it("leaves room for a kickoff brought in again and again: retired records take none", async () => {
    const member = await signedInApi(idp, "user");
    const store = onboardingStore(env);
    await bringInKickoff();
    const { reading } = await store.kickoff();
    // More teams, over all the transcripts, than the brain keeps of a type.
    const names = Array.from({ length: 30 }, (_, at) => `Desk ${at + 1}`);
    const saves = 20;
    for (let save = 0; save < saves; save += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one transcript after another
      await store.saveKickoff(
        {
          transcript: `${kickoffTranscript}\nAnna (CEO): Take ${save}.`,
          fileName: null,
          reading: {
            ...(reading ?? { fields: {}, ask: {}, teams: [] }),
            teams: names.map((name) => ({ name, does: "Work", people: 2 })),
          },
        },
        { type: "system" },
        // oxlint-disable-next-line no-await-in-loop -- read as each save begins
        await store.purgeMark()
      );
    }
    const { teams } = await member.api.brain.read();

    expect(
      kickoffTeams(teams).filter((name) => names.includes(name))
    ).toHaveLength(names.length);
  });
});
