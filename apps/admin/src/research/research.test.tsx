// @vitest-environment happy-dom
import type {
  AnonymousBenchmark,
  InterviewerVersion,
  LabCommand,
  LabDetail,
  LabResult,
  LabRow,
  PersonaVersion,
  ResearchSettings,
} from "@grasp-os/shared/interview-lab";
import { describe, expect, it } from "vite-plus/test";

import { act, openAdmin, settle } from "../../test/app.tsx";

const personaId = "0f5a4a9e-7a4f-4e57-9d43-3c2f7f4c1a10";
const revisionOne: PersonaVersion = {
  id: personaId,
  version: 1,
  createdAt: 50,
  archived: false,
  name: "Ines",
  title: "Controller",
  company: "Northwind",
  team: "Finance",
  kind: "own",
  background: "Runs the monthly close.",
  facts: ["Closes the books on day five", "Approves every refund"],
};
const revisionTwo: PersonaVersion = {
  ...revisionOne,
  version: 2,
  createdAt: 60,
  facts: [...revisionOne.facts, "Reports to the CFO"],
};
const settings: ResearchSettings = {
  paused: false,
  publicRegistration: false,
  versions: [],
  retentionDays: 90,
  dailyLimit: 100,
};
const row: LabRow = {
  id: "94787f3f-5e86-421d-8755-175f6df5fd89",
  name: "Maya",
  team: "Finance",
  title: "",
  company: "Acme",
  locale: "en",
  kind: "own",
  version: "Stephen v1",
  retentionDays: 30,
  status: "completed",
  createdAt: 100,
  completedAt: 200,
  expiresAt: 300,
  durationMs: 60_000,
  rating: 4,
  facts: 1,
  corrections: 1,
  turns: 1,
  review: {
    coverage: "good",
    flow: "mixed",
    understanding: "good",
    problems: ["circled"],
  },
};
const interview: LabDetail = {
  ...row,
  agent: "test",
  build: "build",
  grader: "mistral-large-4-0",
  access: [],
  consentAt: 120,
  feedback: "It felt repetitive.",
  notes: [],
  corrected: ["f1"],
  lineTimes: [120, 130],
  findings: [{ line: 0, suggestion: "Ask about timing instead." }],
  reviewStatus: "ready",
  progress: {
    person: "completed",
    told: true,
    mode: "type",
    phase: "readback",
    wants: "end",
    startedAt: 120,
    confirmed: 1,
    adding: false,
    addedAt: 0,
    lines: [
      { from: "stephen", text: "Who signs off?" },
      { from: "person", text: "My manager." },
    ],
    facts: [
      {
        id: "f1",
        tag: "step",
        text: "Manager approval",
        record: "Manager approval",
        agreed: true,
      },
    ],
  },
};

// A persona interview: one revision, one variant, one interviewer version.
const played = (
  id: string,
  version: number,
  variant: "open" | "reserved" | "distracted",
  interviewer: string,
  score: number
): LabRow => ({
  ...row,
  id,
  name: `Participant ${id.slice(0, 4)}`,
  version: interviewer,
  persona: { id: personaId, version, variant },
  personaName: "Ines",
  score,
});

// An interviewer version as staff added it.
const interviewer = (label: string): InterviewerVersion => ({
  label,
  agentId: "agent_test",
  promptVersion: "prompt-1",
  model: "model-1",
  voice: "voice-1",
  conversationSettings: "settings-1",
  providerRecordingOff: true,
  providerRetentionDays: 30,
  createdAt: 1,
  createdBy: "researcher@grasp.test",
  archivedAt: null,
  archivedBy: null,
});

// Answers the Research pages' reads; `answer` answers the rest first.
const research =
  (
    {
      rows = [],
      personas = [revisionTwo, revisionOne],
      current = settings,
      benchmarks = [],
      versions = ["Stephen v1", "Stephen v2"],
      enrollmentConfigured = true,
    }: {
      rows?: LabRow[];
      personas?: PersonaVersion[];
      current?: ResearchSettings;
      benchmarks?: AnonymousBenchmark[];
      versions?: string[];
      enrollmentConfigured?: boolean;
    },
    answer: (command: LabCommand) => LabResult | null = () => null
  ) =>
  (command: LabCommand): LabResult => {
    const answered = answer(command);
    if (answered !== null) {
      return answered;
    }
    if (command.action === "list") {
      return { type: "list", rows, before: null };
    }
    if (command.action === "research") {
      return {
        type: "research",
        personas,
        settings: current,
        benchmarks,
        versions: versions.map(interviewer),
        enrollmentConfigured,
      };
    }
    return { type: "done" };
  };

