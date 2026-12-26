import type { Workspace } from "@grasp-os/shared/brain";
import { companyOpinionsSourceId } from "@grasp-os/shared/brain-records";
import { describe, expect, it } from "vite-plus/test";

import { kernOf } from "./article-kern.ts";
import { noteMarkdown } from "./brain-markdown.ts";
import {
  buildBrain,
  folderTree,
  mentionParts,
  sourceContents,
  splitTimeline,
} from "./brain.ts";
import type { Folder, Note, NoteEvent } from "./brain.ts";
import { testWorkspace } from "./test-workspace.ts";

// The prototype's tests of the brain, on a small made-up company
// (test-workspace.ts) in place of the prototype's mock data: the same
// assertions, with its counts and dates where the company differs.

const words = (note: Note, label: string) =>
  note.points
    .find((point) => point.label === label)
    ?.refs.map((ref) => ref.label)
    .join(", ");

const noteIn = (workspace: Workspace, id: string): Note => {
  const found = buildBrain(workspace).notes.find(
    (candidate) => candidate.id === id
  );
  if (!found) {
    throw new Error(`No note ${id}`);
  }
  return found;
};

const folderIn = (folders: Folder[], key: string): Folder => {
  const found = folders.find((folder) => folder.key === key);
  if (!found) {
    throw new Error(`No folder ${key}`);
  }
  return found;
};

describe(buildBrain, () => {
  const ws = testWorkspace();
  const brain = buildBrain(ws);
  const note = (id: string) => noteIn(ws, id);

  it("files notes in the folders of steps 1 and 2", () => {
    expect(
      Object.fromEntries(
        ["vision", "goal-answer", "src-vision"].map((id) => [id, note(id).path])
      )
    ).toStrictEqual({
      vision: ["1 Vision"],
      "goal-answer": ["1 Vision", "Goals"],
      "src-vision": ["Sources", "Conversations", "With the board"],
    });

    const root = folderTree(brain.notes);
    expect(root.notes.map((candidate) => candidate.id)).toStrictEqual([
      "company",
    ]);
    expect(root.folders.map((folder) => folder.name)).toStrictEqual([
      "1 Vision",
      "2 Inventory",
      "Sources",
    ]);
  });

  it("keeps what an import brought in on its source, so it holds the context the other notes come from", () => {
    const directory = sourceContents(ws, "src-directory");
    expect(directory?.rows.map((row) => row.teamId)).toContain("team-service");
    const refresh = sourceContents(ws, "src-directory-refresh");
    const service = refresh?.rows.find((row) => row.teamId === "team-service");
    expect({ people: service?.people, before: service?.before }).toStrictEqual({
      people: 15,
      before: 14,
    });
    expect(refresh?.rows).toHaveLength(6);
    expect(sourceContents(ws, "src-vision")).toBeUndefined();
  });

  it("files sources by the way they were collected, in a fixed order", () => {
    expect(
      Object.fromEntries(
        [
          "src-employee-01",
          "src-service",
          "src-pulse",
          "src-desk",
          "src-directory",
        ].map((id) => [id, note(id).path])
      )
    ).toStrictEqual({
      "src-employee-01": ["Sources", "Conversations", "Employee interviews"],
      "src-service": ["Sources", "Conversations", "Stakeholder interviews"],
      "src-pulse": ["Sources", "Pulse"],
      "src-desk": ["Sources", "Documents"],
      "src-directory": ["Sources", "Connections"],
    });
    expect(note("src-employee-01").summary).toMatch(
      /^Service desk · Chat interview/u
    );
    // Under Conversations only folders, so nothing hides below an open one.
    const sources = folderIn(folderTree(brain.notes).folders, "Sources");
    const conversations = folderIn(sources.folders, "Sources/Conversations");
    expect(conversations.notes).toStrictEqual([]);
    expect(conversations.folders.map((folder) => folder.name)).toStrictEqual([
      "With the board",
      "Stakeholder interviews",
      "Employee interviews",
      "Chats with Grasp",
    ]);
    expect(sources.folders.map((folder) => folder.key)).toStrictEqual([
      "Sources/Conversations",
      "Sources/Pulse",
      "Sources/Documents",
      "Sources/Connections",
    ]);
  });

  it("names in a source the statements said in it", () => {
    expect(note("src-mortgage").statementIds).toStrictEqual(
      expect.arrayContaining(["st-lenders", "st-complete"])
    );
  });

  it("makes the Vision page the 1 Vision folder itself, not a note inside it", () => {
    const [visionFolder] = folderTree(brain.notes).folders;
    expect(visionFolder?.note?.id).toBe("vision");
    expect(visionFolder?.notes.map((candidate) => candidate.id)).not.toContain(
      "vision"
    );
    expect(visionFolder?.folders.map((folder) => folder.name)).toStrictEqual([
      "Goals",
    ]);
  });

  it("leaves workflows and their exports and run logs to the Workflows page", () => {
    const ids = brain.notes.map((candidate) => candidate.id);
    for (const id of [
      "client-onboarding",
      "email-triage",
      "src-crm",
      "src-runlog",
    ]) {
      expect(ids).not.toContain(id);
    }
    expect(brain.notes.every((candidate) => candidate.step <= 2)).toBeTruthy();
  });

  it("only links to notes that exist, from links, points, side panel and timeline alike", () => {
    const ids = new Set(brain.notes.map((each) => each.id));
    const dangling = brain.notes.flatMap((each) =>
      [
        ...each.links,
        ...each.backlinks,
        ...each.points.flatMap((point) =>
          point.refs.flatMap((ref) => (ref.to === undefined ? [] : [ref.to]))
        ),
        ...each.linked.flatMap((group) =>
          group.refs.flatMap((ref) => (ref.to === undefined ? [] : [ref.to]))
        ),
        ...each.timeline.flatMap((entry) =>
          entry.to === undefined ? [] : [entry.to]
        ),
      ]
        .filter((id) => !ids.has(id))
        .map((id) => `${each.id} → ${id}`)
    );
    expect(dangling).toStrictEqual([]);
  });

  it("opens every note with one sentence and a few short points, per kind", () => {
    const team = note("team-service");
    const candidate = note("cand-email");
    expect({
      team: team.summary,
      teamUses: words(team, "They use"),
      candidateTeams: words(candidate, "Teams"),
    }).toStrictEqual({
      // Its size, never who of it talked, nor how many.
      team: "15 people.",
      teamUses: "Outlook, CRM, Microsoft Copilot",
      candidateTeams: "Customer service, Mortgage advice",
    });
    expect(
      candidate.points.find((point) => point.label === "In Workflows")?.refs
    ).toStrictEqual([
      { label: "Drawn as a workflow", workflowId: "email-triage" },
    ]);

    for (const each of brain.notes) {
      expect(each.summary.length).toBeGreaterThan(0);
      expect(each.points.length).toBeLessThanOrEqual(5);
    }
  });

  it("keeps a timeline of when each fact came in, oldest first", () => {
    const { timeline } = note("cand-email");
    expect(timeline.map((entry) => entry.date)).toStrictEqual(
      timeline.map((entry) => entry.date).toSorted()
    );
    expect(timeline.at(-1)).toMatchObject({
      date: "2026-09-10",
      workflowId: "email-triage",
    });
    expect(timeline.flatMap((entry) => entry.quotes)).toContainEqual(
      expect.objectContaining({
        statementId: "st-inbox",
        sourceId: "src-service",
      })
    );
    expect(note("vision").open).toStrictEqual(["Budget for AI set"]);
  });

  it("shows sources first in the side panel, then linked notes and the drawn workflows", () => {
    const { linked } = note("cand-email");
    expect(linked[0]?.title).toBe("Sources");
    expect(linked[0]?.refs).toContainEqual({
      label: "Interview with customer service",
      to: "src-service",
    });
    expect(linked.map((group) => group.title)).toStrictEqual(
      expect.arrayContaining(["Teams", "On the Workflows page"])
    );
  });

  it("finds statements that name a note without linking to it", () => {
    const outlook = note("tool-outlook");
    expect(outlook.mentions.length).toBeGreaterThan(0);
    for (const mention of outlook.mentions) {
      expect(outlook.statementIds).not.toContain(mention.statementId);
    }
    // A name that ends in an accent is found as any other.
    const [said] = ws.statements;
    if (said === undefined) {
      throw new Error("Nothing said");
    }
    const quality = noteIn(
      {
        ...ws,
        tools: ws.tools.map((tool) =>
          tool.id === "tool-crm" ? { ...tool, name: "Qualité" } : tool
        ),
        statements: [
          { ...said, id: "st-quality", text: "Ask Qualité first", toolIds: [] },
        ],
      },
      "tool-crm"
    );
    expect(
      quality.mentions.map(({ statementId }) => statementId)
    ).toStrictEqual(["st-quality"]);
  });

  it("links a source straight to what its statements are about, with backlinks both ways", () => {
    expect(note("src-service").links).toStrictEqual(
      expect.arrayContaining(["team-service", "tool-outlook", "cand-email"])
    );
    expect(note("team-service").backlinks).toContain("src-service");
    expect(note("cand-email").backlinks).toContain("src-service");
    for (const id of ["team-service", "cand-email", "tool-outlook"]) {
      expect(note(id).statementIds).toContain("st-inbox");
    }
  });

  it("points at a statement where it was said, as the source and the statement", () => {
    const about = note("gap-forwarding")
      .points.flatMap((point) => point.refs)
      .find((ref) => ref.statement !== undefined);
    expect(about).toStrictEqual({
      label:
        "“Complex questions go to an advisor by forwarding the email, and answers get lost”",
      to: "src-service",
      statement: "st-forward",
    });
    expect(note("gap-forwarding").statementIds).toStrictEqual(["st-forward"]);
    for (const each of brain.notes) {
      for (const target of each.links) {
        expect(target.startsWith("st-")).toBeFalsy();
      }
    }
  });
});

