import type { Workspace } from "@grasp-os/shared/brain";
import { describe, expect, it } from "vite-plus/test";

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

  it("keeps statements out of the notes: each is a highlight in the source it was said in", () => {
    expect(
      brain.notes.some((candidate) => candidate.kind === "statement")
    ).toBeFalsy();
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
        ...each.timeline.flatMap((entry) => [
          ...(entry.to === undefined ? [] : [entry.to]),
          ...entry.quotes.flatMap(({ sourceId }) =>
            sourceId === undefined ? [] : [sourceId]
          ),
        ]),
      ]
        .filter((id) => !ids.has(id))
        .map((id) => `${each.id} → ${id}`)
    );
    expect(dangling).toStrictEqual([]);
  });

  it("names a source the brain keeps no note of, a run log, without a link to it, in the timeline and its export alike", () => {
    const run = noteIn(
      {
        ...ws,
        statements: [
          ...ws.statements,
          {
            id: "st-run",
            kind: "timeSink",
            text: "Each new client's emails are routed by a run.",
            restsOn: "done",
            week: "2026-W38",
            sourceId: "src-runlog",
            teamIds: ["team-service"],
            toolIds: [],
            candidateId: "cand-email",
          },
        ],
      },
      "cand-email"
    );
    const moment = run.timeline.find(({ quotes }) =>
      quotes.some(({ statementId }) => statementId === "st-run")
    );
    const exported = noteMarkdown(run, {
      baseUrl: "https://grasp.example",
      exportedOn: "2026-12-10",
    });
    expect({
      to: moment?.to,
      quoted: moment?.quotes.map(({ sourceId }) => sourceId),
      exportedToRun: exported.includes("/brain/src-runlog"),
      exportedHere: exported.includes("/brain/cand-email#st-run"),
    }).toStrictEqual({
      to: undefined,
      quoted: [undefined],
      exportedToRun: false,
      exportedHere: true,
    });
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

  it("says how many gaps are still open, and nothing under Added for a document without statements", () => {
    expect(words(noteIn(ws, "company"), "Still open")).toMatch(/^\d+ gaps?$/u);
    // A document without statements says nothing under "Added"; its text speaks for itself.
    expect(
      noteIn(ws, "src-ai-policy").points.map((point) => point.label)
    ).not.toContain("Added");
  });

  it("counts a team as interviewed only when a source speaks for it, not when others mention it", () => {
    expect(words(noteIn(ws, "company"), "Interviews")).toBe(
      "Stakeholders of 5 of 5 invited teams, 22 employees interviewed"
    );
    // Whether it was interviewed, never by whom or when.
    expect(words(noteIn(ws, "team-mortgage"), "Interviewed")).toBe("Yes");
    expect(noteIn(ws, "team-mortgage").summary).toBe("9 people.");
  });

  it("counts a team as interviewed though its lead is no longer on the staff list", () => {
    const leadGone: Workspace = {
      ...ws,
      teams: ws.teams.map((team) =>
        team.id === "team-mortgage" ? { ...team, stakeholders: [] } : team
      ),
    };
    expect(words(noteIn(leadGone, "team-mortgage"), "Interviewed")).toBe("Yes");
  });

  it("says of the company only what core tells of its sector and size, and nothing when it tells neither, as to a member", () => {
    const summary = (sector: string, people: number) =>
      noteIn({ ...ws, company: { ...ws.company, sector, people } }, "company")
        .summary;
    const member = noteIn(
      { ...ws, company: { ...ws.company, sector: "", people: 0 } },
      "company"
    );
    expect({
      both: summary("Mortgage advice", 40),
      sector: summary("Mortgage advice", 0),
      people: summary("", 40),
      neither: member.summary,
      exported: noteMarkdown(member, {
        baseUrl: "https://grasp.example",
        exportedOn: "2026-12-10",
      }).includes(`# ${member.title}\n\n- **`),
    }).toStrictEqual({
      both: "Mortgage advice, 40 people.",
      sector: "Mortgage advice.",
      people: "40 people.",
      neither: "",
      exported: true,
    });
  });

  it("counts a team whose stakeholder no source speaks for as not interviewed yet", () => {
    const notYet = {
      ...ws,
      sources: ws.sources.map((source) =>
        source.id === "src-compliance" ? { ...source, teamIds: [] } : source
      ),
    };
    const compliance = noteIn(notYet, "team-compliance");
    expect(compliance.open).toStrictEqual([
      "Interviewed: the head of compliance",
    ]);
    expect(words(compliance, "Interviewed")).toMatch(
      /^Head of compliance, invited Aug 29, 2026, not interviewed yet/u
    );
    expect(words(noteIn(notYet, "company"), "Interviews")).toMatch(
      /^Stakeholders of 4 of 5 invited teams/u
    );
  });

  it("marks each team and piece of work as core knows it, whatever was interviewed or drawn", () => {
    const told: Workspace = {
      ...ws,
      known: {
        work: { ...ws.known.work, "cand-email": "waiting" },
        teams: { ...ws.known.teams, "team-mortgage": "waiting" },
      },
    };
    const mortgage = noteIn(told, "team-mortgage");
    expect({
      mortgage: [mortgage.tags.includes("waiting"), mortgage.summary],
      // Drawn as a workflow, and still not known.
      email: noteIn(told, "cand-email").tags.includes("waiting"),
      revenue: noteIn(ws, "team-revenue").tags.includes("waiting"),
      finance: noteIn(ws, "team-finance").tags.includes("known"),
      report: noteIn(ws, "cand-report").tags.includes("waiting"),
    }).toStrictEqual({
      mortgage: [true, "9 people. Not known yet."],
      email: true,
      revenue: true,
      finance: true,
      report: true,
    });
  });

  it("leaves a statement core ties to no source off its source's and team's pages, and links it to the note it is on in the export", () => {
    const invoices = ws.statements.filter(
      ({ candidateId }) => candidateId === "cand-invoices"
    );
    const ids = new Set(invoices.map(({ id }) => id));
    const [first] = invoices;
    // Below core's floor: what it rests on and its week, never its source or team.
    const below: Workspace = {
      ...ws,
      statements: ws.statements.map((statement) => {
        if (!ids.has(statement.id)) {
          return statement;
        }
        const { sourceId: _tied, ...told } = statement;
        return { ...told, teamIds: [] };
      }),
      gaps: [
        ...ws.gaps,
        {
          id: "gap-invoice-owner",
          question: "Who approves an invoice when the manager is away?",
          owner: "CFO",
          sourceId: "src-finance",
          about: [first?.id ?? ""],
        },
      ],
    };
    const quoted = (id: string) =>
      noteIn(below, id)
        .timeline.flatMap(({ quotes }) => quotes)
        .filter(({ statementId }) => ids.has(statementId));
    const gap = noteIn(below, "gap-invoice-owner");
    expect({
      source: quoted(first?.sourceId ?? ""),
      team: noteIn(below, "team-finance").statementIds.filter((id) =>
        ids.has(id)
      ),
      teams: words(noteIn(below, "cand-invoices"), "Teams"),
      summary: noteIn(below, "cand-invoices").summary,
      exported: noteMarkdown(gap, {
        baseUrl: "https://grasp.example",
        exportedOn: "2026-12-10",
      }).includes(
        `(https://grasp.example/brain/gap-invoice-owner#${first?.id ?? ""})`
      ),
    }).toStrictEqual({
      source: [],
      team: [],
      teams: undefined,
      summary: "Time-consuming work that could be automated.",
      exported: true,
    });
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

  it("links tools to the workflows they come up in, and says whether they are AI", () => {
    const excel = noteIn(ws, "tool-excel");
    expect(words(excel, "Workflows")).toContain("Weekly management report");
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
    expect(words(noteIn(mailed, "tool-mail"), "Workflows")).toBe("Mail triage");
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

  /** What goal-answer's page says of how the board notices it, had they said `howWeNotice`. */
  const noticeOf = (howWeNotice: string): string =>
    noteIn(
      {
        ...ws,
        goals: ws.goals.map((goal) => ({
          ...goal,
          versions: goal.versions.map((version) => ({
            ...version,
            howWeNotice,
          })),
        })),
      },
      "goal-answer"
    ).summary;

  it("says how the board would notice a goal is met in one sentence, ending once however they ended it", () => {
    expect([noticeOf("Nobody waits."), noticeOf("Nobody waits")]).toStrictEqual(
      [
        "How they would notice: nobody waits.",
        "How they would notice: nobody waits.",
      ]
    );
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
          restsOn: "said" as const,
          week: "2026-W40",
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
        via: "direct",
        matches: ["Microsoft 365"],
      },
    ],
    known: { work: {}, teams: {} },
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
    known: {
      work: {},
      teams: { "team-finance": "waiting", "team-legal": "waiting" },
    },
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
      // Interviewed or not, a team is known only as core says.
      finance: at("team-finance").tags.includes("waiting"),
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
      finance: true,
      dangling: [],
    });
  });
});
