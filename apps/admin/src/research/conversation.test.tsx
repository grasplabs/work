// @vitest-environment happy-dom
import type {
  LabDetail,
  LabRow,
  ResearchMetrics,
  RoleReview,
} from "@grasp-os/shared/interview-lab";
import { act } from "react";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vite-plus/test";

import {
  compare,
  limitsOf,
  matching,
  measuresOf,
  roleNote,
} from "./comparison.ts";
import type { Filters } from "./comparison.ts";
import {
  ConversationComparison,
  ConversationDetails,
} from "./conversation.tsx";
import { RoleReviewPart } from "./role-review.tsx";
import { archivedOutcome } from "./summary.ts";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const persona = { id: "8d5c2c7e-1a51-4c43-9d43-2d1f1c0b6a11", version: 2 };
const metrics = (change: Partial<ResearchMetrics> = {}): ResearchMetrics => ({
  device: "desktop",
  participantMs: 240_000,
  interviewerMs: 120_000,
  silenceMs: 30_000,
  overlapMs: 10_000,
  responses: 20,
  responseMs: 20_000,
  interruptions: 2,
  connectionFailures: 0,
  microphoneFailures: 0,
  ...change,
});
let next = 0;
const row = (change: Partial<LabRow> = {}): LabRow => {
  next += 1;
  return {
    id: `row-${next}`,
    name: "Maya",
    team: "Finance",
    title: "",
    company: "Acme",
    locale: "en",
    kind: "own",
    version: "Stephen v1",
    retentionDays: 30,
    status: "completed",
    createdAt: Date.UTC(2026, 11, next),
    completedAt: Date.UTC(2026, 11, next) + 1,
    expiresAt: Date.UTC(2027, 0, 1),
    durationMs: 600_000,
    rating: 4,
    facts: 10,
    corrections: 0,
    turns: 12,
    review: null,
    persona: { ...persona, variant: "open" },
    personaName: "Ada",
    ...change,
  };
};
const all: Filters = {
  group: `${persona.id}:2`,
  variant: "all",
  locale: "all",
  device: "all",
  month: "all",
  role: "all",
};
const review = (change: Partial<RoleReview> = {}): RoleReview => ({
  adherence: "consistent",
  consistency: "consistent",
  volunteered: 2,
  prompted: 1,
  probed: 1,
  unclassified: 0,
  supported: 3,
  unsupported: 0,
  uncertain: 0,
  ...change,
});

const cellsOf = (rows: LabRow[], label: string) =>
  measuresOf(compare(rows), true)
    .flatMap((group) => group.measures)
    .find((measure) => measure.label === label)?.cells;

