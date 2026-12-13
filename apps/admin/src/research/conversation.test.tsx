// @vitest-environment happy-dom
import type {
  LabDetail,
  LabRow,
  ResearchMetrics,
} from "@grasp-os/shared/interview-lab";
import { act } from "react";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vite-plus/test";

import { compare, limitsOf, matching, measuresOf } from "./comparison.ts";
import type { Filters } from "./comparison.ts";
import {
  ConversationComparison,
  ConversationDetails,
} from "./conversation.tsx";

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
};

const cellsOf = (rows: LabRow[], label: string) =>
  measuresOf(compare(rows), true)
    .flatMap((group) => group.measures)
    .find((measure) => measure.label === label)?.cells;

describe("comparing interviewer versions", () => {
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
  it("shows estimates, the version, and that an interview without opt-in keeps no audio and is never trained on", async () => {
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
        "The participant didn’t opt in to audio recording.",
        "Not allowed",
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
    await act(async () => {
      root.unmount();
      await Promise.resolve();
    });
  });
});