describe("the inventory", () => {
  const ws = testWorkspace();

  it("gives each source folder a page of what it holds", () => {
    // Like the Vision page is its folder: what this way of collecting adds, and what came in.
    const conversations = noteIn(ws, "sources-conversations");
    expect(conversations.path).toStrictEqual(["Sources", "Conversations"]);
    expect(
      folderTree(buildBrain(ws).notes).folders.find(
        (folder) => folder.key === "Sources"
      )?.folders[0]?.note?.id
    ).toBe("sources-conversations");
    expect({
      points: conversations.points,
      open: conversations.open,
    }).toStrictEqual({ points: [], open: [] });
    expect(conversations.timeline.map((entry) => entry.to)).toContain(
      "src-vision"
    );
  });

  it("says what the brain holds as one list, joined as the language does", () => {
    expect(words(noteIn(ws, "company"), "In the brain")).toMatch(
      /^\d+ teams?, \d+ statements?,? and \d+ pieces? of work$/u
    );
  });

  it("says how many questions are still open, and nothing under Added for a document without statements", () => {
    expect(words(noteIn(ws, "company"), "Still open")).toMatch(
      /^\d+ questions?$/u
    );
    // A document without statements says nothing under "Added"; its text speaks for itself.
    expect(
      noteIn(ws, "src-ai-policy").points.map((point) => point.label)
    ).not.toContain("Added");
  });

  it("counts a team as interviewed only when a source speaks for it, not when others mention it", () => {
    // Employees' interviews count by team, however many sources a team's come as: never how many talked.
    expect(words(noteIn(ws, "company"), "Interviews")).toBe(
      "Stakeholders of 5 of 5 invited teams, Employee interviews from 4 teams"
    );
    const employeesOf = (teamIds: string[][]): Workspace => {
      const template = ws.sources.find(
        (source) => source.interviewee === "employee"
      );
      return {
        ...ws,
        sources: [
          ...ws.sources.filter((source) => source.interviewee !== "employee"),
          ...teamIds.flatMap((ids, index) =>
            template
              ? [{ ...template, id: `src-employees-${index}`, teamIds: ids }]
              : []
          ),
        ],
      };
    };
    // No line for employees until a source speaks for a team.
    expect(
      [[], [[]], [["team-finance"], ["team-finance"]]].map((teamIds) =>
        words(noteIn(employeesOf(teamIds), "company"), "Interviews")
      )
    ).toStrictEqual([
      "Stakeholders of 5 of 5 invited teams",
      "Stakeholders of 5 of 5 invited teams",
      "Stakeholders of 5 of 5 invited teams, Employee interviews from 1 team",
    ]);
    // Whether it was interviewed, never by whom or when.
    expect(words(noteIn(ws, "team-mortgage"), "Interviewed")).toBe("Yes");
    expect(noteIn(ws, "team-mortgage").summary).toBe("9 people.");
  });

  it("counts a team whose stakeholder no source speaks for as not interviewed yet", () => {
    const notYet = {
      ...ws,
      sources: ws.sources.map((source) =>
        source.id === "src-compliance" ? { ...source, teamIds: [] } : source
      ),
    };
    const compliance = noteIn(notYet, "team-compliance");
    expect({
      notInterviewed: compliance.tags.includes("not-interviewed"),
      open: compliance.open,
    }).toStrictEqual({
      notInterviewed: true,
      open: ["Interviewed: the head of compliance"],
    });
    expect(words(compliance, "Interviewed")).toMatch(
      /^Head of compliance, invited Aug 29, 2026, not interviewed yet/u
    );
    expect(words(noteIn(notYet, "company"), "Interviews")).toMatch(
      /^Stakeholders of 4 of 5 invited teams/u
    );
  });

  it("keeps an interview as an article on its source, and roles on its team", () => {
    const interview = noteIn(ws, "src-compliance");
    expect(interview.path).toStrictEqual([
      "Sources",
      "Conversations",
      "Stakeholder interviews",
    ]);
    expect(interview.article?.[0]).toMatch(
      /^Complaints are registered by hand/u
    );
    expect(interview.tags).toContain("article");
    expect(words(noteIn(ws, "team-service"), "Roles")).toBe(
      "Head of customer service (1) and Service desk (14)"
    );
  });

  it("links tools to the pieces of work they come up in, and says whether they are AI", () => {
    const excel = noteIn(ws, "tool-excel");
    expect(words(excel, "Pieces of work")).toContain(
      "Weekly management report"
    );
    expect(excel.links).toContain("cand-report");
    expect(words(noteIn(ws, "cand-report"), "Tools")).toBe(
      "Excel, Word, Exact Online, CRM"
    );
  });

  it("links a tool to a workflow by its whole name, so Mail is not Gmail", () => {
    const [triage] = ws.workflows;
    if (!triage) {
      throw new Error("No workflow");
    }
    const mailed = {
      ...ws,
      tools: [
        ...ws.tools,
        {
          id: "tool-mail",
          name: "Mail",
          teamIds: ["team-finance"],
          sourceId: "src-finance",
        },
      ],
      workflows: [
        ...ws.workflows,
        {
          ...triage,
          id: "gmail-triage",
          name: "Gmail triage",
          baseline: { ...triage.baseline, steps: [{ tool: "Gmail" }] },
        },
        {
          ...triage,
          id: "mail-triage",
          name: "Mail triage",
          baseline: { ...triage.baseline, steps: [{ tool: "Excel, mail" }] },
        },
      ],
    };
    expect(words(noteIn(mailed, "tool-mail"), "Pieces of work")).toBe(
      "Mail triage"
    );
  });

  it("says whether a tool is AI, as the team said it", () => {
    const unseen = {
      id: "tool-checklist",
      name: "Paper checklist",
      teamIds: ["team-onboarding"],
      sourceId: "src-onboarding",
    };
    expect({
      unknown: words(
        noteIn({ ...ws, tools: [...ws.tools, unseen] }, "tool-checklist"),
        "AI"
      ),
      said: words(
        noteIn(
          { ...ws, tools: [...ws.tools, { ...unseen, ai: "none" as const }] },
          "tool-checklist"
        ),
        "AI"
      ),
    }).toStrictEqual({
      unknown: "Unknown",
      said: "No AI, as the team said it",
    });
  });

  it("keeps a goal a team names as a statement in its source, apart from the board goals", () => {
    expect(noteIn(ws, "src-finance").statementIds).toContain("st-monday");
    expect(noteIn(ws, "goal-numbers").path).toStrictEqual([
      "1 Vision",
      "Goals",
    ]);
  });
});