describe("comparing interviewer versions", () => {
  it("counts completion and kept audio against the same started interviews, never more than all of them", () => {
    const measures = measuresOf(
      compare([
        row({ recordedMs: 60_000, metrics: undefined }),
        // Completed, then revoked: still completed, and still started.
        row({ status: "revoked", recordedMs: 60_000, metrics: undefined }),
        row({ status: "revoked", recordedMs: 0, metrics: undefined }),
        row({ status: "invited", completedAt: null, metrics: undefined }),
        archivedOutcome({
          version: "Stephen v1",
          locale: "en",
          kind: "own",
          score: 80,
          rating: null,
          facts: 1,
          corrections: 0,
          durationMs: 60_000,
          review: null,
          month: "2026-11",
        }),
      ]),
      false
    ).flatMap((group) => group.measures);
    const cells = (label: string) =>
      measures.find((measure) => measure.label === label)?.cells;
    expect({
      completed: cells("Completed"),
      audio: cells("Audio kept"),
    }).toStrictEqual({
      completed: [{ value: "3 of 3", basis: "started, current" }],
      audio: [{ value: "2 of 3", basis: "2 min for quality review" }],
    });
  });

  it("pools each version's measured conversations and says what each figure rests on", () => {
    const rows = [
      row({ metrics: metrics(), corrections: 2, recordedMs: 540_000 }),
      row({
        metrics: metrics({
          responses: 10,
          responseMs: 40_000,
          microphoneFailures: 1,
        }),
        recordedMs: 0,
      }),
      row({ version: "Stephen v2", metrics: undefined }),
    ];
    expect(cellsOf(rows, "Response gap")).toStrictEqual([
      { value: "2 s", basis: "30 responses" },
      { value: "Not measured" },
    ]);
    // Only interviews with audio saved count, with how much was kept.
    expect(cellsOf(rows, "Audio kept")).toStrictEqual([
      { value: "1 of 2", basis: "9 min for quality review" },
      { value: "0 of 1" },
    ]);
    expect(cellsOf(rows, "Interviewer share of speech")).toStrictEqual([
      { value: "33%", basis: "2 measured" },
      { value: "Not measured" },
    ]);
    expect(
      [
        "Interruptions",
        "Connection or microphone problems",
        "Participant corrected facts",
      ].map((label) => cellsOf(rows, label)?.[0])
    ).toStrictEqual([
      { value: "3.0 per 10 min", basis: "2 measured" },
      { value: "1 of 2" },
      { value: "1 of 2", basis: "2 corrections" },
    ]);
    expect(limitsOf(compare(rows), all, true)).toStrictEqual([
      "1 interview has no conversation measurements: typed interviews, interviews before measuring began, and those without a voice attempt the participant agreed to.",
    ]);
  });

  it("keeps persona revisions and own work apart, and filters within one", () => {
    const rows = [
      row(),
      row({ persona: { ...persona, version: 1, variant: "open" } }),
      row({ persona: undefined, personaName: undefined }),
      row({
        persona: { ...persona, variant: "reserved" },
        metrics: metrics({ device: "phone" }),
      }),
      row({ locale: "nl", createdAt: Date.UTC(2026, 10, 3) }),
    ];
    expect(
      [
        all,
        { ...all, variant: "reserved" },
        { ...all, device: "phone" },
        { ...all, locale: "nl" },
        { ...all, month: "2026-11" },
        { ...all, group: "none" },
      ].map((filters) => matching(rows, filters).length)
    ).toStrictEqual([3, 1, 1, 1, 1, 1]);
  });

  it("warns when versions met a different mix of variants", () => {
    const rows = [
      row(),
      row({
        version: "Stephen v2",
        persona: { ...persona, variant: "distracted" },
      }),
    ];
    expect(limitsOf(compare(rows), all, true)).toContain(
      "The versions met a different mix of variants. Choose one variant to compare like for like."
    );
    expect(limitsOf(compare(rows), { variant: "open" }, true)).not.toContain(
      "The versions met a different mix of variants. Choose one variant to compare like for like."
    );
  });
});

describe("role play in the comparison", () => {
  it("shows raw and weighted scores apart, and estimates only from reviewed interviews, with what each rests on", () => {
    const rows = [
      row({ score: 60, weightedScore: 50, roleReview: review() }),
      row({
        score: 40,
        weightedScore: 30,
        roleReview: review({
          adherence: "different",
          volunteered: 0,
          prompted: 1,
          probed: 2,
          unclassified: 1,
          supported: 1,
          unsupported: 1,
          uncertain: 2,
        }),
      }),
      // Older: scored before depths and role reviews, so unknown, not zero.
      row({ version: "Stephen v2", score: 70 }),
    ];
    expect(
      [
        "Average raw score",
        "Weighted score",
        "Matched style",
        "Stayed in role",
        "Volunteered",
        "On follow-up",
        "Unclassified",
        "Supported by the participant",
        "Possibly unsupported",
      ].map((label) => cellsOf(rows, label))
    ).toStrictEqual([
      [
        { value: "50 / 100", basis: "2 scored" },
        { value: "70 / 100", basis: "1 scored" },
      ],
      [{ value: "40 / 100", basis: "2 scored" }, { value: "Not weighted" }],
      [
        { value: "1 of 2", basis: "1 played differently" },
        { value: "No role reviews" },
      ],
      [{ value: "2 of 2", basis: "" }, { value: "No role reviews" }],
      [{ value: "25%", basis: "2 of 8" }, { value: "No role reviews" }],
      [{ value: "38%", basis: "3 of 8" }, { value: "No role reviews" }],
      [{ value: "13%", basis: "1 of 8" }, { value: "No role reviews" }],
      [
        { value: "80%", basis: "4 of 5 notes, 2 uncertain left out" },
        { value: "No role reviews" },
      ],
      [
        { value: "1 note", basis: "in 1 of 2 interviews" },
        { value: "No role reviews" },
      ],
    ]);
    // Own work has no role to play and no persona score.
    expect(
      measuresOf(compare([row({ persona: undefined })]), false).map(
        (group) => group.title
      )
    ).toStrictEqual([
      "Sample",
      "Outcomes",
      "Conversation, estimated",
      "Quality",
    ]);
  });

  it("omits unmeasured role play and weights on older revisions", () => {
    const rows = [row({ score: 65 })];
    expect(cellsOf(rows, "Weighted score")).toBeUndefined();
    expect(cellsOf(rows, "Matched style")).toBeUndefined();
    expect(cellsOf(rows, "Average raw score")).toBeDefined();
  });

  it("leaves own work alone and shows no warning when roles match", () => {
    const own = row({ persona: undefined, personaName: undefined });
    expect(
      matching([own], { ...all, group: "none", role: "assigned" })
    ).toStrictEqual([own]);
    expect(roleNote([row({ roleReview: review() })], "all")).toBeNull();
  });

  it("keeps off-script interviews unless only those played as assigned are asked for, and says what that leaves out", () => {
    const rows = [
      row({ roleReview: review() }),
      row({ roleReview: review({ consistency: "different" }) }),
      row({ roleReview: review({ consistency: "unclear" }) }),
      row(),
    ];
    expect(matching(rows, all)).toHaveLength(4);
    expect(matching(rows, { ...all, role: "assigned" })).toStrictEqual([
      rows[0],
    ]);
    expect(roleNote(rows, "all")).toBe(
      "1 interview was off script according to the AI review. It stays in these figures. Choose “Played as assigned only” to leave it out."
    );
    expect(roleNote(rows, "assigned")).toBe(
      "Filtering for interviews played as assigned left 3 of 4 out, 1 of them without a role review. Interviewers can influence how people play a role, so this filter can bias comparisons."
    );
  });
});

