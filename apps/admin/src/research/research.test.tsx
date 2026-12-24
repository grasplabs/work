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
import { describe, expect, it, vi } from "vite-plus/test";

import { act, openAdmin, settle, until } from "../../test/app.tsx";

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
const expiredBenchmark = (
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

const agentField = "ElevenLabs agent";
const addDisabled = () =>
  document.querySelector<HTMLButtonElement>(
    '[role="dialog"] button[type="submit"]'
  )?.disabled;
const verifiedAgent = {
  agentId: "agent_test",
  promptVersion: "prompt-2",
  model: "model-2",
  voice: "voice-2",
  conversationSettings: "settings-2",
  providerRecordingOff: true,
  providerRetentionDays: 7,
  deleteTranscriptAndPii: true,
  zeroRetentionMode: false,
};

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
      invitationSetup = {
        verification: true,
        voice: true,
        audio: true,
        email: true,
      },
    }: {
      rows?: LabRow[];
      personas?: PersonaVersion[];
      current?: ResearchSettings;
      benchmarks?: AnonymousBenchmark[];
      versions?: (string | InterviewerVersion)[];
      enrollmentConfigured?: boolean;
      invitationSetup?: Extract<
        LabResult,
        { type: "research" }
      >["invitationSetup"];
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
        versions: versions.map((version) =>
          typeof version === "string" ? interviewer(version) : version
        ),
        enrollmentConfigured,
        invitationSetup,
      };
    }
    return { type: "done" };
  };

// The Research pages, their server functions answered by `manageInterview`:
// the list too, which the admin reads whole in one call (`readInterviews`),
// as the lab answers its own list command.
const openResearch = async (
  path: string,
  {
    manageInterview,
  }: {
    manageInterview: (command: LabCommand) => LabResult | Promise<LabResult>;
  }
) =>
  await openAdmin(path, {
    manageInterview,
    readInterviews: async () => await manageInterview({ action: "list" }),
  });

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

const disabled = (name: string) =>
  [...document.querySelectorAll("button")].find(
    (button) => nameOf(button) === name
  )?.disabled;