describe("a living brain", () => {
  const ws = testWorkspace();

  // The board changes who approves a new tool in a later check-in: a new answer next to the old one.
  const reapproved = {
    ...ws,
    vision: {
      ...ws.vision,
      toolApproval: [
        ...ws.vision.toolApproval,
        {
          text: "The COO alone",
          sourceId: "src-board-checkin",
          date: "2026-09-23",
        },
      ],
    },
  };

  it("keeps an answer that changed, and shows the newest", () => {
    const vision = noteIn(reapproved, "vision");
    expect(words(vision, "Who approves a new tool")).toBe("The COO alone");
    expect(words(vision, "Monthly budget for AI")).toBe("Not answered yet");
    expect(
      vision.timeline.find((entry) => entry.title.startsWith("Changed"))
    ).toMatchObject({
      date: "2026-09-23",
      title: "Changed the answer to: Who approves a new tool",
      detail:
        "Was: The COO, after a check by IT. Anything that costs money goes past the CFO as well.",
    });
  });

  it("keeps an earlier team size when the directory is imported again", () => {
    const team = noteIn(ws, "team-service");
    expect(
      team.timeline.find((entry) => entry.title === "Size changed to 15")
    ).toMatchObject({ date: "2026-09-22", to: "src-directory-refresh" });
    expect(team.links).toStrictEqual(
      expect.arrayContaining(["src-directory", "src-directory-refresh"])
    );
  });

  it("keeps a new stakeholder as history", () => {
    const changed = {
      ...ws,
      teams: ws.teams.map((team) =>
        team.id === "team-finance"
          ? {
              ...team,
              stakeholders: [
                ...team.stakeholders,
                { role: "CFO", sourceId: "src-finance", date: "2026-08-28" },
              ],
            }
          : team
      ),
    };
    const finance = noteIn(changed, "team-finance");
    expect(finance.timeline.map((entry) => entry.title)).toContain(
      "Stakeholder changed to the CFO"
    );
    expect(words(finance, "Interviewed")).toBe("Yes");
  });

  it("keeps an adjusted goal as a new version, and shows the newest", () => {
    const goal = noteIn(ws, "goal-numbers");
    expect(goal.title).toBe(
      "The board sees this week’s numbers by 9:00 on Monday"
    );
    expect(words(goal, "Before")).toBe(
      "The board sees this week’s numbers on Monday morning"
    );
    expect(words(goal, "Set in")).toBe(
      "Vision conversation with the board, Aug 25, 2026"
    );
    expect(
      goal.timeline.find((entry) => entry.title.startsWith("Adjusted"))
    ).toMatchObject({ date: "2026-09-23", to: "src-board-checkin" });
  });

  it("keeps a statement said again later as its own highlight in its own source", () => {
    const invoices = noteIn(ws, "cand-invoices");
    expect(invoices.statementIds.indexOf("st-approvals")).toBeLessThan(
      invoices.statementIds.indexOf("st-approvals-still")
    );
    expect(noteIn(ws, "src-finance").statementIds).toContain("st-approvals");
    expect(noteIn(ws, "src-agent-finance").statementIds).toContain(
      "st-approvals-still"
    );
  });

  it("keeps what people say after step 2 in the brain", () => {
    const chat = noteIn(ws, "src-agent-finance");
    expect(chat.path).toStrictEqual([
      "Sources",
      "Conversations",
      "Chats with Grasp",
    ]);
    expect(chat.step).toBe(2);
    expect(words(noteIn(ws, "cand-invoices"), "What was said")).toContain(
      "4 time wasters"
    );
    expect(noteIn(ws, "cand-invoices").statementIds).toContain("st-vat");
  });

  it("counts every team that names a tool, also in a later conversation", () => {
    const said = {
      ...ws,
      statements: [
        ...ws.statements,
        {
          id: "st-new",
          kind: "tool" as const,
          text: "We now export Exact to Excel",
          sourceId: "src-agent-finance",
          teamIds: ["team-compliance"],
          toolIds: ["tool-exact"],
        },
      ],
    };
    expect(words(noteIn(said, "tool-exact"), "Named by")).toBe(
      "Finance, Compliance"
    );
  });

  it("keeps the company and source timelines to their own events", () => {
    const company = noteIn(ws, "company");
    expect(company.timeline.length).toBeLessThan(ws.sources.length);
    expect(company.timeline.at(-1)).toMatchObject({
      title: "Every invited team interviewed",
      date: "2026-09-01",
    });
    expect(
      noteIn(ws, "src-tools-decision").timeline.map((entry) => entry.title)
    ).toStrictEqual(["Came in"]);
    expect(
      noteIn(reapproved, "src-board-checkin").timeline.map(
        (entry) => entry.title
      )
    ).toContain("Changed the answer to: Who approves a new tool");
  });
});

const day = (date: string): NoteEvent => ({
  date,
  title: date,
  quotes: [],
  own: false,
});

describe(splitTimeline, () => {
  it("leaves a short timeline whole", () => {
    const events = [
      "2026-08-01",
      "2026-08-02",
      "2026-08-03",
      "2026-08-04",
      "2026-08-05",
      "2026-08-06",
      "2026-08-07",
    ].map(day);
    expect(splitTimeline(events)).toStrictEqual({
      earlier: [],
      recent: events,
    });
  });

  it("shows the latest events and folds the ones before by month", () => {
    const events = [
      "2026-07-30",
      "2026-08-01",
      "2026-08-20",
      "2026-09-01",
      "2026-09-02",
      "2026-09-03",
      "2026-09-04",
      "2026-09-05",
    ].map(day);
    const { earlier, recent } = splitTimeline(events);
    expect(recent.map((entry) => entry.date)).toStrictEqual([
      "2026-09-01",
      "2026-09-02",
      "2026-09-03",
      "2026-09-04",
      "2026-09-05",
    ]);
    expect(
      earlier.map((month) => [month.month, month.events.length])
    ).toStrictEqual([
      ["2026-07", 1],
      ["2026-08", 2],
    ]);
  });

  it("folds a week's entry with the import it follows across a month boundary", () => {
    const interview = { ...day("2026-03-30"), sortedOn: "2026-04-01" };
    const { earlier } = splitTimeline(
      [day("2026-04-01"), interview, day("2026-04-10"), day("2026-05-01")],
      1
    );
    expect(
      earlier.map(({ month, events }) => [
        month,
        events.map(({ date }) => date),
      ])
    ).toStrictEqual([["2026-04", ["2026-04-01", "2026-03-30", "2026-04-10"]]]);
  });
});