// A button's accessible name: its label, or its words without the status
// words a button keeps hidden until it shows them.
const nameOf = (button: HTMLButtonElement) => {
  const label = button.getAttribute("aria-label");
  if (label !== null) {
    return label;
  }
  const copy = button.cloneNode(true);
  if (!(copy instanceof HTMLElement)) {
    return "";
  }
  for (const hidden of copy.querySelectorAll('[aria-hidden="true"]')) {
    hidden.remove();
  }
  return copy.textContent.trim();
};

const press = async (name: string) => {
  const scope =
    document.querySelector('[role="dialog"], [role="alertdialog"]') ?? document;
  const button = [...scope.querySelectorAll("button")].find(
    (element) => nameOf(element) === name
  );
  if (!button) {
    throw new Error(`Missing button: ${name}`);
  }
  await act(() => {
    button.click();
  });
  await settle();
};

const selectOf = (selector: string): HTMLSelectElement => {
  const element = document.querySelector(selector);
  if (!(element instanceof HTMLSelectElement)) {
    throw new TypeError(`Missing ${selector}`);
  }
  return element;
};

// Types into an input or a text area as a person does, through React.
const type = async (selector: string | Element, value: string) => {
  const element =
    typeof selector === "string" ? document.querySelector(selector) : selector;
  if (!(
    element instanceof HTMLInputElement ||
    element instanceof HTMLTextAreaElement
  )) {
    throw new TypeError(
      `Missing ${typeof selector === "string" ? selector : "field"}`
    );
  }
  await act(() => {
    Reflect.getOwnPropertyDescriptor(
      Object.getPrototypeOf(element),
      "value"
    )?.set?.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

const choose = async (selector: string | Element, value: string) => {
  const select = typeof selector === "string" ? selectOf(selector) : selector;
  if (!(select instanceof HTMLSelectElement)) {
    throw new TypeError("Not a select");
  }
  await act(() => {
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
};

// The editor's row of the fact with these words: its fact, topic, depth and
// remove button.
const factRow = (words: string) => {
  const fact = [
    ...document.querySelectorAll<HTMLInputElement>(
      '[role="dialog"] input[aria-label="Fact"]'
    ),
  ].find((input) => input.value === words);
  let holder = fact?.parentElement ?? null;
  while (
    holder !== null &&
    holder.querySelector('select[aria-label="Topic"]') === null
  ) {
    holder = holder.parentElement;
  }
  if (fact === undefined || holder === null) {
    throw new Error(`Missing fact: ${words}`);
  }
  const part = (selector: string) => {
    const found = holder.querySelector(selector);
    if (found === null) {
      throw new Error(`Missing ${selector} of ${words}`);
    }
    return found;
  };
  return {
    fact,
    topic: part('select[aria-label="Topic"]'),
    depth: part('select[aria-label="Depth"]'),
    remove: async () => {
      const button = part('button[aria-label="Remove fact"]');
      await act(() => {
        if (button instanceof HTMLElement) {
          button.click();
        }
      });
      await settle();
    },
  };
};

// The words of one topic of the persona's facts as the page shows them.
const topicText = (name: string) =>
  document.querySelector(`main section[aria-label="${name}"]`)?.textContent ??
  "";

// The Recording column of the interview row with this name.
const recordingCell = (name: string) =>
  [...document.querySelectorAll("tr")]
    .find((each) => each.textContent.includes(name))
    ?.querySelectorAll("td, th")[4]?.textContent;

// What the page shows that `expected` lists, so one assertion names every miss.
const missing = (shown: string, expected: string[]) =>
  expected.filter((words) => !shown.includes(words));

// One figure of each variant's column, by its term.
const matrix = (term: string) =>
  Object.fromEntries(
    ["Open", "Reserved", "Distracted"].map((variant) => {
      const terms = document.querySelectorAll(
        `[aria-label="${variant} variant"] dt`
      );
      const shown = [...terms].find((each) => each.textContent === term);
      return [variant, shown?.nextElementSibling?.textContent ?? ""];
    })
  );

// An own-work interview, started and maybe completed.
const ownWork = (index: number, completed: boolean): LabRow => ({
  ...row,
  id: `b${String(index).padStart(7, "0")}-0000-4000-8000-000000000000`,
  status: completed ? "completed" : "started",
  completedAt: completed ? 200 : null,
  score: completed ? 50 : undefined,
});

// One figure of the own-work results, by its term.
const ownFigure = (term: string) =>
  [...document.querySelectorAll('[aria-label="Own work results"] dt')].find(
    (each) => each.textContent === term
  )?.nextElementSibling?.textContent;

// The latest version's cell of the comparison's measure with this label.
const measure = (label: string) =>
  [...document.querySelectorAll("tbody tr")].find(
    (each) => each.firstElementChild?.textContent === label
  )?.lastElementChild?.textContent;

describe("Research", () => {
  it("compares weighted discovery and filters the matrix on both role estimates", async () => {
    const roleReview = {
      adherence: "consistent",
      consistency: "consistent",
      supported: 1,
      unsupported: 0,
      uncertain: 0,
      volunteered: 0,
      prompted: 1,
      probed: 0,
      unclassified: 0,
    } as const;
    const rows: LabRow[] = [
      {
        ...played(
          "a1000000-0000-4000-8000-000000000001",
          1,
          "open",
          "Stephen v1",
          80
        ),
        weightedScore: 70,
        roleReview,
      },
      {
        ...played(
          "a2000000-0000-4000-8000-000000000002",
          1,
          "reserved",
          "Stephen v1",
          40
        ),
        weightedScore: 30,
        roleReview: { ...roleReview, consistency: "different" },
      },
    ];
    await openAdmin("/research", { manageInterview: research({ rows }) });
    await choose('select[name="results-persona"]', `${personaId}:1`);
    await choose('select[name="results-version"]', "Stephen v1");
    expect(matrix("Weighted score")).toStrictEqual({
      Open: "70 / 100 (1)",
      Reserved: "30 / 100 (1)",
      Distracted: "No scores yet",
    });
    expect(matrix("Matched style").Open).toBe("1 of 1");
    await choose('select[name="results-role"]', "assigned");
    expect(matrix("Completed")).toStrictEqual({
      Open: "1 of 1",
      Reserved: "No interviews yet",
      Distracted: "No interviews yet",
    });
    await choose('select[name="results-persona"]', `${personaId}:2`);
    expect(document.querySelector('select[name="results-role"]')).toBeNull();
  });

  it("compares the three variants of one persona revision with one interviewer version, never mixing results", async () => {
    const rows = [
      played(
        "a1000000-0000-4000-8000-000000000001",
        1,
        "open",
        "Stephen v1",
        80
      ),
      played(
        "a2000000-0000-4000-8000-000000000002",
        1,
        "reserved",
        "Stephen v1",
        40
      ),
      played(
        "a3000000-0000-4000-8000-000000000003",
        2,
        "open",
        "Stephen v1",
        10
      ),
      played(
        "a4000000-0000-4000-8000-000000000004",
        1,
        "open",
        "Stephen v2",
        99
      ),
    ];
    const page = await openAdmin("/research", {
      manageInterview: research({ rows }),
    });
    await choose('select[name="results-persona"]', `${personaId}:1`);
    await choose('select[name="results-version"]', "Stephen v1");
    expect(
      missing(page.main(), [
        "Every column uses this revision’s data",
        "Same persona data, revision 1",
      ])
    ).toStrictEqual([]);
    expect(matrix("Average raw score")).toStrictEqual({
      Open: "80 / 100 (1)",
      Reserved: "40 / 100 (1)",
      Distracted: "No scores yet",
    });
    await choose('select[name="results-persona"]', `${personaId}:2`);
    expect(matrix("Average raw score")).toStrictEqual({
      Open: "10 / 100 (1)",
      Reserved: "No scores yet",
      Distracted: "No scores yet",
    });
    await choose('select[name="results-persona"]', `${personaId}:1`);
    await choose('select[name="results-version"]', "Stephen v2");
    expect(matrix("Average raw score")).toStrictEqual({
      Open: "99 / 100 (1)",
      Reserved: "No scores yet",
      Distracted: "No scores yet",
    });
    expect(matrix("Completed")).toStrictEqual({
      Open: "1 of 1",
      Reserved: "No interviews yet",
      Distracted: "No interviews yet",
    });
  });

  it("counts what expired interviews left in every comparison, never as an interview", async () => {
    const archived = (
      variant: "open" | "reserved",
      score: number
    ): AnonymousBenchmark => ({
      version: "Stephen v1",
      locale: "de",
      kind: "own",
      persona: { id: personaId, version: 1, variant },
      personaName: "Ines",
      score,
      rating: 2,
      facts: 1,
      corrections: 0,
      durationMs: 60_000,
      review: null,
      month: "2026-11",
    });
    const benchmarks = [archived("open", 40), archived("reserved", 60)];
    const manageInterview = research({
      rows: [
        played(
          "a1000000-0000-4000-8000-000000000001",
          1,
          "open",
          "Stephen v1",
          80
        ),
      ],
      benchmarks,
    });
    const page = await openAdmin("/research", { manageInterview });
    await choose('select[name="results-persona"]', `${personaId}:1`);
    await choose('select[name="results-version"]', "Stephen v1");
    expect({
      score: matrix("Average raw score"),
      completed: matrix("Completed"),
      expired: matrix("Expired, kept as statistics"),
      rating: matrix("Average rating"),
    }).toStrictEqual({
      score: {
        Open: "60 / 100 (2)",
        Reserved: "60 / 100 (1)",
        Distracted: "No scores yet",
      },
      completed: {
        Open: "1 of 1",
        Reserved: "No current invites",
        Distracted: "No interviews yet",
      },
      expired: {
        Open: "1 completed",
        Reserved: "1 completed",
        Distracted: "",
      },
      rating: {
        Open: "3.0 / 5 (2)",
        Reserved: "2.0 / 5 (1)",
        Distracted: "Unrated",
      },
    });
    expect(
      missing(page.main(), [
        "also count 2 completed interviews that expired, kept only as anonymous statistics. Completion rates count current invites only.",
        "German",
      ])
    ).toStrictEqual([]);
    expect(
      document.querySelector('[aria-label="Where interviews stand"]')
        ?.textContent
    ).toContain("Invites1");
    expect(document.querySelector('option[value="2026-11"]')).not.toBeNull();
    await openAdmin("/research/interviews", { manageInterview });
    expect(
      [...document.querySelectorAll("tbody tr")].map((each) =>
        each.textContent.includes("Ines · Open")
      )
    ).toStrictEqual([true]);
  });

  it("keeps completion rates to current invites while expired interviews still count in the averages", async () => {
    const archived: AnonymousBenchmark = {
      version: "Stephen v1",
      locale: "en",
      kind: "own",
      score: 90,
      rating: 4,
      facts: 1,
      corrections: 0,
      durationMs: 60_000,
      review: null,
      month: "2026-11",
    };
    const page = await openAdmin("/research", {
      manageInterview: research({
        rows: Array.from({ length: 10 }, (_, index) =>
          ownWork(index, index < 6)
        ),
        benchmarks: Array.from({ length: 4 }, () => archived),
      }),
    });
    await choose('select[name="results-persona"]', "none");
    await choose('select[name="results-version"]', "Stephen v1");
    expect({
      completed: ownFigure("Completed"),
      expired: ownFigure("Expired, kept as statistics"),
      score: ownFigure("Average raw score"),
      compared: measure("Completed"),
      comparedExpired: measure("Expired, kept as statistics"),
      corrected: measure("Participant corrected facts"),
      nan: page.main().includes("NaN"),
    }).toStrictEqual({
      completed: "6 of 10",
      expired: "4 completed",
      score: "66 / 100 (10)",
      compared: "6 of 10started, current",
      comparedExpired: "4 completed",
      corrected: "6 of 106 corrections",
      nan: false,
    });
  });

  it("shows only what expired interviews left when no invite is current", async () => {
    const page = await openAdmin("/research", {
      manageInterview: research({
        benchmarks: [
          {
            version: "Stephen v1",
            locale: "en",
            kind: "own",
            persona: { id: personaId, version: 1, variant: "open" },
            personaName: "Ines",
            score: 80,
            rating: null,
            facts: 1,
            corrections: 0,
            durationMs: 0,
            review: null,
            month: "2026-11",
          },
        ],
      }),
    });
    await choose('select[name="results-persona"]', `${personaId}:1`);
    await choose('select[name="results-version"]', "Stephen v1");
    expect({
      nan: page.main().includes("NaN"),
      broken: [...document.querySelectorAll("main a")]
        .map((link) => link.getAttribute("href") ?? "")
        .filter((href) => href === "" || href.includes("undefined")),
      completed: matrix("Completed"),
      score: matrix("Average raw score").Open,
      stand: document
        .querySelector('[aria-label="Where interviews stand"]')
        ?.textContent?.includes("No invites yet"),
      missing: missing(page.main(), [
        "also count 1 completed interview that expired",
        "Interviewer versions compared",
      ]),
    }).toMatchObject({
      nan: false,
      broken: [],
      completed: {
        Open: "No current invites",
        Reserved: "No interviews yet",
        Distracted: "No interviews yet",
      },
      score: "80 / 100 (1)",
      stand: true,
      missing: [],
    });
  });

  it("saves an edit of a revision without topics as a new revision, still without topics, and keeps every earlier one readable", async () => {
    const saved: LabCommand[] = [];
    let personas = [revisionOne];
    const page = await openAdmin(`/research/personas?persona=${personaId}`, {
      manageInterview: (command: LabCommand) =>
        research({ personas }, (asked) => {
          if (asked.action === "savePersona") {
            saved.push(asked);
            personas = [
              { ...revisionOne, ...asked.persona, version: 2, createdAt: 70 },
              revisionOne,
            ];
            return { type: "done" };
          }
          return null;
        })(command),
    });
    expect(
      missing(page.main(), ["Revision 1", "results show the raw score only"])
    ).toStrictEqual([]);
    await press("Edit persona");
    expect(
      missing(page.text(), ["Saving creates revision 2", "Without topic · 2"])
    ).toStrictEqual([]);
    await type(
      factRow("Approves every refund").fact,
      "  Approves every refund "
    );
    await press("Responsibilities");
    await press("Add fact");
    await type(factRow("").fact, "Reports to the CFO");
    await press("Save new revision");
    expect(page.text()).toContain("Choose a topic for each fact without one.");
    await factRow("Reports to the CFO").remove();
    // A fact left blank is not saved, so it needs no topic.
    await press("Add fact");
    await press("Save new revision");
    expect(saved).toStrictEqual([
      {
        action: "savePersona",
        id: personaId,
        version: 1,
        persona: {
          name: "Ines",
          title: "Controller",
          company: "Northwind",
          team: "Finance",
          kind: "own",
          background: "Runs the monthly close.",
          facts: ["Closes the books on day five", "Approves every refund"],
        },
      },
    ]);
    expect(missing(page.main(), ["Revision 2", "Revision 1 ·"])).toStrictEqual(
      []
    );
  });

  it("files each fact under a topic and a depth, keeps them with their fact through every edit and shows them by topic", async () => {
    const saved: LabCommand[] = [];
    let personas = [revisionOne];
    const page = await openAdmin(`/research/personas?persona=${personaId}`, {
      manageInterview: (command: LabCommand) =>
        research({ personas }, (asked) => {
          if (asked.action === "savePersona") {
            saved.push(asked);
            personas = [
              { ...revisionOne, ...asked.persona, version: 2, createdAt: 70 },
              revisionOne,
            ];
            return { type: "done" };
          }
          return null;
        })(command),
    });
    await press("Edit persona");
    await choose(factRow("Closes the books on day five").topic, "workflow");
    await choose(factRow("Approves every refund").topic, "exceptions");
    expect(page.text()).not.toContain("Without topic");
    await choose(factRow("Approves every refund").depth, "operational");
    await press("Add fact");
    await type(factRow("").fact, "Reports to the CFO");
    await choose(factRow("Reports to the CFO").depth, "hidden");
    await factRow("Closes the books on day five").remove();
    await press("Save new revision");
    expect(saved).toMatchObject([
      {
        persona: {
          facts: ["Approves every refund", "Reports to the CFO"],
          factGuides: [
            { topic: "exceptions", depth: "operational" },
            { topic: "responsibilities", depth: "hidden" },
          ],
        },
      },
    ]);
    expect({
      responsibilities: topicText("Responsibilities"),
      exceptions: topicText("Exceptions"),
    }).toStrictEqual({
      responsibilities: "Responsibilities · 1Reports to the CFOHidden · 3×",
      exceptions: "Exceptions · 1Approves every refundOperational · 2×",
    });
    await press("Edit persona");
    expect(
      missing(page.text(), ["Responsibilities · 1", "Exceptions · 1"])
    ).toStrictEqual([]);
    expect(page.text()).not.toContain("Without topic");
  });

  it("removes a persona only after confirmation and keeps it listed as removed", async () => {
    let personas = [revisionOne];
    const archived: LabCommand[] = [];
    const page = await openAdmin(`/research/personas?persona=${personaId}`, {
      manageInterview: (command: LabCommand) =>
        research({ personas }, (asked) => {
          if (asked.action === "archivePersona") {
            archived.push(asked);
            personas = [{ ...revisionOne, archived: true }];
            return { type: "done" };
          }
          return null;
        })(command),
    });
    await press("Remove persona");
    await press("Cancel");
    expect(archived).toStrictEqual([]);
    await press("Remove persona");
    await press("Remove persona");
    expect(archived).toStrictEqual([
      { action: "archivePersona", id: personaId, version: 1 },
    ]);
    expect(page.main()).toContain("Removed");
    expect(page.main()).not.toContain("Edit persona");
  });

  it("spreads a batch of email invitations evenly over the three variants of the current revision", async () => {
    const sent: LabCommand[] = [];
    const page = await openAdmin("/research/interviews", {
      manageInterview: research({}, (command) => {
        if (command.action === "email") {
          sent.push(command);
          return {
            type: "delivery",
            sent: command.emails.length,
            failed: 0,
          };
        }
        return null;
      }),
    });
    await press("Invite by email");
    await type(
      'textarea[name="emails"]',
      "a@acme.test\nb@acme.test, c@acme.test\nd@acme.test A@acme.test"
    );
    await choose('select[name="persona"]', personaId);
    await type('textarea[name="message"]', "Thanks for helping.");
    await press("Send invitations");
    const invite = {
      name: "Ines",
      company: "Northwind",
      team: "Finance",
      title: "Controller",
      kind: "own",
      locale: "en",
      version: "Stephen v1",
      retentionDays: 90,
    };
    const persona = (variant: string) => ({
      id: personaId,
      version: 2,
      variant,
    });
    expect(sent).toStrictEqual([
      {
        action: "email",
        message: "Thanks for helping.",
        emails: ["a@acme.test", "d@acme.test"],
        invite: { ...invite, persona: persona("open") },
      },
      {
        action: "email",
        message: "Thanks for helping.",
        emails: ["b@acme.test"],
        invite: { ...invite, persona: persona("reserved") },
      },
      {
        action: "email",
        message: "Thanks for helping.",
        emails: ["c@acme.test"],
        invite: { ...invite, persona: persona("distracted") },
      },
    ]);
    expect(page.text()).toContain("4 invitations sent");
  });

  it("creates a personal link from a name and the configured defaults, then discards it", async () => {
    const link = `https://research.test/interviews/${row.id}#example`;
    const page = await openAdmin("/research/interviews", {
      manageInterview: research({}, (command) =>
        command.action === "create"
          ? {
              type: "created",
              url: link,
              id: row.id,
            }
          : null
      ),
    });
    await press("Personal link");
    await type('input[name="name"]', "Maya");
    await press("Create link");
    expect(page.calls.map((call) => call.data)).toContainEqual({
      action: "create",
      invite: {
        name: "Maya",
        team: "",
        title: "",
        company: "",
        kind: "own",
        version: "Stephen v1",
        locale: "en",
        retentionDays: 90,
      },
    });
    expect(page.text()).toContain("Personal link ready");
    await press("Copy link");
    await expect(navigator.clipboard.readText()).resolves.toBe(link);
    await press("Done");
    expect(page.html()).not.toContain(link);
  });

  it("filters interviews by persona and version and offers no invite while paused", async () => {
    const page = await openAdmin("/research/interviews", {
      manageInterview: research({
        rows: [
          row,
          played(
            "a1000000-0000-4000-8000-000000000001",
            1,
            "open",
            "Stephen v2",
            80
          ),
        ],
        current: { ...settings, paused: true },
      }),
    });
    expect(
      missing(page.main(), ["Research is paused", "Ines · Open"])
    ).toStrictEqual([]);
    expect(
      [...document.querySelectorAll("button")].find(
        (button) => button.textContent.trim() === "Invite by email"
      )?.disabled
    ).toBeTruthy();
    await choose('select[aria-label="Filter by persona"]', "own");
    expect(missing(page.main(), ["Maya", "Ines · Open"])).toStrictEqual([
      "Ines · Open",
    ]);
    await choose('select[aria-label="Filter by persona"]', "");
    await choose('select[aria-label="Filter by version"]', "Stephen v2");
    expect(page.main()).not.toContain("Maya");
  });

  it("says per interview whether recording is required and how much audio it kept", async () => {
    await openAdmin("/research/interviews", {
      manageInterview: research({
        rows: [
          {
            ...row,
            id: "a1000000-0000-4000-8000-000000000011",
            name: "Ana",
            recordingRequired: true,
            recordedMs: 540_000,
          },
          { ...row, id: "a1000000-0000-4000-8000-000000000012", name: "Ben" },
          {
            ...row,
            id: "a1000000-0000-4000-8000-000000000013",
            name: "Cas",
            recordingRequired: true,
            status: "started",
            completedAt: null,
            recordedMs: 0,
          },
          {
            ...row,
            id: "a1000000-0000-4000-8000-000000000014",
            name: "Dee",
            recordingRequired: true,
            status: "invited",
            completedAt: null,
          },
          // A row that doesn’t say, not agreed to yet: required, as its detail says.
          {
            ...row,
            id: "a1000000-0000-4000-8000-000000000015",
            name: "Eli",
            status: "opened",
            completedAt: null,
          },
        ],
      }),
    });
    expect(
      ["Ana", "Ben", "Cas", "Dee", "Eli"].map(recordingCell)
    ).toStrictEqual([
      "Required · 9 min of audio",
      "Optional · no audio kept",
      "Required · no audio yet",
      "Required",
      "Required",
    ]);
  });

  it("keeps the transcript of an interview its participant ended by removing the required recording, and lets staff delete it", async () => {
    const actions: string[] = [];
    const page = await openAdmin(`/research/interviews?interview=${row.id}`, {
      manageInterview: research({}, (command) => {
        if (command.action === "read") {
          return {
            type: "detail",
            interview: {
              ...interview,
              recordingRequired: true,
              status: "started",
              completedAt: null,
              configuration: {
                promptVersion: "prompt 3",
                model: "model",
                voice: "Ruth",
                conversationSettings: "",
                rubricRevision: "rubric 1",
                activeVersions: ["Stephen v1"],
                assignmentMode: "manual",
                recordingEnabled: true,
                trainingAllowed: false,
              },
            },
          };
        }
        if (command.action === "delete") {
          actions.push(command.action);
          return { type: "done" };
        }
        return null;
      }),
    });
    expect(
      missing(page.main(), [
        "Removed by the participant, which ended the interview",
        "The transcript stays until the interview is deleted.",
        "Who signs off?",
      ])
    ).toStrictEqual([]);
    await press("Delete interview");
    await press("Delete interview");
    expect(actions).toStrictEqual(["delete"]);
  });

  it("shows personal suggestions alongside the participant’s facts without a persona score", async () => {
    const page = await openAdmin(`/research/interviews?interview=${row.id}`, {
      manageInterview: () => ({
        type: "detail",
        interview: {
          ...interview,
          assessment: {
            score: null,
            discovered: ["Manager approval"],
            missed: [],
            suggestions: ["Map the approval steps."],
            pending: false,
          },
        },
      }),
    });
    expect(page.main()).toContain("Map the approval steps.");
    expect(page.main()).not.toContain("Persona results");
  });

  it("shows feedback, persona results and connects suggestions to transcript lines, saving notes on the intended turn", async () => {
    const notes: LabDetail["notes"] = [];
    const detail: LabDetail = {
      ...interview,
      persona: { id: personaId, version: 1, variant: "reserved" },
      personaVersion: revisionOne,
      assessment: {
        score: 50,
        discovered: ["Approves every refund"],
        missed: ["Closes the books on day five"],
        suggestions: ["Ask about the month-end calendar."],
        pending: false,
      },
    };
    const page = await openAdmin(`/research/interviews?interview=${row.id}`, {
      manageInterview: (command: LabCommand) => {
        if (command.action === "note") {
          notes.push({
            line: command.line,
            text: command.text,
            author: "Sam",
            at: 300,
          });
          return { type: "done" };
        }
        return { type: "detail", interview: { ...detail, notes } };
      },
    });
    expect(
      missing(page.main(), [
        "It felt repetitive.",
        "Reserved variant",
        "50 / 100",
        "Ask about the month-end calendar.",
      ])
    ).toStrictEqual([]);
    await press("Line 1");
    expect(document.activeElement?.textContent).toContain("Who signs off?");
    await press("Add note to line 2");
    await type("textarea", "Explore approval delays");
    await press("Save note");
    expect(notes).toMatchObject([{ line: 1, text: "Explore approval delays" }]);
    expect(page.main()).toContain("Explore approval delays");
  });

  it("resends an unused email invitation, waits for confirmation to revoke and returns to the list after deletion", async () => {
    const actions: string[] = [];
    let status: LabRow["status"] = "invited";
    const page = await openAdmin(`/research/interviews?interview=${row.id}`, {
      manageInterview: research({}, (command) => {
        if (command.action === "read") {
          return {
            type: "detail",
            interview: {
              ...interview,
              email: "maya@acme.test",
              delivery: "failed",
              consentAt: null,
              completedAt: null,
              status,
            },
          };
        }
        if (command.action === "list" || command.action === "research") {
          return null;
        }
        if (command.action === "revoke") {
          status = "revoked";
        }
        actions.push(command.action);
        return { type: "done" };
      }),
    });
    await press("Resend invitation");
    expect(actions).toStrictEqual(["resend"]);
    await press("Revoke link");
    await press("Cancel");
    expect(actions).toStrictEqual(["resend"]);
    await press("Revoke link");
    await press("Revoke link");
    expect(
      missing(page.main(), ["Revoked", "Email failed", "Resend invitation"])
    ).toStrictEqual(["Resend invitation"]);
    await press("Delete interview");
    await press("Delete interview");
    expect(actions).toStrictEqual(["resend", "revoke", "delete"]);
    expect(page.main()).toContain("No interviews yet");
  });

  it("explains why enabled enrollment is closed without mail or verification", async () => {
    const page = await openAdmin("/research/settings", {
      manageInterview: research({
        current: {
          ...settings,
          publicRegistration: true,
          versions: ["Stephen v1"],
        },
        versions: ["Stephen v1"],
        enrollmentConfigured: false,
      }),
    });
    expect(
      missing(page.main(), [
        "Enrollment closed",
        "Configure email, Turnstile and audio storage",
      ])
    ).toStrictEqual([]);
  });

  it("keeps enrollment closed when only retired versions are checked", async () => {
    const page = await openAdmin("/research/settings", {
      manageInterview: research({
        current: {
          ...settings,
          publicRegistration: true,
          versions: ["Retired"],
        },
      }),
    });
    expect(page.main()).toContain("Enrollment closed");
    const version = document.querySelector('[role="checkbox"]');
    if (!(version instanceof HTMLElement)) {
      throw new TypeError("Missing version");
    }
    await act(() => {
      version.click();
    });
    expect(page.main()).toContain("Enrollment open");
  });

  it("keeps public enrollment off by default and saves settings against what was read", async () => {
    const saved: LabCommand[] = [];
    const page = await openAdmin("/research/settings", {
      manageInterview: research({}, (command) => {
        if (command.action === "settings") {
          saved.push(command);
          return { type: "done" };
        }
        return null;
      }),
    });
    expect(
      missing(page.main(), ["Enrollment closed", "Public enrollment is off."])
    ).toStrictEqual([]);
    const [, enrollment] = document.querySelectorAll('[role="switch"]');
    const version = document.querySelector('[role="checkbox"]');
    if (
      !(enrollment instanceof HTMLElement) ||
      !(version instanceof HTMLElement)
    ) {
      throw new TypeError("Missing settings controls");
    }
    await act(() => {
      enrollment.click();
      version.click();
    });
    expect(page.main()).toContain("Enrollment open");
    await press("Save settings");
    expect(saved).toStrictEqual([
      {
        action: "settings",
        settings: {
          ...settings,
          publicRegistration: true,
          versions: ["Stephen v1"],
        },
        expected: settings,
      },
    ]);
  });

  it("recovers a failed read without offering an unconfigured interview", async () => {
    let available = false;
    const page = await openAdmin("/research/interviews", {
      manageInterview: (command: LabCommand) => {
        if (!available) {
          return { type: "error", message: "Sign in again." };
        }
        return command.action === "list"
          ? { type: "list", rows: [], before: null }
          : {
              type: "research",
              personas: [],
              settings,
              benchmarks: [],
              versions: [],
              enrollmentConfigured: false,
            };
      },
    });
    expect(page.main()).toContain("Sign in again.");
    available = true;
    await press("Try again");
    expect(page.main()).toContain("Configure an interviewer version");
    expect(
      [...document.querySelectorAll("button")].find(
        (button) => button.textContent.trim() === "Personal link"
      )?.disabled
    ).toBeTruthy();
  });

  it("retries a failed review and shows the new result", async () => {
    let failed = true;
    const page = await openAdmin(`/research/interviews?interview=${row.id}`, {
      manageInterview: (command: LabCommand) => {
        if (command.action === "review") {
          failed = false;
          return { type: "done" };
        }
        return {
          type: "detail",
          interview: failed
            ? {
                ...interview,
                review: null,
                findings: [],
                reviewStatus: "failed",
              }
            : interview,
        };
      },
    });
    await press("Run review again");
    expect(page.main()).toContain("Ask about timing instead.");
  });
});