const changeAvailability = async () => {
  const pause = document.querySelector<HTMLElement>('[role="switch"]');
  if (!pause) {
    throw new Error("Missing pause switch");
  }
  await act(() => {
    pause.click();
  });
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

const manage = async (label: "Revoke link" | "Delete interview") => {
  await press("Manage");
  const item = () =>
    [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (choice) => choice.textContent?.trim() === label
    );
  await until(() => item() !== undefined);
  await act(() => {
    item()?.click();
  });
  await settle();
};

const combo = (name: string) => {
  const scope = document.querySelector('[role="dialog"]') ?? document;
  const input = [
    ...scope.querySelectorAll<HTMLInputElement>('input[role="combobox"]'),
  ].find(
    (item) =>
      item.getAttribute("aria-label") === name ||
      [...(item.labels ?? [])].some(
        (label) => label.textContent.trim() === name
      )
  );
  if (!input) {
    throw new Error(`Missing combobox: ${name}`);
  }
  return input;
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

const openChoices = async (control: string | Element) => {
  const field = typeof control === "string" ? combo(control) : control;
  const trigger =
    field instanceof HTMLInputElement
      ? field.closest('[data-slot="combobox"]')?.querySelector("button")
      : field;
  if (!(trigger instanceof HTMLElement)) {
    throw new TypeError("Missing picker trigger");
  }
  await act(() => {
    trigger.click();
  });
  await until(
    () =>
      trigger.getAttribute("aria-expanded") === "true" ||
      document.querySelector('[role="option"], [role="menuitemradio"]') !== null
  );
  return [
    ...document.querySelectorAll<HTMLElement>(
      '[role="option"], [role="menuitemradio"]'
    ),
  ];
};

const optionLabel = (option: HTMLElement) =>
  option.getAttribute("aria-label") ?? option.textContent.trim();

const pick = async (options: HTMLElement[], value: string) => {
  const option = options.find((item) => optionLabel(item) === value);
  if (!option) {
    throw new Error(
      `Missing ${value} among ${options.map(optionLabel).join(", ")}`
    );
  }
  await act(() => {
    option.click();
  });
  // A staff member can choose a second agent before the first check returns.
  await until(() => !option.isConnected);
};

const choose = async (control: string | Element, value: string) => {
  await pick(await openChoices(control), value);
};

const chooseFilter = async (label: string, value: string) => {
  await press(label);
  await pick(
    [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')],
    value
  );
};

// The editor's row of the fact with these words: its fact, topic, depth and
// remove button.
const editFacts = async () => {
  const tab = [
    ...document.querySelectorAll<HTMLButtonElement>(
      '[role="dialog"] [role="tab"]'
    ),
  ].find((item) => item.textContent.startsWith("Facts"));
  if (!tab) {
    throw new Error("Missing Facts tab");
  }
  await act(() => {
    tab.click();
  });
  await settle();
};
const factRow = (words: string) => {
  const fact = [
    ...document.querySelectorAll<HTMLTextAreaElement>(
      '[role="dialog"] textarea[aria-label]'
    ),
  ].find((input) => input.value === words);
  let holder = fact?.parentElement ?? null;
  while (
    holder !== null &&
    holder.querySelector('button[aria-label^="Options for "]') === null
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
  const options = part('button[aria-label^="Options for "]');
  return {
    fact,
    chooseTopic: async (name: string) => {
      await choose(part('[aria-label^="Topic for "]'), name);
    },
    options,
    remove: async () => {
      await openChoices(options);
      await pick(
        [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')],
        "Remove fact"
      );
      await settle();
    },
  };
};

const topicText = (name: string) => {
  const button = [...document.querySelectorAll("main button")].find((item) =>
    item.textContent.startsWith(name)
  );
  const panel = button?.getAttribute("aria-controls");
  return document.querySelector(`[id="${panel}"]`)?.textContent;
};

// The Recording column of the interview row with this name.
const recordingCell = (name: string) =>
  [...document.querySelectorAll("tr")]
    .find((each) => each.textContent.includes(name))
    ?.querySelectorAll("td, th")[4]?.textContent;

// What the page shows that `expected` lists, so one assertion names every miss.
const missing = (shown: string, expected: string[]) =>
  expected.filter((words) => !shown.includes(words));

const comparisonRows = (caption: string) =>
  [...document.querySelectorAll("table")]
    .find((each) => each.caption?.textContent.startsWith(caption) === true)
    ?.querySelectorAll("tbody tr") ?? [];

// Read the three variants in display order, keeping the denominator with each value.
const matrix = (term: string) => {
  const rowOfMeasures = [...comparisonRows("Variants of")].find(
    (each) => each.firstElementChild?.textContent === term
  );
  return Object.fromEntries(
    ["Open", "Reserved", "Distracted"].map((variant, index) => {
      const cell = rowOfMeasures?.children[index + 1];
      const value = cell?.firstElementChild?.textContent ?? "";
      // Read the accessible basis once. The compact visual label is aria-hidden.
      const basis = cell?.children[1]?.firstElementChild?.textContent;
      return [variant, basis === undefined ? value : `${value} (${basis})`];
    })
  );
};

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

// The open dialog's input named `name`.
const field = (name: string) => `[role="dialog"] input[name="${name}"]`;

// The calls a page made to Research's server functions.
const researchCalls = ({ calls }: { calls: { fn: string }[] }) =>
  calls.filter(({ fn }) => fn === "manageInterview" || fn === "readInterviews");

// The latest version's cell of the comparison's measure with this label.
const measure = (label: string) =>
  [...comparisonRows("Interviewer versions")].find(
    (each) => each.firstElementChild?.textContent === label
  )?.lastElementChild?.textContent;

describe("Interviews", () => {
  it("distinguishes the lab heading from the list tab on the existing routes", async () => {
    const { container } = await openResearch("/research", {
      manageInterview: research({}),
    });
    expect(container.querySelector("main h1")?.textContent).toBe("Interviews");
    expect(
      container.querySelector('main a[href="/research/interviews"]')
        ?.textContent
    ).toBe("All interviews");
  });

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
    await openResearch("/research", { manageInterview: research({ rows }) });
    await choose("Persona revision", "Ines · revision 1");
    await choose("Interviewer version", "Stephen v1");
    expect(matrix("Weighted score")).toStrictEqual({
      Open: "70 / 100 (1 scored)",
      Reserved: "30 / 100 (1 scored)",
      Distracted: "No scores yet",
    });
    expect({
      style: matrix("Matched style").Open,
      flow: matrix("Good flow").Open,
      coverage: matrix("Good coverage").Open,
    }).toStrictEqual({
      style: "100% (1 of 1 review)",
      flow: "0% (0 of 1 review)",
      coverage: "100% (1 of 1 review)",
    });
    await chooseFilter("Role play: Any", "Played as assigned");
    expect(matrix("Completed")).toStrictEqual({
      Open: "1 of 1 (started)",
      Reserved: "No interviews yet",
      Distracted: "No interviews yet",
    });
    await choose("Persona revision", "Ines · revision 2");
    expect(document.querySelector('input[name="results-role"]')).toBeNull();
  });

  it("keeps a missing persona revision distinct from own work", async () => {
    const page = await openResearch("/research", {
      manageInterview: research({
        rows: [
          played(
            "a1000000-0000-4000-8000-000000000001",
            3,
            "open",
            "Stephen v1",
            80
          ),
          row,
        ],
      }),
    });
    expect(page.main()).toContain("This persona revision is no longer listed");
    await choose("Persona revision", "Own work (no persona)");
    expect(page.main()).toContain("Participants talk about their real work");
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
    const page = await openResearch("/research", {
      manageInterview: research({ rows }),
    });
    await choose("Persona revision", "Ines · revision 1");
    await choose("Interviewer version", "Stephen v1");
    expect({
      same: page
        .main()
        .includes("All three variants share this exact persona data"),
      revision: combo("Persona revision").value,
    }).toStrictEqual({ same: true, revision: "Ines · revision 1" });
    expect(matrix("Raw score")).toStrictEqual({
      Open: "80 / 100 (1 scored)",
      Reserved: "40 / 100 (1 scored)",
      Distracted: "No scores yet",
    });
    await choose("Persona revision", "Ines · revision 2");
    expect(matrix("Raw score")).toStrictEqual({
      Open: "10 / 100 (1 scored)",
      Reserved: "No scores yet",
      Distracted: "No scores yet",
    });
    await choose("Persona revision", "Ines · revision 1");
    await choose("Interviewer version", "Stephen v2");
    expect(matrix("Raw score")).toStrictEqual({
      Open: "99 / 100 (1 scored)",
      Reserved: "No scores yet",
      Distracted: "No scores yet",
    });
    expect(matrix("Completed")).toStrictEqual({
      Open: "1 of 1 (started)",
      Reserved: "No interviews yet",
      Distracted: "No interviews yet",
    });
  });

  it("counts what expired interviews left in every comparison, never as an interview", async () => {
    const benchmarks = [
      expiredBenchmark("open", 40),
      expiredBenchmark("reserved", 60),
    ];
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
    const page = await openResearch("/research", { manageInterview });
    await choose("Persona revision", "Ines · revision 1");
    await choose("Interviewer version", "Stephen v1");
    expect({
      score: matrix("Raw score"),
      completed: matrix("Completed"),
      expired: matrix("Expired (anonymous stats)"),
      rating: matrix("Participant rating"),
    }).toStrictEqual({
      score: {
        Open: "60 / 100 (2 scored)",
        Reserved: "60 / 100 (1 scored)",
        Distracted: "No scores yet",
      },
      completed: {
        Open: "1 of 1 (started)",
        Reserved: "No current invitations",
        Distracted: "No interviews yet",
      },
      expired: {
        Open: "1 completed",
        Reserved: "1 completed",
        Distracted: "0 completed",
      },
      rating: {
        Open: "3.0 / 5 (2 of 2 rated)",
        Reserved: "2.0 / 5 (1 of 1 rated)",
        Distracted: "None completed",
      },
    });
    expect(
      missing(page.main(), [
        "also include 2 expired completed interviews kept only as anonymous statistics. Completion rates count only current interviews that started.",
      ])
    ).toStrictEqual([]);
    expect(
      document.querySelector('[aria-label="Interview overview"]')?.textContent
    ).toContain("Invitations1");
    await press("Compare versions");
    await chooseFilter("Language: All languages", "German");
    await press("More filters");
    await chooseFilter("Invited in: Any month", "Nov 2026");
    await press("One version");
    const scores = matrix("Raw score");
    await press("Compare versions");
    expect({
      returned: scores.Open,
      filter: document
        .querySelector('button[aria-label="Invited in: Nov 2026"]')
        ?.closest('[role="tabpanel"]')
        ?.hasAttribute("hidden"),
    }).toStrictEqual({ returned: "60 / 100 (2 scored)", filter: false });
    await openResearch("/research/interviews", { manageInterview });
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
    const page = await openResearch("/research", {
      manageInterview: research({
        rows: Array.from({ length: 10 }, (_, index) =>
          ownWork(index, index < 6)
        ),
        benchmarks: Array.from({ length: 4 }, () => archived),
      }),
    });
    await choose("Persona revision", "Own work (no persona)");
    await choose("Interviewer version", "Stephen v1");
    expect({
      completed: ownFigure("Completed"),
      expired: ownFigure("Expired (anonymous stats)"),
      score: ownFigure("Raw score"),
      compared: measure("Completed"),
      comparedExpired: measure("Expired (anonymous stats)"),
      corrected: measure("Interviews with revised notes"),
      nan: page.main().includes("NaN"),
    }).toStrictEqual({
      completed: "6 of 10 (started)",
      expired: "4 completed",
      score: "66 / 100 (10 scored)",
      compared: "6 of 10started",
      comparedExpired: "4 completed",
      corrected: "6 of 106 revisions",
      nan: false,
    });
  });

  it("shows only what expired interviews left when no invite is current", async () => {
    const page = await openResearch("/research", {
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
    await choose("Persona revision", "Ines · revision 1");
    await choose("Interviewer version", "Stephen v1");
    expect({
      nan: page.main().includes("NaN"),
      broken: [...document.querySelectorAll("main a")]
        .map((link) => link.getAttribute("href") ?? "")
        .filter((href) => href === "" || href.includes("undefined")),
      completed: matrix("Completed"),
      score: matrix("Raw score").Open,
      stand: document
        .querySelector('[aria-label="Interview overview"]')
        ?.textContent?.includes("No invitations yet"),
      missing: missing(page.main(), [
        "also include 1 expired completed interview",
        "Compare interviewer versions",
      ]),
    }).toMatchObject({
      nan: false,
      broken: [],
      completed: {
        Open: "No current invitations",
        Reserved: "No interviews yet",
        Distracted: "No interviews yet",
      },
      score: "80 / 100 (1 scored)",
      stand: true,
      missing: [],
    });
  });

  it("saves an edit of a revision without topics as a new revision, still without topics, and keeps every earlier one readable", async () => {
    const saved: LabCommand[] = [];
    let personas = [revisionOne];
    const page = await openResearch(`/research/personas?persona=${personaId}`, {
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
      missing(page.main(), [
        "Revision 1",
        "results for this revision show raw scores only",
      ])
    ).toStrictEqual([]);
    await press("Edit persona");
    await editFacts();
    expect(
      missing(page.text(), ["Saves as revision 2", "Needs a topic · 2"])
    ).toStrictEqual([]);
    await type(
      factRow("Approves every refund").fact,
      "  Approves every refund "
    );
    await press("Responsibilities");
    await press("Responsibilities");
    await press("Add fact to Responsibilities");
    await type(factRow("").fact, "Reports to the CFO");
    await press("Save revision 2");
    expect(page.text()).toContain(
      "Choose a topic for every fact under “Needs a topic”."
    );
    await factRow("Reports to the CFO").remove();
    // A fact left blank is not saved, so it needs no topic.
    await press("Add fact to Responsibilities");
    await press("Save revision 2");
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
    expect(missing(page.main(), ["Revision 2", "Revision 1"])).toStrictEqual(
      []
    );
  });

  it("files each fact under a topic and a depth, keeps them with their fact through every edit and shows them by topic", async () => {
    const saved: LabCommand[] = [];
    let personas = [revisionOne];
    const page = await openResearch(`/research/personas?persona=${personaId}`, {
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
    await editFacts();
    await factRow("Closes the books on day five").chooseTopic("Workflow");
    await factRow("Approves every refund").chooseTopic("Exceptions");
    expect(page.text()).not.toContain("Needs a topic");
    await choose(factRow("Approves every refund").options, "Operational · 2×");
    await press("Add fact to Responsibilities");
    await type(factRow("").fact, "Reports to the CFO");
    await choose(factRow("Reports to the CFO").options, "Hidden · 3×");
    await factRow("Closes the books on day five").remove();
    await press("Save revision 2");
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
    await press("Expand all");
    expect({
      responsibilities: topicText("Responsibilities"),
      exceptions: topicText("Exceptions"),
    }).toStrictEqual({
      responsibilities: "Reports to the CFOHidden",
      exceptions: "Approves every refundOperational",
    });
    await press("Edit persona");
    await editFacts();
    expect(
      missing(page.text(), ["Responsibilities · 1", "Exceptions · 1"])
    ).toStrictEqual([]);
    expect(page.text()).not.toContain("Needs a topic");
  });

  it("archives a persona only after confirmation and keeps it listed as archived", async () => {
    let personas = [revisionOne];
    const archived: LabCommand[] = [];
    const page = await openResearch(`/research/personas?persona=${personaId}`, {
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
    await press("Archive persona");
    await press("Cancel");
    expect(archived).toStrictEqual([]);
    await press("Archive persona");
    await press("Archive persona");
    expect(archived).toStrictEqual([
      { action: "archivePersona", id: personaId, version: 1 },
    ]);
    expect(page.main()).toContain("Archived");
    expect(page.main()).not.toContain("Edit persona");
  });

  it("spreads a batch of email invitations evenly over the three variants of the current revision", async () => {
    const sent: LabCommand[] = [];
    const page = await openResearch("/research/interviews", {
      manageInterview: research({}, (command) => {
        if (command.action === "email") {
          sent.push(command);
          return {
            type: "delivery",
            sent: command.emails.length,
            failed: 0,
            unconfirmedAddresses: [],
            failedAddresses: [],
            limited: [],
            cooldown: [],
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
    await choose("Persona", "Ines · revision 2");
    await type('textarea[name="message"]', "Thanks for helping.");
    await press("Send invitations");
    const invite = {
      version: "Stephen v1",
      retentionDays: 90,
    };
    const assigned = { id: personaId, version: 2 };
    expect(sent).toStrictEqual([
      {
        action: "email",
        message: "Thanks for helping.",
        emails: ["a@acme.test", "d@acme.test"],
        invite: { ...invite, persona: { ...assigned, variant: "open" } },
      },
      {
        action: "email",
        message: "Thanks for helping.",
        emails: ["b@acme.test"],
        invite: { ...invite, persona: { ...assigned, variant: "reserved" } },
      },
      {
        action: "email",
        message: "Thanks for helping.",
        emails: ["c@acme.test"],
        invite: { ...invite, persona: { ...assigned, variant: "distracted" } },
      },
    ]);
    expect(page.text()).toContain("4 invitations sent");
  });

  it("lets a whole email batch choose their own languages and roles", async () => {
    const page = await openResearch("/research/interviews", {
      manageInterview: research({}, (command) =>
        command.action === "email"
          ? {
              type: "delivery",
              sent: command.emails.length,
              failed: 0,
              unconfirmedAddresses: [],
              failedAddresses: [],
              limited: [],
              cooldown: [],
            }
          : null
      ),
    });
    await press("Invite by email");
    await type('textarea[name="emails"]', "a@acme.test, b@acme.test");
    await press("Send invitations");
    expect(page.calls.map(({ data }) => data)).toContainEqual({
      action: "email",
      invite: { version: "Stephen v1", retentionDays: 90 },
      emails: ["a@acme.test", "b@acme.test"],
      message: "",
    });
    expect(page.text()).toContain("2 invitations sent");
  });

  it("counts a new invitation without guessing the participant's language or role", async () => {
    const page = await openResearch("/research", {
      manageInterview: research({
        rows: [
          {
            ...row,
            awaitingChoice: true,
            status: "invited",
            completedAt: null,
          },
        ],
      }),
    });
    expect(
      document.querySelector('[aria-label="Interview overview"]')?.textContent
    ).toContain("Invitations1");
    expect(page.main()).toContain("No interviews to compare yet.");
    expect(page.main()).toContain("confirm their language and role");
  });

  it("creates a personal link from a name and the configured defaults, then discards it", async () => {
    const link = `https://research.test/interviews/${row.id}#example`;
    const page = await openResearch("/research/interviews", {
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
        version: "Stephen v1",
        retentionDays: 90,
      },
    });
    expect(page.text()).toContain("Personal link ready");
    await press("Copy link");
    await expect(navigator.clipboard.readText()).resolves.toBe(link);
    await press("Done");
    expect(page.html()).not.toContain(link);
  });

  it.each([
    { verification: true, voice: false, audio: true, email: true },
    { verification: true, voice: true, audio: false, email: true },
  ])(
    "holds both invitation methods until voice and recording are available (%j)",
    async (invitationSetup) => {
      const configured = research({});
      await openResearch("/research/interviews", {
        manageInterview: (command) => {
          const reply = configured(command);
          return reply.type === "research"
            ? { ...reply, enrollmentConfigured: false, invitationSetup }
            : reply;
        },
      });
      expect(disabled("Personal link")).toBeTruthy();
      expect(disabled("Invite by email")).toBeTruthy();
    }
  );

  it("still lets staff create a personal link when only email is unavailable", async () => {
    await openResearch("/research/interviews", {
      manageInterview: research({
        enrollmentConfigured: false,
        invitationSetup: {
          verification: true,
          voice: true,
          audio: true,
          email: false,
        },
      }),
    });
    await press("Invite by email");
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    await press("Personal link");
    expect(
      document.querySelector('[role="dialog"] input[name="name"]')
    ).toBeTruthy();
  });

  it("filters interviews by persona and version and offers no invite while paused", async () => {
    const page = await openResearch("/research/interviews", {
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
      missing(page.main(), ["Interviews are paused", "Ines · Open"])
    ).toStrictEqual([]);
    expect(disabled("Invite by email")).toBeTruthy();
    await choose("Filter by persona", "Own work");
    expect(missing(page.main(), ["Maya", "Ines · Open"])).toStrictEqual([
      "Ines · Open",
    ]);
    await choose("Filter by persona", "All personas");
    await choose("Filter by version", "Stephen v2");
    expect(page.main()).not.toContain("Maya");
  });

  it("distinguishes audio duration, earlier recording terms and current interview stages", async () => {
    await openResearch("/research/interviews", {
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
      "9:00",
      "None kept",
      "None yet",
      "Not started",
      "Not started",
    ]);
  });

  it("keeps the transcript of an interview its participant ended by removing the required recording, and lets staff delete it", async () => {
    const actions: string[] = [];
    const page = await openResearch(
      `/research/interviews?interview=${row.id}`,
      {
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
      }
    );
    expect(
      missing(page.main(), [
        "Removed by participant (interview ended)",
        "the transcript stays until deletion or expiry.",
        "Who signs off?",
      ])
    ).toStrictEqual([]);
    await manage("Delete interview");
    await press("Delete interview");
    expect(actions).toStrictEqual(["delete"]);
  });

  it("shows personal suggestions alongside the participant’s facts without a persona score", async () => {
    const page = await openResearch(
      `/research/interviews?interview=${row.id}`,
      {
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
      }
    );
    expect(page.main()).toContain("Map the approval steps.");
    expect(page.main()).not.toContain("Discovery results");
  });

  it("checks the interview after losing the reply to a staff note without posting twice", async () => {
    const notes: LabDetail["notes"] = [];
    const page = await openResearch(
      `/research/interviews?interview=${row.id}`,
      {
        manageInterview: research({}, (command) => {
          if (command.action === "note") {
            notes.push({
              line: command.line,
              text: command.text,
              author: "Sam",
              at: 300,
            });
            throw new TypeError("Connection lost after saving");
          }
          return command.action === "read"
            ? { type: "detail", interview: { ...interview, notes } }
            : null;
        }),
      }
    );
    await press("Add note");
    await type("textarea", "Compare the opening questions");
    await press("Save note");
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
      "Save not confirmed"
    );
    await press("Check interview");
    expect(page.main()).toContain("Compare the opening questions");
    expect(notes).toHaveLength(1);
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
    const page = await openResearch(
      `/research/interviews?interview=${row.id}`,
      {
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
      }
    );
    expect(
      missing(page.main(), [
        "It felt repetitive.",
        "Reserved variant",
        "50 / 100",
        "Ask about the month-end calendar.",
      ])
    ).toStrictEqual([]);
    await press("More sections");
    const sections = document.querySelector('[role="dialog"]');
    const reviewLink = sections?.querySelector<HTMLAnchorElement>(
      'a[href="#ai-review"]'
    );
    if (!reviewLink) {
      throw new Error("Missing AI review in the interview sections");
    }
    expect({
      description: reviewLink.getAttribute("aria-describedby"),
      results: reviewLink.textContent,
      notes: sections?.querySelector('a[href="#staff-notes"]')?.textContent,
      session: sections?.querySelector('a[href="#access"]')?.textContent,
    }).toStrictEqual({
      description: null,
      results: "AI review",
      notes: "Staff notes",
      session: "Recent staff access",
    });
    await act(() => {
      reviewLink.click();
    });
    await until(() => !reviewLink.isConnected);
    await until(() => document.activeElement?.id === "ai-review");
    await press("Line 1");
    expect(document.activeElement?.textContent).toContain("Who signs off?");
    await press("Add note to line 2");
    await type("textarea", "Explore approval delays");
    await press("Save note");
    expect(notes).toMatchObject([{ line: 1, text: "Explore approval delays" }]);
    expect(page.main()).toContain("Explore approval delays");
  });

  it.each([
    { paused: true, email: true },
    { paused: false, email: false },
    { paused: false, email: true, archived: true },
    { paused: false, email: true, revised: true },
  ])(
    "prevents resending when unavailable (%j)",
    async ({ paused, email, archived, revised }) => {
      await openResearch(`/research/interviews?interview=${row.id}`, {
        manageInterview: research(
          {
            current: { ...settings, paused },
            versions: archived === true ? [] : ["Stephen v1"],
            invitationSetup: {
              verification: true,
              voice: true,
              audio: true,
              email,
            },
          },
          (command) =>
            command.action === "read"
              ? {
                  type: "detail",
                  interview: {
                    ...interview,
                    ...(revised === true && {
                      persona: {
                        id: revisionOne.id,
                        version: 1,
                        variant: "open" as const,
                      },
                    }),
                    email: "maya@acme.test",
                    delivery: "failed",
                    consentAt: null,
                    completedAt: null,
                    status: "invited",
                  },
                }
              : null
        ),
      });
      expect(disabled("Resend invitation")).toBeTruthy();
    }
  );

  it.each(["failed", "sent"] as const)(
    "replaces the earlier %s status until an uncertain resend is resolved",
    async (delivery) => {
      let attempts = 0;
      const page = await openResearch(
        `/research/interviews?interview=${row.id}`,
        {
          manageInterview: research({}, (command) => {
            if (command.action === "resend") {
              attempts += 1;
              return attempts === 1
                ? { type: "unconfirmed" }
                : { type: "error", message: "Wait before resending." };
            }
            return command.action === "read"
              ? {
                  type: "detail",
                  interview: {
                    ...interview,
                    email: "maya@acme.test",
                    delivery,
                    consentAt: null,
                    completedAt: null,
                    status: "invited",
                    expiresAt: Date.UTC(2100, 0, 1),
                  },
                }
              : null;
          }),
        }
      );
      const previous =
        delivery === "sent"
          ? "Email accepted for delivery"
          : "Invitation email couldn’t be sent";
      const status = () =>
        [
          previous,
          "Resend not confirmed",
          "Wait before resending.",
          "Email failed",
        ].filter((words) => page.main().includes(words));
      const prior = status();
      expect(prior).toContain(previous);
      await press("Resend invitation");
      await press("Send new link");
      expect(status()).toStrictEqual(["Resend not confirmed"]);
      await press("Resend invitation");
      await press("Send new link");
      expect(status()).toStrictEqual([
        "Resend not confirmed",
        "Wait before resending.",
      ]);
      await press("Resend invitation");
      await press("Cancel");
      expect(attempts).toBe(2);
      await press("Refresh status");
      expect(status()).toStrictEqual(prior);
    }
  );

  it("confirms replacing an unconfirmed email link and checks for a claim before trying again", async () => {
    let attempts = 0;
    let opened = false;
    const page = await openResearch(
      `/research/interviews?interview=${row.id}`,
      {
        manageInterview: research({}, (command) => {
          if (command.action === "resend") {
            attempts += 1;
            return { type: "unconfirmed" };
          }
          return command.action === "read"
            ? {
                type: "detail",
                interview: {
                  ...interview,
                  email: "maya@acme.test",
                  delivery: "unconfirmed",
                  consentAt: null,
                  completedAt: null,
                  status: opened ? "opened" : "invited",
                  expiresAt: Date.UTC(2100, 0, 1),
                },
              }
            : null;
        }),
      }
    );
    expect(page.main()).toContain("Email unconfirmed");
    await press("Resend invitation");
    await press("Cancel");
    expect(attempts).toBe(0);
    await press("Resend invitation");
    await press("Send new link");
    expect(page.main()).toContain("Resend not confirmed");
    opened = true;
    await press("Refresh status");
    expect(
      missing(page.main(), ["Opened", "Resend invitation", "Email unconfirmed"])
    ).toStrictEqual(["Resend invitation", "Email unconfirmed"]);
    expect(attempts).toBe(1);
  });

  it("stops a resend when the invitation expired while the page was open", async () => {
    const attempts: string[] = [];
    const page = await openResearch(
      `/research/interviews?interview=${row.id}`,
      {
        manageInterview: research({}, (command) => {
          if (command.action === "resend") {
            attempts.push(command.id);
          }
          return command.action === "read"
            ? {
                type: "detail",
                interview: {
                  ...interview,
                  email: "maya@acme.test",
                  delivery: "sent",
                  consentAt: null,
                  completedAt: null,
                  status: "invited",
                  expiresAt: 0,
                },
              }
            : null;
        }),
      }
    );
    await press("Resend invitation");
    expect(page.main()).toContain("This invitation expired.");
    expect(attempts).toStrictEqual([]);
  });

  it("resends an unused email invitation, waits for confirmation to revoke and returns to the list after deletion", async () => {
    const actions: string[] = [];
    let status: LabRow["status"] = "invited";
    const page = await openResearch(
      `/research/interviews?interview=${row.id}`,
      {
        manageInterview: research({}, (command) => {
          if (command.action === "read") {
            return {
              type: "detail",
              interview: {
                ...interview,
                expiresAt: Date.UTC(2100, 0, 1),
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
      }
    );
    await press("Resend invitation");
    await press("Send new link");
    expect(actions).toStrictEqual(["resend"]);
    await manage("Revoke link");
    await press("Cancel");
    expect(actions).toStrictEqual(["resend"]);
    await manage("Revoke link");
    await press("Revoke link");
    expect(
      missing(page.main(), ["Revoked", "Email failed", "Resend invitation"])
    ).toStrictEqual(["Resend invitation"]);
    await manage("Delete interview");
    await press("Delete interview");
    expect(actions).toStrictEqual(["resend", "revoke", "delete"]);
    expect(page.main()).toContain("No interviews yet");
  });

  it("identifies missing public verification when email, voice and storage are configured", async () => {
    const page = await openResearch("/research/settings", {
      manageInterview: research({
        current: {
          ...settings,
          publicRegistration: true,
          versions: ["Stephen v1"],
        },
        versions: ["Stephen v1"],
        enrollmentConfigured: false,
        invitationSetup: {
          verification: false,
          voice: true,
          audio: true,
          email: true,
        },
      }),
    });
    expect(
      missing(page.main(), ["Sign-ups closed", "Turnstile"])
    ).toStrictEqual([]);
  });

  it("keeps enrollment closed when only retired versions are checked", async () => {
    const page = await openResearch("/research/settings", {
      manageInterview: research({
        current: {
          ...settings,
          publicRegistration: true,
          versions: ["Retired"],
        },
      }),
    });
    expect(page.main()).toContain("Sign-ups closed");
    const version = document.querySelector('[role="checkbox"]');
    if (!(version instanceof HTMLElement)) {
      throw new TypeError("Missing version");
    }
    await act(() => {
      version.click();
    });
    expect(page.main()).toContain("Sign-ups open");
  });

  it("keeps public enrollment off by default and saves settings against what was read", async () => {
    const saved: LabCommand[] = [];
    const page = await openResearch("/research/settings", {
      manageInterview: research({}, (command) => {
        if (command.action === "settings") {
          saved.push(command);
          return { type: "done" };
        }
        return null;
      }),
    });
    expect(
      missing(page.main(), [
        "Sign-ups closed",
        "Public sign-ups are turned off.",
      ])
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
      version.click();
    });
    await act(() => {
      enrollment.click();
    });
    expect(page.main()).toContain("Sign-ups open");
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
    const page = await openResearch("/research/interviews", {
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
              invitationSetup: {
                verification: true,
                voice: true,
                audio: true,
                email: true,
              },
            };
      },
    });
    expect(page.main()).toContain("Sign in again.");
    available = true;
    await press("Try again");
    expect(page.main()).toContain("an active interviewer version");
    expect(
      document.querySelector('main [data-slot="alert"] a')?.getAttribute("href")
    ).toBe("/research/settings");
    expect(disabled("Personal link")).toBeTruthy();
  });

  it("retries a failed review and shows the new result", async () => {
    let failed = true;
    const page = await openResearch(
      `/research/interviews?interview=${row.id}`,
      {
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
      }
    );
    await press("Run review again");
    expect(page.main()).toContain("Ask about timing instead.");
  });

  it.each([
    { when: "after it was completed", completedAt: interview.completedAt },
    { when: "before it was completed", completedAt: null },
  ])(
    "offers no review of an interview revoked $when, as none runs",
    async ({ completedAt }) => {
      const page = await openResearch(
        `/research/interviews?interview=${row.id}`,
        {
          manageInterview: () => ({
            type: "detail",
            interview: {
              ...interview,
              status: "revoked",
              completedAt,
              review: null,
              findings: [],
              reviewStatus: "unavailable",
            },
          }),
        }
      );

      expect(page.main()).toContain(
        "No AI review is available for this interview."
      );
      expect(page.main()).not.toContain("Run review again");
    }
  );

  it("ignores a late check when staff select another agent, including after switching back", async () => {
    const first = Promise.withResolvers<LabResult>();
    let reads = 0;
    const fallback = research({});
    const page = await openResearch("/research/settings", {
      manageInterview: (command): LabResult | Promise<LabResult> => {
        if (command.action === "listAgents") {
          return {
            type: "agents",
            agents: [
              { agentId: "agent_test", name: "Trial" },
              { agentId: "agent_other", name: "Other" },
            ],
          };
        }
        if (command.action !== "inspectAgent") {
          return fallback(command);
        }
        reads += 1;
        return reads === 1
          ? first.promise
          : {
              type: "agent",
              agent: { ...verifiedAgent, agentId: command.agentId },
            };
      },
    });
    await press("Add version");
    await choose(agentField, "Trial");
    await until(() => reads === 1);
    await choose(agentField, "Other");
    await until(() => reads === 2);
    await choose(agentField, "Trial");
    await until(
      () =>
        reads === 3 &&
        page
          .text()
          .includes("ElevenLabs keeps transcripts up to 7 days, without audio")
    );
    first.resolve({
      type: "agent",
      agent: { ...verifiedAgent, providerRetentionDays: 30 },
    });
    await settle();
    expect(page.text()).toContain(
      "ElevenLabs keeps transcripts up to 7 days, without audio"
    );
    expect(combo(agentField).value).toBe("Trial");
  });

  it("retries unavailable agents and blocks recording until ElevenLabs confirms the new settings", async () => {
    let listCalls = 0;
    let reads = 0;
    const page = await openResearch("/research/settings", {
      manageInterview: research({}, (command) => {
        if (command.action === "listAgents") {
          listCalls += 1;
          return listCalls === 1
            ? {
                type: "error",
                message: "Give the ElevenLabs key permission to read agents.",
              }
            : {
                type: "agents",
                agents: [{ agentId: "agent_test", name: "Trial" }],
              };
        }
        if (command.action === "inspectAgent") {
          reads += 1;
          return {
            type: "agent",
            agent: {
              ...verifiedAgent,
              providerRecordingOff: false,
              zeroRetentionMode: reads > 1,
            },
          };
        }
        if (command.action === "addVersion") {
          return { type: "error", message: "The agent changed. Check again." };
        }
        return null;
      }),
    });
    await press("Add version");
    expect(page.text()).toContain(
      "Give the ElevenLabs key permission to read agents."
    );
    await press("Retry loading agents");
    await choose(agentField, "Trial");
    await settle();
    const blocked = {
      recording: page.text().includes("Turn off voice recording"),
      disabled: addDisabled(),
    };
    await press("Check again");
    expect(page.text()).toContain(
      "ElevenLabs zero retention mode is on, so it keeps no transcripts or audio."
    );
    expect(blocked).toStrictEqual({ recording: true, disabled: true });
    await press("Add version");
    expect({
      changed: page.text().includes("The agent changed. Check again."),
      disabled: addDisabled(),
    }).toStrictEqual({ changed: true, disabled: true });
  });

  it("loads more agents, saves a verified configuration with a unique public label and offers it for invites", async () => {
    const added: LabCommand[] = [];
    const versions: InterviewerVersion[] = [
      {
        ...interviewer("Stephen v1"),
        archivedAt: 5,
        archivedBy: "researcher@grasp.test",
      },
    ];
    const page = await openResearch("/research/settings", {
      manageInterview: research({ versions }, (command) => {
        if (command.action === "listAgents") {
          return command.cursor === "more"
            ? {
                type: "agents",
                agents: [{ agentId: "agent_test", name: "Internal" }],
              }
            : {
                type: "agents",
                agents: [{ agentId: "agent_first", name: "Internal" }],
                nextCursor: "more",
              };
        }
        if (command.action === "inspectAgent") {
          return { type: "agent", agent: verifiedAgent };
        }
        if (command.action === "addVersion") {
          if (command.version.label === "Stephen v2") {
            return {
              type: "error",
              code: "label_taken",
              message: "Another member of staff just used this label.",
            };
          }
          added.push(command);
          versions.push({
            ...command.version,
            createdAt: 9,
            createdBy: "sam@grasp.test",
            archivedAt: null,
            archivedBy: null,
          });
          return { type: "done" };
        }
        return null;
      }),
    });
    const empty = page.main().includes("No active interviewer version");
    await press("Add version");
    const initial = addDisabled();
    await press("Load more agents");
    const options = await openChoices(agentField);
    expect(options.map(optionLabel)).toStrictEqual([
      "Internal (agent_first)",
      "Internal (agent_test)",
    ]);
    await pick(options, "Internal (agent_test)");
    await settle();
    const suggested = document.querySelector<HTMLInputElement>(
      field("label")
    )?.value;
    await press("Add version");
    const conflict =
      addDisabled() === true && page.text().includes("already used");
    await press("Agent details");
    const voice = page.text().includes("voice-2");
    await type(field("label"), "Stephen v1");
    expect({
      empty,
      initial,
      suggested,
      conflict,
      voice,
      reused: addDisabled(),
    }).toStrictEqual({
      empty: true,
      initial: true,
      suggested: "Stephen v2",
      conflict: true,
      voice: true,
      reused: true,
    });
    await type(field("label"), " Stephen v3 ");
    // Two submits before React can disable the button still make only one version.
    const { form } = combo(agentField);
    if (!form) {
      throw new Error("Missing version form");
    }
    await act(() => {
      form.requestSubmit();
      form.requestSubmit();
    });
    await settle();
    expect(added).toStrictEqual([
      {
        action: "addVersion",
        version: {
          agentId: "agent_test",
          label: "Stephen v3",
          model: "model-2",
          voice: "voice-2",
          promptVersion: "prompt-2",
          conversationSettings: "settings-2",
          providerRecordingOff: true,
          providerRetentionDays: 7,
        },
      },
    ]);
    expect(page.main()).toMatch(
      /ElevenLabs keeps transcripts up to 7 days, without audio/iu
    );
    const tab = document.querySelector('a[href="/research/interviews"]');
    if (!(tab instanceof HTMLElement)) {
      throw new TypeError("Missing the All interviews tab");
    }
    await act(() => {
      tab.click();
    });
    await settle();
    await press("Personal link");
    const available = await openChoices("Interviewer version");
    expect(available.map(optionLabel)).toStrictEqual(["Stephen v3"]);
  });

  it("archives an interviewer version after confirmation, keeping it listed with who archived it", async () => {
    const archived: LabCommand[] = [];
    let versions: (string | InterviewerVersion)[] = [
      "Stephen v1",
      "Stephen v2",
    ];
    const page = await openResearch("/research/settings", {
      manageInterview: (command: LabCommand) =>
        research({ versions }, (asked) => {
          if (asked.action === "archiveVersion") {
            archived.push(asked);
            versions = [
              {
                ...interviewer("Stephen v1"),
                archivedAt: 9,
                archivedBy: "sam@grasp.test",
              },
              "Stephen v2",
            ];
            return { type: "done" };
          }
          return null;
        })(command),
    });
    await press("Archive Stephen v1");
    expect(page.text()).toContain(
      "Existing links still need the saved ElevenLabs settings. Interviews and results stay intact."
    );
    await press("Cancel");
    expect(archived).toStrictEqual([]);
    await press("Archive Stephen v1");
    await press("Archive version");
    expect(archived).toStrictEqual([
      { action: "archiveVersion", label: "Stephen v1" },
    ]);
    expect(
      missing(page.main(), ["1 archived version", "Archived", "sam@grasp.test"])
    ).toStrictEqual([]);
    expect(
      [...document.querySelectorAll("button")].some(
        (button) => button.getAttribute("aria-label") === "Archive Stephen v1"
      )
    ).toBeFalsy();
  });

  it("reads only the setup on Settings and every interview in one call elsewhere", async () => {
    const manageInterview = research({ rows: [row] });
    const settingsPage = await openResearch("/research/settings", {
      manageInterview,
    });
    expect(researchCalls(settingsPage)).toStrictEqual([
      { fn: "manageInterview", data: { action: "research" } },
    ]);
    const listPage = await openResearch("/research/interviews", {
      manageInterview,
    });
    expect(
      listPage.calls.filter(({ fn }) => fn === "readInterviews")
    ).toHaveLength(1);
    expect(
      listPage.calls.some(
        ({ fn, data }) =>
          fn === "manageInterview" &&
          typeof data === "object" &&
          data !== null &&
          Reflect.get(data, "action") === "list"
      )
    ).toBeFalsy();
  });

  it("counts emailed invites by their delivery after their address is erased, and completion never above all started", async () => {
    const page = await openResearch("/research", {
      manageInterview: research({
        rows: [
          // Past the contact retention: the address is gone, its delivery stays.
          { ...ownWork(1, true), delivery: "sent", returning: true },
          { ...ownWork(2, true), email: "b@acme.test", delivery: "failed" },
          // Completed, then revoked.
          { ...ownWork(3, true), status: "revoked" },
          { ...ownWork(4, true), status: "revoked" },
        ],
      }),
    });
    expect(
      missing(page.main(), [
        "2 by email · 2 personal links",
        "Sent1 of 2",
        "Failed1",
        "Repeat invitations1 of 2",
      ])
    ).toStrictEqual([]);
    await choose("Persona revision", "Own work (no persona)");
    await choose("Interviewer version", "Stephen v1");
    expect({
      results: ownFigure("Completed"),
      compared: measure("Completed"),
    }).toStrictEqual({
      results: "4 of 4 (started)",
      compared: "4 of 4started",
    });
  });

  it("shows the weighted score wherever any interview has one, with or without a role review", async () => {
    await openResearch("/research", {
      manageInterview: research({
        rows: [
          {
            ...played(
              "a1000000-0000-4000-8000-000000000001",
              1,
              "open",
              "Stephen v1",
              80
            ),
            weightedScore: 70,
          },
        ],
      }),
    });
    await choose("Persona revision", "Ines · revision 1");
    await choose("Interviewer version", "Stephen v1");
    expect({
      matrix: matrix("Weighted score"),
      compared: measure("Weighted score"),
    }).toStrictEqual({
      matrix: {
        Open: "70 / 100 (1 scored)",
        Reserved: "No scores yet",
        Distracted: "No scores yet",
      },
      compared: "70 / 1001 scored",
    });
  });

  it("asks staff to sign in again when Access answers 403 text or JSON", async () => {
    const page = await openResearch("/research/settings", {
      manageInterview: research({}),
    });
    await changeAvailability();
    // Access, once the staff member's session ended (plain text refusal).
    vi.stubGlobal(
      "fetch",
      async () =>
        await Promise.resolve(new Response("Forbidden", { status: 403 }))
    );
    await press("Save settings");
    expect(page.main()).toContain(
      "Sign in again. Reload the page to continue."
    );
    expect(page.main()).not.toContain("Couldn’t reach Interviews");

    // Access or a proxy answering a 403 JSON payload must also fail closed, not look saved.
    const jsonPage = await openResearch("/research/settings", {
      manageInterview: research({}),
    });
    await changeAvailability();
    vi.stubGlobal(
      "fetch",
      async () =>
        await Promise.resolve(
          Response.json({ error: "unauthorized" }, { status: 403 })
        )
    );
    await press("Save settings");
    expect(jsonPage.main()).toContain(
      "Sign in again. Reload the page to continue."
    );
  });

  it("distinguishes a skipped address from a failed email without suggesting a missing interview", async () => {
    const page = await openResearch("/research/interviews", {
      manageInterview: research({}, (command) =>
        command.action === "email"
          ? {
              type: "delivery",
              sent: 1,
              failed: 1,
              unconfirmedAddresses: [],
              failedAddresses: ["failed@acme.test"],
              limited: ["later@acme.test"],
              cooldown: [],
            }
          : null
      ),
    });
    await press("Invite by email");
    await type(
      'textarea[name="emails"]',
      "sent@acme.test, failed@acme.test, later@acme.test"
    );
    await press("Send invitations");
    expect(
      missing(page.text(), [
        "1 of 3 invitations sent",
        "1 email failed",
        "1 skipped, daily limit reached",
        "No interview was created",
        "failed@acme.test",
        "later@acme.test",
      ])
    ).toStrictEqual([]);
    await press("Done");
  });

  it("keeps what a batch of email invitations sent and names the unsent addresses when part is refused", async () => {
    const sent: LabCommand[] = [];
    const page = await openResearch("/research/interviews", {
      manageInterview: research({}, (command) => {
        if (command.action !== "email") {
          return null;
        }
        sent.push(command);
        return command.invite.persona?.variant === "reserved"
          ? { type: "error", message: "Interviews are paused." }
          : {
              type: "delivery",
              sent: command.emails.length,
              failed: 0,
              unconfirmedAddresses: [],
              failedAddresses: [],
              limited: [],
              cooldown: [],
            };
      }),
    });
    await press("Invite by email");
    await type(
      'textarea[name="emails"]',
      "a@acme.test b@acme.test c@acme.test"
    );
    await choose("Persona", "Ines · revision 2");
    await press("Send invitations");
    expect(sent).toHaveLength(3);
    const unsentAddress = sent.find(
      (command) =>
        command.action === "email" &&
        command.invite.persona?.variant === "reserved"
    );
    const refusedEmail =
      unsentAddress?.action === "email" ? (unsentAddress.emails[0] ?? "") : "";
    const dialogText = page.text();
    const hasSendAgain = [
      ...document.querySelectorAll('[role="dialog"] button'),
    ].some((button) => button.textContent.includes("Send invitations"));
    await press("Done");
    expect({
      sentCount: sent.length,
      refusedEmailSet: refusedEmail !== "",
      missing: missing(dialogText, [
        "2 of 3 invitations sent",
        "Interviews are paused.",
        "1 not invited",
        refusedEmail,
      ]),
      contradicts: dialogText.includes(
        "Each person received their own private link."
      ),
      hasSendAgain,
      closed: document.querySelector('[role="dialog"]') === null,
    }).toStrictEqual({
      sentCount: 3,
      refusedEmailSet: true,
      missing: [],
      contradicts: false,
      hasSendAgain: false,
      closed: true,
    });
  });

  it("says which persona field to fix", async () => {
    const saved: LabCommand[] = [];
    const page = await openResearch("/research/personas", {
      manageInterview: research({}, (command) => {
        if (command.action === "savePersona") {
          saved.push(command);
          return { type: "done" };
        }
        return null;
      }),
    });
    await press("New persona");
    await type('[role="dialog"] input[name="name"]', "Ines");
    // Spaces only: the browser takes it as filled in, the persona not.
    await type('[role="dialog"] textarea[name="background"]', "   ");
    await editFacts();
    await press("Add fact to Responsibilities");
    await type(factRow("").fact, "Closes the books on day five");
    await press("Create persona");
    expect(page.text()).toContain(
      "Enter a background (up to 4,000 characters)."
    );
    expect(page.text()).not.toContain("Enter a name");
    expect(saved).toStrictEqual([]);
  });
});