describe(mentionParts, () => {
  const notes = [
    { id: "crm", title: "CRM" },
    { id: "team-mortgage", title: "Mortgage advice" },
    { id: "advice", title: "Advice" },
  ];

  it("links each named note once, on whole words, ignoring case, preferring the longest title", () => {
    expect(
      mentionParts(
        "Files go to mortgage advice via the CRM; the CRM is slow and CRMs differ.",
        notes
      )
    ).toStrictEqual([
      "Files go to ",
      { id: "team-mortgage", label: "mortgage advice" },
      " via the ",
      { id: "crm", label: "CRM" },
      "; the CRM is slow and CRMs differ.",
    ]);
  });

  it("links a name that starts or ends with an accent or a sign, and not one inside a longer word", () => {
    expect(
      mentionParts("Not C++20 or Qualités: Ökologie asks Qualité for C++.", [
        { id: "eco", title: "Ökologie" },
        { id: "quality", title: "Qualité" },
        { id: "cpp", title: "C++" },
      ])
    ).toStrictEqual([
      "Not C++20 or Qualités: ",
      { id: "eco", label: "Ökologie" },
      " asks ",
      { id: "quality", label: "Qualité" },
      " for ",
      { id: "cpp", label: "C++" },
      ".",
    ]);
  });

  it("leaves text whole when it names nothing, and ignores titles too short to be a name", () => {
    expect(mentionParts("HR asks for help.", notes)).toStrictEqual([
      "HR asks for help.",
    ]);
    expect(mentionParts("HR asks.", [{ id: "hr", title: "HR" }])).toStrictEqual(
      ["HR asks."]
    );
  });
});

describe("processIds", () => {
  const ws = testWorkspace();
  const note = (id: string) => noteIn(ws, id);

  it("gives tools their connector’s logo, else none", () => {
    expect(note("tool-crm").logoSrc).toMatch(/salesforce\.svg$/u);
    expect(note("tool-portal").logoSrc).toBeUndefined();
    expect(note("team-onboarding").logoSrc).toBeUndefined();
  });

  it("gives a note the standard processes of the workflows it leads to, once each", () => {
    expect(note("team-onboarding").processIds).toStrictEqual(["o2c"]);
    expect(note("vision").processIds).toStrictEqual([]);
  });
});

describe("a brain of a deployment that holds nothing yet", () => {
  // As core's `brain.read` gives it before any onboarding or records:
  // no kickoff (a vision page without a source), no teams, no records.
  const empty: Workspace = {
    company: { name: "Organization", sector: "", people: 0 },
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
    connections: [
      {
        name: "Microsoft 365",
        status: "available",
        matches: ["Microsoft 365"],
      },
    ],
  };

  it("is the company, its vision page and the empty source folders, linked to nothing that isn't there", () => {
    const { notes } = buildBrain(empty);
    const ids = notes.map(({ id }) => id);
    expect({
      ids,
      dangling: notes
        .flatMap(({ links }) => links)
        .filter((id) => !ids.includes(id)),
    }).toStrictEqual({
      ids: [
        "company",
        "vision",
        "sources-conversations",
        "sources-pulse",
        "sources-documents",
        "sources-connections",
      ],
      dangling: [],
    });
  });
});

describe("a brain of the onboarding alone, as core reads it for an admin", () => {
  // As core's `brain.read` gives an admin before the brain's records:
  // the kickoff and the staff list, a team lead's finished interview as
  // its team's stakeholder interview, a document shared and the tools it
  // names, nothing said in any of them.
  const onboarding: Workspace = {
    company: { name: "Organization", sector: "An accounting firm.", people: 3 },
    vision: {
      ambition: "Every client gets their numbers within a week.",
      whyNow: "Copying invoices by hand.",
      inviteTeamIds: ["team-finance", "team-legal"],
      budget: [],
      toolApproval: [],
      sourceId: "src-kickoff",
      version: 1,
    },
    goals: [],
    teams: [
      {
        id: "team-finance",
        name: "Finance",
        sourceId: "src-roster",
        counts: [{ sourceId: "src-roster", date: "2026-10-01", people: 2 }],
        stakeholders: [
          {
            role: "Head of finance",
            sourceId: "src-roster",
            date: "2026-10-01",
          },
        ],
      },
      {
        id: "team-legal",
        name: "Legal",
        sourceId: "src-roster",
        counts: [{ sourceId: "src-roster", date: "2026-10-01", people: 1 }],
        stakeholders: [
          { role: "Team lead", sourceId: "src-roster", date: "2026-10-01" },
        ],
      },
    ],
    teamGroups: [],
    teamGroupsRevision: null,
    interviewWeeks: [],
    tools: [
      {
        id: "tool.document-exact-online",
        name: "Exact Online",
        teamIds: ["team-finance"],
        sourceId: "src.document-booking",
      },
    ],
    sources: [
      {
        id: "src-kickoff",
        kind: "interview",
        title: "Kickoff",
        date: "2026-09-28",
        step: 1,
      },
      {
        id: "src-roster",
        kind: "import",
        connection: "directory",
        title: "Staff list",
        date: "2026-10-01",
        step: 2,
      },
      {
        id: "src.lead-finance",
        kind: "interview",
        title: "Interview with Finance",
        date: "2026-10-05",
        who: "Head of finance",
        step: 2,
        interviewee: "stakeholder",
        teamIds: ["team-finance"],
      },
      {
        id: "src.document-booking",
        kind: "document",
        title: "booking.docx",
        date: "2026-10-02",
        step: 2,
      },
    ],
    statements: [],
    candidates: [],
    gaps: [],
    workflows: [],
    connections: [],
  };

  it("files the interview, the document and its tool, and counts only the interviewed team as interviewed", () => {
    const { notes } = buildBrain(onboarding);
    const ids = new Set(notes.map(({ id }) => id));
    const at = (id: string) => noteIn(onboarding, id);
    expect({
      paths: Object.fromEntries(
        [
          "src.lead-finance",
          "src.document-booking",
          "tool.document-exact-online",
        ].map((id) => [id, at(id).path])
      ),
      interviewed: words(at("team-finance"), "Interviewed"),
      legal: at("team-legal").tags.includes("not-interviewed"),
      dangling: notes
        .flatMap(({ links }) => links)
        .filter((id) => !ids.has(id)),
    }).toStrictEqual({
      paths: {
        "src.lead-finance": [
          "Sources",
          "Conversations",
          "Stakeholder interviews",
        ],
        "src.document-booking": ["Sources", "Documents"],
        "tool.document-exact-online": ["2 Inventory", "Tools", "Mentioned"],
      },
      interviewed: "Yes",
      legal: true,
      dangling: [],
    });
  });
});

// Core gives a member the conversations an admin added pooled
// (apps/core/src/brain/conversations.ts): one pool of a team's
// interviews, dated by its first week; what one gave dated by the Monday
// of its own week; and every value of a history in such a week ordered
// by that Monday (`week`), in the order their days gave them. An admin
// reads each conversation as added. The interviews: Friday of week 42,
// and Wednesday of week 46.
const monday = "2026-10-12";

/** A directory import on `date`. */
const directory = (id: string, date: string) => ({
  id,
  kind: "import" as const,
  connection: "directory" as const,
  title: `Directory of ${date}`,
  date,
});

/** `people` clerks, as a directory lists them. */
const clerks = (people: number) => [{ name: "Clerk", people }];