const show = async (node: ReactNode) => {
  const container = document.createElement("div");
  document.body.replaceChildren(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(node);
    await Promise.resolve();
  });
  return root;
};
const headings = () =>
  [...document.querySelectorAll("thead th")].map((cell) => cell.textContent);

describe("the comparison on the page", () => {
  it("shows a column per version of the chosen group, and switches groups", async () => {
    const root = await show(
      <ConversationComparison
        rows={[
          row({ metrics: metrics() }),
          row({ version: "Stephen v2" }),
          row({
            persona: undefined,
            personaName: undefined,
            version: "Stephen v3",
          }),
        ]}
      />
    );
    expect(headings()).toStrictEqual(["Measure", "Stephen v3"]);
    const groups = document.querySelector("select");
    await act(async () => {
      if (groups !== null) {
        groups.value = `${persona.id}:2`;
        groups.dispatchEvent(new Event("change", { bubbles: true }));
      }
      await Promise.resolve();
    });
    expect(headings()).toContain("Stephen v1");
    expect(headings()).toContain("Stephen v2");
    expect(document.body.textContent).toContain("Ada · revision 2");
    await act(async () => {
      root.unmount();
      await Promise.resolve();
    });
  });
});

describe("the role filter on the page", () => {
  it("compares versions on interviews played as assigned only", async () => {
    const root = await show(
      <ConversationComparison
        rows={[
          row({ roleReview: review() }),
          row({
            version: "Stephen v2",
            roleReview: review({ adherence: "different" }),
          }),
        ]}
      />
    );
    expect(headings()).toStrictEqual(["Measure", "Stephen v1", "Stephen v2"]);
    expect(document.body.textContent).toContain("1 interview was off script");
    const role = [...document.querySelectorAll("select")].find((select) =>
      [...select.options].some((option) => option.value === "assigned")
    );
    await act(async () => {
      if (role !== undefined) {
        role.value = "assigned";
        role.dispatchEvent(new Event("change", { bubbles: true }));
      }
      await Promise.resolve();
    });
    expect(headings()).toStrictEqual(["Measure", "Stephen v1"]);
    expect(document.body.textContent).toContain(
      "Filtering for interviews played as assigned left 1 of 2 out."
    );
    await act(async () => {
      root.unmount();
      await Promise.resolve();
    });
  });
});

const interview = (change: Partial<LabDetail>): LabDetail => ({
  ...row(),
  agent: "test",
  build: "build",
  grader: null,
  access: [],
  consentAt: 1,
  feedback: null,
  notes: [],
  corrected: [],
  lineTimes: [],
  findings: [],
  reviewStatus: "ready",
  progress: null,
  ...change,
});