const pool = "src.conversations.accounts";
const ids = {
  member: { friday: pool, later: pool },
  admin: { friday: "src-talk-friday", later: "src-talk-later" },
};
/** The test company with Accounts and Zoning, three directory imports, a manual and the interviews, as `view` reads them. */
const read = (view: "member" | "admin"): Workspace => {
  const ws = testWorkspace();
  const talk = ids[view];
  const member = view === "member";
  return {
    ...ws,
    sources: [
      ...ws.sources,
      directory("src-dir-1", "2026-10-13"),
      directory("src-dir-2", "2026-10-20"),
      directory("src-dir-3", "2026-10-27"),
      {
        id: "src-manual",
        kind: "document",
        title: "Manual",
        date: "2026-10-13",
      },
      ...(member
        ? [
            {
              id: pool,
              kind: "interview" as const,
              title: "Interviews with Accounts",
              date: monday,
              step: 2 as const,
              interviewee: "employee" as const,
              teamIds: ["team-accounts"],
            },
          ]
        : [
            ["src-talk-friday", "2026-10-16"],
            ["src-talk-later", "2026-11-11"],
          ].map(([id = "", date = ""]) => ({
            id,
            kind: "interview" as const,
            title: `Interview ${id}`,
            date,
            who: "Clerk",
            step: 2 as const,
            interviewee: "employee" as const,
            teamIds: ["team-accounts"],
          }))),
    ],
    teams: [
      ...ws.teams,
      {
        id: "team-accounts",
        name: "Accounts",
        sourceId: "src-dir-1",
        counts: [
          {
            sourceId: "src-dir-1",
            date: "2026-10-13",
            ...(member ? { week: monday } : {}),
            people: 12,
            roles: clerks(6),
          },
          // Friday's interview: as of Monday for a member, after
          // Tuesday's import all the same.
          {
            sourceId: talk.friday,
            date: member ? monday : "2026-10-16",
            ...(member ? { week: monday } : {}),
            people: 15,
            roles: clerks(9),
          },
          // The second import didn't list Accounts: it hadn't changed.
          {
            sourceId: "src-dir-3",
            date: "2026-10-27",
            people: 20,
            roles: clerks(10),
          },
        ],
        stakeholders: [],
      },
      {
        id: "team-zoning",
        name: "Zoning",
        sourceId: "src-dir-1",
        counts: [
          { sourceId: "src-dir-1", date: "2026-10-13", people: 8 },
          { sourceId: "src-manual", date: "2026-10-14", people: 9 },
          { sourceId: "src-dir-2", date: "2026-10-20", people: 10 },
        ],
        stakeholders: [],
      },
    ],
    goals: [
      ...ws.goals,
      {
        id: "goal-pay",
        versions: [
          {
            sourceId: "src-manual",
            date: "2026-10-13",
            ...(member ? { week: monday } : {}),
            title: "Pay in a month",
            howWeNotice: "",
          },
          {
            sourceId: talk.friday,
            date: member ? monday : "2026-10-16",
            ...(member ? { week: monday } : {}),
            title: "Pay in a week",
            howWeNotice: "",
          },
        ],
        workflows: [],
      },
    ],
    candidates: [...ws.candidates, { id: "cand-pay", name: "Paying invoices" }],
    statements: [
      ...ws.statements,
      {
        id: "st-friday",
        kind: "blocker",
        text: "Invoices wait for a stamp.",
        sourceId: talk.friday,
        ...(member ? { date: monday } : {}),
        teamIds: ["team-accounts"],
        toolIds: [],
        candidateId: "cand-pay",
      },
      {
        id: "st-later",
        kind: "blocker",
        text: "Invoices wait for a signature.",
        sourceId: talk.later,
        ...(member ? { date: "2026-11-09" } : {}),
        teamIds: ["team-accounts"],
        toolIds: [],
        candidateId: "cand-pay",
      },
    ],
    gaps: [
      ...ws.gaps,
      {
        id: "gap-late",
        question: "Who approves a late invoice?",
        owner: "Controller",
        sourceId: talk.later,
        ...(member ? { date: "2026-11-09" } : {}),
        about: ["team-accounts"],
      },
    ],
  };
};

/** What each directory import listed of Accounts and Zoning (`sourceContents`). */
const directoryRowsOf = (ws: Workspace) =>
  ["src-dir-1", "src-dir-2", "src-dir-3"].map((id) =>
    sourceContents(ws, id)
      ?.rows.filter(({ teamId }) =>
        ["team-accounts", "team-zoning"].includes(teamId)
      )
      .map(({ teamId, people, before, roles }) => ({
        teamId,
        people,
        before,
        clerks: roles[0]?.people,
      }))
  );

/**
 * What the staff list and a later directory import listed of Accounts, as
 * `view` reads them. The staff list as core gives it
 * (apps/core/src/brain/onboarding-facts.ts): an admin its count of the day it was
 * saved, with roles; a member the confirmed count, of that day or before a
 * later save. An admin's record then gives Accounts a count citing the
 * staff list a week on.
 */
const staffListRowsAs = (view: "member" | "admin") => {
  const member = view === "member";
  const ws: Workspace = {
    ...testWorkspace(),
    sources: [
      {
        ...directory("src-roster", member ? "2026-10-15" : "2026-10-13"),
        title: "Staff list",
        step: 2,
      },
      directory("src-dir-later", "2026-10-27"),
    ],
    teams: [
      {
        id: "team-accounts",
        name: "Accounts",
        sourceId: "src-roster",
        counts: [
          {
            sourceId: "src-roster",
            date: "2026-10-13",
            people: 12,
            ...(member ? {} : { roles: clerks(6) }),
          },
          { sourceId: "src-roster", date: "2026-10-20", people: 30 },
          {
            sourceId: "src-dir-later",
            date: "2026-10-27",
            people: 20,
            roles: clerks(10),
          },
        ],
        stakeholders: [],
      },
    ],
  };
  return ["src-roster", "src-dir-later"].map((id) =>
    sourceContents(ws, id)?.rows.map(({ people, before, roles }) => ({
      people,
      before,
      clerks: roles[0]?.people,
    }))
  );
};

/** How Accounts' sizes and the goal read, oldest first. */
const historiesOf = (ws: Workspace) => {
  const team = noteIn(ws, "team-accounts");
  const goal = noteIn(ws, "goal-pay");
  return {
    sizes: team.timeline
      .filter(
        ({ title }) =>
          title.startsWith("Found in") || title.startsWith("Size changed")
      )
      .map(({ title }) => title),
    goal: goal.title,
    setIn: words(goal, "Set in"),
    wordings: goal.timeline.map(({ title }) => title),
  };
};

/** When what the interviews said and asked reads as heard, as `view` reads them. */
const heardOf = (ws: Workspace, view: "member" | "admin") => {
  const work = noteIn(ws, "cand-pay");
  const gap = noteIn(ws, "gap-late");
  const sources = new Set(Object.values(ids[view]));
  const statements = ws.statements.filter(({ id }) =>
    ["st-friday", "st-later"].includes(id)
  );
  return {
    said: work.timeline
      .filter(
        ({ to, quotes }) =>
          to !== undefined && sources.has(to) && quotes.length > 0
      )
      .map(({ date, quotes }) => ({
        date,
        quotes: quotes.map(({ statementId }) => statementId),
      })),
    openSince: gap.summary,
    noticed: gap.timeline[0]?.date,
    lastHeard: kernOf(
      "team-accounts",
      statements.flatMap((statement) =>
        ws.sources
          .filter(({ id }) => id === statement.sourceId)
          .map((source) => ({
            statement,
            place: { source, context: [], own: 0 },
          }))
      )
    ).lastHeard,
  };
};

/** `read(view)` with a stamp both interviews say Accounts waits for, named in Friday's, and the late invoice asked about both. */
const withStamp = (view: "member" | "admin"): Workspace => {
  const ws = read(view);
  return {
    ...ws,
    tools: [
      ...ws.tools,
      {
        id: "tool-stamp",
        name: "Stamp",
        teamIds: ["team-accounts"],
        sourceId: ids[view].friday,
        ...(view === "member" ? { date: monday } : {}),
      },
    ],
    statements: ws.statements.map((statement) =>
      ["st-friday", "st-later"].includes(statement.id)
        ? { ...statement, toolIds: ["tool-stamp"] }
        : statement
    ),
    gaps: ws.gaps.map((gap) =>
      gap.id === "gap-late"
        ? { ...gap, about: [...gap.about, "st-friday", "st-later"] }
        : gap
    ),
  };
};

/** Each event of a note's exported timeline: its day and the statements it quotes. */
const exportedOf = (note: Note) => {
  const events: { day: string; quotes: string[] }[] = [];
  const timeline =
    noteMarkdown(note, {
      baseUrl: "https://grasp.example",
      exportedOn: "2026-12-01",
    })
      .split("## Timeline\n")[1]
      ?.split("\n#")[0] ?? "";
  for (const line of timeline.split("\n")) {
    const shown = /^- \*\*(?<day>[^*]+)\*\*/u.exec(line)?.groups?.day;
    const quoted = /^ {2}- \[.*#(?<id>[^)#]+)\)$/u.exec(line)?.groups?.id;
    if (shown !== undefined) {
      events.push({ day: shown, quotes: [] });
    } else if (quoted !== undefined) {
      events.at(-1)?.quotes.push(quoted);
    }
  }
  return events;
};

/** Each event of a note's timeline: its day, title and the statements it quotes, on screen and as exported. */
const quotedOf = (note: Note) => ({
  timeline: note.timeline.map(({ date, title, quotes }) => ({
    date,
    title,
    quotes: quotes.map(({ statementId }) => statementId),
  })),
  exported: exportedOf(note),
});

/**
 * `read(view)` with Permits: listed by Tuesday's import, then Thursday's,
 * then given a size by Friday's interview, and a stakeholder named on
 * `named` by the manual.
 */
const withPermits = (view: "member" | "admin", named: string): Workspace => {
  const ws = read(view);
  const member = view === "member";
  const week = member ? { week: monday } : {};
  return {
    ...ws,
    sources: [...ws.sources, directory("src-dir-thursday", "2026-10-15")],
    teams: [
      ...ws.teams,
      {
        id: "team-permits",
        name: "Permits",
        sourceId: "src-dir-1",
        counts: [
          { sourceId: "src-dir-1", date: "2026-10-13", ...week, people: 4 },
          {
            sourceId: "src-dir-thursday",
            date: "2026-10-15",
            ...week,
            people: 5,
          },
          {
            sourceId: ids[view].friday,
            date: member ? monday : "2026-10-16",
            ...week,
            people: 6,
          },
        ],
        stakeholders: [
          { sourceId: "src-manual", date: named, role: "Permit lead" },
        ],
      },
    ],
  };
};

/** Permits' sizes and stakeholder, in the order its timeline gives them. */
const permitsOf = (ws: Workspace) =>
  noteIn(ws, "team-permits").timeline.map(({ title }) => title);

/** Permits' timeline with its stakeholder named on `named`, as a member and an admin read it. */
const permitsOn = (named: string) => ({
  member: permitsOf(withPermits("member", named)),
  admin: permitsOf(withPermits("admin", named)),
});

describe("a brain with conversations an admin added, as a member and an admin read it", () => {
  it("lists each directory import's own teams, the rest as the import before listed them, whatever came in between", () => {
    const listed = [
      [
        {
          teamId: "team-accounts",
          people: 12,
          before: undefined,
          clerks: 6,
        },
        {
          teamId: "team-zoning",
          people: 8,
          before: undefined,
          clerks: undefined,
        },
      ],
      // Accounts unchanged, as the first listed it, not the interview;
      // Zoning changed from what the first listed, not the manual.
      [
        {
          teamId: "team-accounts",
          people: 12,
          before: undefined,
          clerks: 6,
        },
        { teamId: "team-zoning", people: 10, before: 8, clerks: undefined },
      ],
      [
        { teamId: "team-accounts", people: 20, before: 12, clerks: 10 },
        {
          teamId: "team-zoning",
          people: 10,
          before: undefined,
          clerks: undefined,
        },
      ],
    ];
    expect({
      member: directoryRowsOf(read("member")),
      admin: directoryRowsOf(read("admin")),
    }).toStrictEqual({ member: listed, admin: listed });
  });

  it("lists no count dated after the import it cites, keeping the staff list's own", () => {
    expect({
      member: staffListRowsAs("member"),
      admin: staffListRowsAs("admin"),
    }).toStrictEqual({
      member: [
        [{ people: 12, before: undefined, clerks: undefined }],
        [{ people: 20, before: 30, clerks: 10 }],
      ],
      admin: [
        [{ people: 12, before: undefined, clerks: 6 }],
        [{ people: 20, before: 30, clerks: 10 }],
      ],
    });
  });

  it("keeps a team's sizes and a goal's wordings in the order they came in, each other source on its own day", () => {
    const same = {
      sizes: [
        "Found in Directory of 2026-10-13",
        "Size changed to 15",
        "Size changed to 20",
      ],
      goal: "Pay in a week",
      setIn: "Manual, Oct 13, 2026",
      wordings: ["Set in Manual", "Adjusted: Pay in a week"],
    };
    expect({
      member: historiesOf(read("member")),
      admin: historiesOf(read("admin")),
    }).toStrictEqual({ member: same, admin: same });
  });

  it("dates what a conversation of a pool said and asked by its own week, not the pool's first", () => {
    expect({
      member: heardOf(read("member"), "member"),
      admin: heardOf(read("admin"), "admin"),
    }).toStrictEqual({
      member: {
        said: [
          { date: monday, quotes: ["st-friday"] },
          { date: "2026-11-09", quotes: ["st-later"] },
        ],
        openSince:
          "Open since Nov 9, 2026. Until it is answered, this stays unknown, never zero.",
        noticed: "2026-11-09",
        lastHeard: "2026-11-09",
      },
      admin: {
        said: [
          { date: "2026-10-16", quotes: ["st-friday"] },
          { date: "2026-11-11", quotes: ["st-later"] },
        ],
        openSince:
          "Open since Nov 11, 2026. Until it is answered, this stays unknown, never zero.",
        noticed: "2026-11-11",
        lastHeard: "2026-11-11",
      },
    });
  });

  it("dates each quote of a pool by its own week, on a tool, a gap and their source, as exported too", () => {
    const member = withStamp("member");
    const admin = withStamp("admin");
    const noticed = {
      title: "Question raised: Who approves a late invoice?",
      quotes: [],
    };
    const gapOf = (ws: Workspace) => {
      const gap = noteIn(ws, "gap-late");
      return { openSince: gap.summary, ...quotedOf(gap) };
    };
    expect({
      member: {
        tool: quotedOf(noteIn(member, "tool-stamp")),
        gap: gapOf(member),
        source: quotedOf(noteIn(member, pool)),
      },
      admin: {
        tool: quotedOf(noteIn(admin, "tool-stamp")),
        gap: gapOf(admin),
        friday: quotedOf(noteIn(admin, "src-talk-friday")),
        later: quotedOf(noteIn(admin, "src-talk-later")),
      },
    }).toStrictEqual({
      member: {
        tool: {
          timeline: [
            {
              date: monday,
              title: "Named in Interviews with Accounts",
              quotes: ["st-friday"],
            },
            {
              date: "2026-11-09",
              title: "Talked about in Interviews with Accounts",
              quotes: ["st-later"],
            },
          ],
          exported: [
            { day: "Oct 12, 2026", quotes: ["st-friday"] },
            { day: "Nov 9, 2026", quotes: ["st-later"] },
          ],
        },
        // Dated as noticed, its week's own quote with it; Friday's on its week.
        gap: {
          openSince:
            "Open since Nov 9, 2026. Until it is answered, this stays unknown, never zero.",
          timeline: [
            {
              date: monday,
              title: "Talked about in Interviews with Accounts",
              quotes: ["st-friday"],
            },
            {
              date: "2026-11-09",
              title: "Noticed in Interviews with Accounts",
              quotes: ["st-later"],
            },
          ],
          exported: [
            { day: "Oct 12, 2026", quotes: ["st-friday"] },
            { day: "Nov 9, 2026", quotes: ["st-later"] },
          ],
        },
        source: {
          timeline: [
            { date: monday, title: "Came in", quotes: ["st-friday"] },
            { date: "2026-11-09", title: "Came in", quotes: ["st-later"] },
            { date: "2026-11-09", ...noticed },
          ],
          exported: [
            { day: "Oct 12, 2026", quotes: ["st-friday"] },
            { day: "Nov 9, 2026", quotes: ["st-later"] },
            { day: "Nov 9, 2026", quotes: [] },
          ],
        },
      },
      admin: {
        tool: {
          timeline: [
            {
              date: "2026-10-16",
              title: "Named in Interview src-talk-friday",
              quotes: ["st-friday"],
            },
            {
              date: "2026-11-11",
              title: "Talked about in Interview src-talk-later",
              quotes: ["st-later"],
            },
          ],
          exported: [
            { day: "Oct 16, 2026", quotes: ["st-friday"] },
            { day: "Nov 11, 2026", quotes: ["st-later"] },
          ],
        },
        gap: {
          openSince:
            "Open since Nov 11, 2026. Until it is answered, this stays unknown, never zero.",
          timeline: [
            {
              date: "2026-10-16",
              title: "Talked about in Interview src-talk-friday",
              quotes: ["st-friday"],
            },
            {
              date: "2026-11-11",
              title: "Noticed in Interview src-talk-later",
              quotes: ["st-later"],
            },
          ],
          exported: [
            { day: "Oct 16, 2026", quotes: ["st-friday"] },
            { day: "Nov 11, 2026", quotes: ["st-later"] },
          ],
        },
        friday: {
          timeline: [
            { date: "2026-10-16", title: "Came in", quotes: ["st-friday"] },
          ],
          exported: [{ day: "Oct 16, 2026", quotes: ["st-friday"] }],
        },
        later: {
          timeline: [
            { date: "2026-11-11", title: "Came in", quotes: ["st-later"] },
            { date: "2026-11-11", ...noticed },
          ],
          exported: [
            { day: "Nov 11, 2026", quotes: ["st-later"] },
            { day: "Nov 11, 2026", quotes: [] },
          ],
        },
      },
    });
  });

  it("keeps a source that came in with nothing said, and a tool named where nothing quotes it, on their own day", () => {
    const ws = withStamp("member");
    const quiet = {
      ...ws,
      statements: ws.statements.filter(({ id }) => id !== "st-friday"),
    };
    expect({
      tool: quotedOf(noteIn(quiet, "tool-stamp")).timeline,
      source: quotedOf(noteIn(quiet, pool)).timeline.slice(0, 2),
    }).toStrictEqual({
      tool: [
        {
          date: monday,
          title: "Named in Interviews with Accounts",
          quotes: [],
        },
        {
          date: "2026-11-09",
          title: "Talked about in Interviews with Accounts",
          quotes: ["st-later"],
        },
      ],
      source: [
        { date: monday, title: "Came in", quotes: [] },
        { date: "2026-11-09", title: "Came in", quotes: ["st-later"] },
      ],
    });
  });

  it("orders a team's sizes among its stakeholders by day, a size an interview gave after what came in before it", () => {
    const found = "Found in Directory of 2026-10-13";
    const named = "Stakeholder named: the permit lead";
    const [five, six] = ["Size changed to 5", "Size changed to 6"];
    const first = [named, found, five, six];
    // On Tuesday too: of one day, the sizes first, as the note lists them.
    const between = [found, named, five, six];
    const last = [found, five, six, named];
    expect({
      monday: permitsOn(monday),
      tuesday: permitsOn("2026-10-13"),
      wednesday: permitsOn("2026-10-14"),
      saturday: permitsOn("2026-10-17"),
    }).toStrictEqual({
      monday: { member: first, admin: first },
      tuesday: { member: between, admin: between },
      wednesday: { member: between, admin: between },
      saturday: { member: last, admin: last },
    });
  });

  it("orders a size an interview gave by the last day before it in its history, where a stakeholder shares that day", () => {
    expect(permitsOn("2026-10-15")).toStrictEqual({
      // A member reads the interview's week, not its day: no earlier than Thursday's import, so on
      // Thursday with it, the sizes first as the note lists them.
      member: [
        "Found in Directory of 2026-10-13",
        "Size changed to 5",
        "Size changed to 6",
        "Stakeholder named: the permit lead",
      ],
      admin: [
        "Found in Directory of 2026-10-13",
        "Size changed to 5",
        "Stakeholder named: the permit lead",
        "Size changed to 6",
      ],
    });
  });
});

/** A conversation for `teams` (the first the one it was with), as `fields` say. */
const talk = (
  id: string,
  teams: string[],
  fields: Partial<Workspace["sources"][number]> = {}
): Workspace["sources"][number] => ({
  id,
  kind: "interview",
  title: `Talk ${id}`,
  date: "2026-10-14",
  teamIds: teams,
  ...fields,
});

describe("which team an added conversation makes interviewed, and where it is filed, as an admin and a member read it", () => {
  // As core's `brain.read` gives each the conversations an admin added
  // (apps/core/src/brain/conversations.ts): an admin each as added; a
  // member one pool per kind and teams, the board's (step 1, no
  // interviewee) apart from a team's, which reads as employees'.
  const names = {
    "team-payables": "Payables",
    "team-finance": "Finance",
    "team-ledger": "Ledger",
    "team-chats": "Chats",
    "team-heard": "Heard",
    "team-docs": "Docs",
    "team-emps": "Emps",
    "team-unnamed": "Unnamed",
    "team-nostep": "Nostep",
    "team-firstlead": "Firstlead",
    "team-firstemp": "Firstemp",
  };
  const teamIds = Object.keys(names);
  // What the onboarding gives every reader: the kickoff, the board's, and
  // the company's opinions, which name no one interviewed and no team; and
  // a document of step 1, which is no conversation, so the Vision page's.
  const onboarding: Workspace["sources"] = [
    talk("src-kickoff", [], { title: "Kickoff", date: "2026-10-13", step: 1 }),
    talk(companyOpinionsSourceId, [], { step: 2 }),
    talk("src-strategy", [], { kind: "document", step: 1 }),
  ];
  const sources = {
    // The board, for Payables, naming Finance.
    admin: [
      talk("src-board", ["team-payables", "team-finance"], {
        who: "CFO",
        step: 1,
      }),
      talk("src-lead", ["team-ledger"], {
        step: 2,
        interviewee: "stakeholder",
      }),
      talk("src-chat", ["team-chats"], {
        kind: "chat",
        interviewee: "employee",
      }),
      // A replaced kickoff's speaker: Heard is a team it names, not theirs.
      talk("src-gone", ["team-heard"], {
        step: 2,
        interviewee: "stakeholder",
        speakerTeamMissing: true,
      }),
      talk("src-doc", ["team-docs"], { kind: "document", step: 2 }),
      talk("src-emp", ["team-emps", "team-finance"], {
        step: 2,
        interviewee: "employee",
      }),
      // Interviews naming no interviewee outside step 1: a team's, never
      // the board's.
      talk("src-unnamed", ["team-unnamed"], { step: 2 }),
      talk("src-nostep", ["team-nostep"]),
      // Step 1 naming an interviewee: a team's, so no board's milestone.
      talk("src-firstlead", ["team-firstlead"], {
        step: 1,
        interviewee: "stakeholder",
      }),
      talk("src-firstemp", ["team-firstemp"], {
        step: 1,
        interviewee: "employee",
      }),
      // For a team the brain doesn't list (one taken out of the
      // interviews): no team's employees it counts.
      talk("src-offteam", ["team-off"], { step: 2, interviewee: "employee" }),
      ...onboarding,
    ],
    member: [
      talk("src.conversations.board", ["team-payables", "team-finance"], {
        date: "2026-10-12",
        step: 1,
      }),
      ...[
        ["src.conversations.ledger", ["team-ledger"]] as const,
        ["src.conversations.emps", ["team-emps", "team-finance"]] as const,
        ["src.conversations.unnamed", ["team-unnamed"]] as const,
        ["src.conversations.nostep", ["team-nostep"]] as const,
        ["src.conversations.firstlead", ["team-firstlead"]] as const,
        ["src.conversations.firstemp", ["team-firstemp"]] as const,
      ].map(([id, teams]) =>
        talk(id, [...teams], {
          date: "2026-10-12",
          step: 2,
          interviewee: "employee",
        })
      ),
      talk("src.conversations.chats", ["team-chats"], {
        kind: "chat",
        date: "2026-10-12",
      }),
      talk("src.conversations.heard", ["team-heard"], {
        date: "2026-10-12",
        step: 2,
        interviewee: "employee",
        speakerTeamMissing: true,
      }),
      talk("src-doc", ["team-docs"], { kind: "document", step: 2 }),
      ...onboarding,
    ],
  };
  const readAs = (view: "admin" | "member"): Workspace => ({
    ...testWorkspace(),
    // Core invites teams only for an admin (brain/onboarding-facts.ts `visionOf`): a
    // member reads no onboarding facts.
    vision: {
      ...testWorkspace().vision,
      inviteTeamIds: view === "admin" ? teamIds : [],
    },
    goals: [],
    teams: Object.entries(names).map(([id, name]) => ({
      id,
      name,
      sourceId: "src-doc",
      counts: [],
      stakeholders: [],
    })),
    tools: [],
    sources: sources[view],
    statements: [],
    candidates: [],
    gaps: [],
    workflows: [],
  });
  const viewOf = (view: "admin" | "member") => {
    const ws = readAs(view);
    const { notes } = buildBrain(ws);
    const at = (id: string) => notes.find((note) => note.id === id);
    const company = at("company");
    return {
      interviewed: teamIds.filter(
        (id) => at(id)?.tags.includes("interviewed") === true
      ),
      saidInterviewed: teamIds.filter((id) => {
        const note = at(id);
        return note !== undefined && words(note, "Interviewed") === "Yes";
      }),
      folders: Object.fromEntries(
        ws.sources.map(({ id }) => [id, at(id)?.path.slice(2)])
      ),
      interviews:
        company === undefined ? undefined : words(company, "Interviews"),
      milestones: company?.timeline
        .filter(({ to }) => to !== undefined && to !== "vision")
        .map(({ date, title, to }) => ({ date, title, to })),
      // The sources the Vision page dates and lists.
      vision: {
        timeline: at("vision")?.timeline.flatMap(({ to }) =>
          ws.sources.some(({ id }) => id === to) ? [to] : []
        ),
        sources: at("vision")?.linked[0]?.refs.map(({ to }) => to),
      },
    };
  };

  it("counts only an interview of the board or a stakeholder, for the team its speaker spoke for, as each of them reads it", () => {
    expect(viewOf("admin")).toStrictEqual({
      interviewed: ["team-payables", "team-ledger", "team-firstlead"],
      saidInterviewed: ["team-payables", "team-ledger", "team-firstlead"],
      folders: {
        "src-board": ["With the board"],
        "src-lead": ["Stakeholder interviews"],
        "src-chat": ["Chats with Grasp"],
        "src-gone": ["Stakeholder interviews"],
        "src-doc": [],
        "src-emp": ["Employee interviews"],
        "src-unnamed": ["Employee interviews"],
        "src-nostep": ["Employee interviews"],
        "src-firstlead": ["Stakeholder interviews"],
        "src-firstemp": ["Employee interviews"],
        "src-offteam": ["Employee interviews"],
        "src-kickoff": ["With the board"],
        [companyOpinionsSourceId]: ["Employee interviews"],
        "src-strategy": [],
      },
      interviews:
        "Stakeholders of 3 of 11 invited teams, Employee interviews from 4 teams",
      milestones: [
        { date: "2026-10-13", title: "Kickoff", to: "src-kickoff" },
        { date: "2026-10-14", title: "Talk src-board", to: "src-board" },
        {
          date: "2026-10-14",
          title: "Payables interviewed",
          to: "team-payables",
        },
        { date: "2026-10-14", title: "Ledger interviewed", to: "team-ledger" },
        {
          date: "2026-10-14",
          title: "Firstlead interviewed",
          to: "team-firstlead",
        },
      ],
      // The board's and a document of step 1, never a team's interview
      // of step 1, a stakeholder's or an employee's.
      vision: {
        timeline: ["src-kickoff", "src-board", "src-strategy"],
        sources: ["src-board", "src-kickoff", "src-strategy"],
      },
    });
    // A pool of a team's interviews says nothing of its stakeholder, so
    // it counts no team as interviewed; the board's pool still does.
    expect(viewOf("member")).toStrictEqual({
      interviewed: ["team-payables"],
      saidInterviewed: ["team-payables"],
      folders: {
        "src.conversations.board": ["With the board"],
        "src.conversations.ledger": ["Employee interviews"],
        "src.conversations.emps": ["Employee interviews"],
        "src.conversations.unnamed": ["Employee interviews"],
        "src.conversations.nostep": ["Employee interviews"],
        "src.conversations.firstlead": ["Employee interviews"],
        "src.conversations.firstemp": ["Employee interviews"],
        "src.conversations.chats": ["Chats with Grasp"],
        "src.conversations.heard": ["Employee interviews"],
        "src-doc": [],
        "src-kickoff": ["With the board"],
        [companyOpinionsSourceId]: ["Employee interviews"],
        "src-strategy": [],
      },
      // A member is invited no team, so reads no team's milestone.
      interviews:
        "Stakeholders of 0 of 0 invited teams, Employee interviews from 6 teams",
      milestones: [
        {
          date: "2026-10-12",
          title: "Talk src.conversations.board",
          to: "src.conversations.board",
        },
        { date: "2026-10-13", title: "Kickoff", to: "src-kickoff" },
      ],
      vision: {
        timeline: ["src.conversations.board", "src-kickoff", "src-strategy"],
        sources: ["src.conversations.board", "src-kickoff", "src-strategy"],
      },
    });
  });
});