describe("one interview's measurements", () => {
  it("shows estimates, the version, and that an interview without opt-in keeps no audio and disallows training", async () => {
    const root = await show(
      <ConversationDetails
        interview={interview({
          metrics: metrics({ responses: 0, responseMs: 0 }),
          configuration: {
            promptVersion: "prompt 3",
            model: "unspecified",
            voice: "Ruth",
            conversationSettings: "",
            rubricRevision: "rubric 1",
            activeVersions: ["Stephen v1", "Stephen v2"],
            assignmentMode: "random",
            recordingEnabled: false,
            trainingAllowed: false,
          },
        })}
      />
    );
    const text = document.body.textContent;
    expect(
      [
        "Desktop",
        "No responses measured",
        "prompt 3",
        "Stephen v1 and Stephen v2",
        "Assigned at random",
        "Off, no audio kept",
        "The participant didn’t opt in to audio recording, which was optional when they agreed.",
        "Audio training for StephenNot allowed",
      ].filter((words) => !text.includes(words))
    ).toStrictEqual([]);
    await act(async () => {
      root.unmount();
      await Promise.resolve();
    });
  });

  it("says what an older interview never recorded", async () => {
    const root = await show(<ConversationDetails interview={interview({})} />);
    const text = document.body.textContent;
    expect(text).toContain("Not measured.");
    expect(text).not.toContain("Off, no audio kept");
    expect(text).toContain("Not recorded");
    expect(text).toContain("Audio training for StephenNot allowed");
    await act(async () => {
      root.unmount();
      await Promise.resolve();
    });
  });
});

describe("one interview's role play", () => {
  it("labels each estimate, counts what it rests on and flags an off-script interview", async () => {
    const root = await show(
      <RoleReviewPart
        interview={interview({
          persona: { ...persona, variant: "reserved" },
          roleReview: review({
            consistency: "different",
            supported: 3,
            unsupported: 1,
            uncertain: 1,
          }),
        })}
      />
    );
    const text = document.body.textContent;
    expect(
      [
        "Role play, AI estimate",
        "never as a judgment of the participant",
        "Off script",
        "Manner, assigned reserved",
        "Matched style",
        "Contradicted the persona",
        "2 volunteered, 1 on first question, and 1 on follow-up",
        "3 of 4 notes (75%), 1 uncertain left out",
        "1 note: check against the transcript",
      ].filter((words) => !text.includes(words))
    ).toStrictEqual([]);
    await act(async () => {
      root.unmount();
      await Promise.resolve();
    });
  });

  it("distinguishes a pending guided review from a missing one", async () => {
    const root = await show(
      <RoleReviewPart
        interview={interview({
          reviewStatus: "pending",
          personaVersion: {
            ...persona,
            createdAt: 1,
            archived: false,
            name: "Jo",
            title: "Planner",
            company: "Transit",
            kind: "own",
            team: "Planning",
            background: "Plans routes.",
            facts: ["I plan routes."],
            factGuides: [{ topic: "workflow", depth: "operational" }],
          },
        })}
      />
    );
    expect(document.body.textContent).toContain("The role review is pending.");
    await act(async () => {
      root.unmount();
      await Promise.resolve();
    });
  });

  it("keeps the uncertain count when none of the notes can be checked", async () => {
    const roleReview = review({ supported: 0, unsupported: 0, uncertain: 3 });
    const root = await show(
      <RoleReviewPart interview={interview({ roleReview })} />
    );
    const value = "None checked, 3 uncertain left out";
    expect(document.body.textContent).toContain(value);
    expect(
      cellsOf([row({ roleReview })], "Supported by the participant")
    ).toStrictEqual([{ value }]);
    await act(async () => {
      root.unmount();
      await Promise.resolve();
    });
  });

  it("says an older interview has no role review, and shows nothing for own work", async () => {
    const root = await show(
      <>
        <RoleReviewPart interview={interview({})} />
        <RoleReviewPart
          interview={interview({ persona: undefined, roleReview: review() })}
        />
      </>
    );
    const text = document.body.textContent;
    expect(text).toContain("No role review for this interview.");
    expect(text).not.toContain("Off script");
    expect(text.match(/Role play, AI estimate/gu)).toHaveLength(1);
    await act(async () => {
      root.unmount();
      await Promise.resolve();
    });
  });
});
