// @vitest-environment happy-dom
import type {
  LabDetail,
  LabRow,
  ResearchMetrics,
  RoleReview,
} from "@grasp-os/shared/interview-lab";
import { act } from "react";
import type { ComponentProps, ReactNode } from "react";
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
  ConversationMeasures,
  InterviewRecording,
} from "./conversation.tsx";
import { Overview } from "./results.tsx";
import { RoleReviewPart } from "./role-review.tsx";
import { archivedOutcome } from "./summary.ts";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

/** One interview's recording and measures, as its page shows both. */
const ConversationDetails = (
  props: ComponentProps<typeof InterviewRecording>
) => (
  <>
    <InterviewRecording {...props} />
    <ConversationMeasures interview={props.interview} />
  </>
);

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
/** The figure a caption names, and each meter in it as its name, reading and scale. */
const figure = (title: string) =>
  [...document.querySelectorAll("figure")].find(
    (each) =>
      each.querySelector("figcaption")?.textContent.includes(title) === true
  );
const meters = (title: string) =>
  [...(figure(title)?.querySelectorAll('[role="meter"]') ?? [])].map(
    (meter) => [
      meter.getAttribute("aria-valuenow"),
      meter.getAttribute("aria-valuemax"),
      meter.getAttribute("aria-valuetext"),
    ]
  );
const chart = () => figure("Average raw score by version")?.textContent ?? "";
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

// The versions as staff added them, oldest first.
const added = ["Stephen v1", "Stephen v2", "Stephen v3"];

const cellsOf = (rows: LabRow[], label: string) =>
  measuresOf(compare(rows, added), true)
    .flatMap((group) => group.measures)
    .find((measure) => measure.label === label)?.cells;

describe("comparing interviewer versions", () => {
  it("counts completion and kept audio against the same started interviews, never more than all of them", () => {
    const measures = measuresOf(
      compare(
        [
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
        ],
        added
      ),
      false
    ).flatMap((group) => group.measures);
    const cells = (label: string) =>
      measures.find((measure) => measure.label === label)?.cells;
    expect({
      completed: cells("Completed"),
      audio: cells("Audio kept"),
    }).toStrictEqual({
      completed: [{ value: "3 of 3", basis: "started" }],
      audio: [{ value: "2 of 3", basis: "started · 2:00 total" }],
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
      { value: "1 of 2", basis: "started · 9:00 total" },
      { value: "0 of 1", basis: "started" },
    ]);
    expect(cellsOf(rows, "Interviewer share of speech")).toStrictEqual([
      { value: "33%", basis: "2 measured" },
      { value: "Not measured" },
    ]);
    expect(
      [
        "Interruptions",
        "Connection or mic issues",
        "Interviews with revised notes",
      ].map((label) => cellsOf(rows, label)?.[0])
    ).toStrictEqual([
      { value: "3.0 per 10 min", basis: "2 measured" },
      { value: "1 of 2", basis: "measured" },
      { value: "1 of 2", basis: "2 revisions" },
    ]);
    expect(limitsOf(compare(rows, added), all, true)).toStrictEqual([
      expect.stringContaining("Differences between groups"),
      "Timing figures exclude 1 interview without voice timing.",
    ]);
  });

  it("counts participant ratings and active time of completed interviews only, apart from the AI review", () => {
    const rows = [
      row({ rating: 5 }),
      row({ rating: 3, durationMs: 0 }),
      // Left before the end, yet rated: no average counts it.
      row({ status: "started", completedAt: null, rating: 1 }),
      row({ status: "invited", completedAt: null, rating: null }),
    ];
    expect(
      ["Completed", "Participant rating", "Average active time"].map((label) =>
        cellsOf(rows, label)
      )
    ).toStrictEqual([
      [{ value: "2 of 3", basis: "started" }],
      [{ value: "4.0 / 5", basis: "2 of 2 rated" }],
      [{ value: "10:00", basis: "1 timed" }],
    ]);
    const reviewed = measuresOf(compare(rows, added), true).find(
      (group) => group.title === "AI review of transcripts"
    );
    expect(
      reviewed?.measures.map(({ label, cells }) => [label, cells])
    ).toStrictEqual([
      ["Went well overall", [{ value: "No reviews" }]],
      ["Top flagged issue", [{ value: "No reviews" }]],
    ]);
  });

  it("formats average active time and total kept audio with clock notation while preserving response gap precision", () => {
    const rows = [
      row({
        durationMs: 400_000,
        recordedMs: 3_665_000,
        metrics: metrics({ responses: 4, responseMs: 1800 }),
      }),
      row({
        version: "Stephen v2",
        durationMs: 500,
        recordedMs: 500,
        metrics: metrics({ responses: 2, responseMs: 3000 }),
      }),
    ];
    expect({
      active: cellsOf(rows, "Average active time"),
      audio: cellsOf(rows, "Audio kept"),
      gap: cellsOf(rows, "Response gap"),
    }).toStrictEqual({
      active: [
        { value: "6:40", basis: "1 timed" },
        { value: "500 ms", basis: "1 timed" },
      ],
      audio: [
        { value: "1 of 1", basis: "started · 1:01:05 total" },
        { value: "1 of 1", basis: "started · 500 ms total" },
      ],
      gap: [
        { value: "450 ms", basis: "4 responses" },
        { value: "1.5 s", basis: "2 responses" },
      ],
    });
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
    expect(limitsOf(compare(rows, added), all, true)).toContain(
      "Variant mixes differ. Filter by variant for a fairer comparison."
    );
    expect(
      limitsOf(compare(rows, added), { variant: "open" }, true)
    ).not.toContain(
      "Variant mixes differ. Filter by variant for a fairer comparison."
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
        "Raw score",
        "Weighted score",
        "Matched style",
        "Stayed in role",
        "Volunteered",
        "On follow-up",
        "Unclassified",
        "Supported by transcript",
        "Possibly unsupported",
      ].map((label) => cellsOf(rows, label))
    ).toStrictEqual([
      [
        { value: "50 / 100", basis: "2 scored" },
        { value: "70 / 100", basis: "1 scored" },
      ],
      [{ value: "40 / 100", basis: "2 scored" }, { value: "Not weighted" }],
      [
        {
          value: "50%",
          basis: "1 of 2 reviews · 1 mismatch",
          short: "1/2 reviews · 1 mismatch",
        },
        { value: "No role reviews" },
      ],
      [
        { value: "100%", basis: "2 of 2 reviews", short: "2/2 reviews" },
        { value: "No role reviews" },
      ],
      [
        { value: "25%", basis: "2 of 8 facts", short: "2/8 facts" },
        { value: "No role reviews" },
      ],
      [
        { value: "38%", basis: "3 of 8 facts", short: "3/8 facts" },
        { value: "No role reviews" },
      ],
      [
        { value: "13%", basis: "1 of 8 facts", short: "1/8 facts" },
        { value: "No role reviews" },
      ],
      [
        {
          value: "80%",
          basis: "4 of 5 notes · 2 uncertain",
          short: "4/5 notes · 2 uncertain",
        },
        { value: "No role reviews" },
      ],
      [
        { value: "1 note", basis: "in 1 of 2 interviews" },
        { value: "No role reviews" },
      ],
    ]);
    const different = row({ roleReview: review({ adherence: "different" }) });
    expect(cellsOf([different, different], "Matched style")).toStrictEqual([
      {
        value: "0%",
        basis: "0 of 2 reviews · 2 mismatches",
        short: "0/2 reviews · 2 mismatches",
      },
    ]);
    // Own work has no role to play and no persona score.
    expect(
      measuresOf(compare([row({ persona: undefined })], added), false).map(
        (group) => group.title
      )
    ).toStrictEqual([
      "Sample",
      "Outcomes",
      "AI review of transcripts",
      "Conversation timing (browser estimate)",
    ]);
  });

  it("omits unmeasured role play and weights on older revisions", () => {
    const rows = [row({ score: 65 })];
    expect(cellsOf(rows, "Weighted score")).toBeUndefined();
    expect(cellsOf(rows, "Matched style")).toBeUndefined();
    expect(cellsOf(rows, "Raw score")).toBeDefined();
  });

  it("leaves own work alone and shows no warning when roles match", () => {
    const own = row({ persona: undefined, personaName: undefined });
    expect(
      matching([own], { ...all, group: "none", role: "assigned" })
    ).toStrictEqual([own]);
    expect(
      roleNote([row({ roleReview: review() })], "all", "with Stephen v1")
    ).toBeNull();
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
    expect(roleNote(rows, "all", "with Stephen v1")).toBe(
      "AI flagged 1 of 4 interviews with Stephen v1 as off script. “Played as assigned” excludes them and may bias the results."
    );
    expect(roleNote(rows, "assigned", "with Stephen v1")).toBe(
      "Excludes 3 of 4 interviews with Stephen v1 (1 off script, 1 mixed or unclear, and 1 unreviewed). This filter may bias figures because interviewers can influence role play."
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
const unmount = async (root: ReturnType<typeof createRoot>) => {
  await act(async () => {
    root.unmount();
    await Promise.resolve();
  });
};
// Lets the menu and list open and close, as a browser would between presses.
const settled = async () => {
  await act(async () => {
    const { promise, resolve } = Promise.withResolvers<boolean>();
    setTimeout(() => {
      resolve(true);
    }, 0);
    await promise;
  });
};
const press = async (element: Element | null | undefined) => {
  if (!(element instanceof HTMLElement)) {
    throw new TypeError("Nothing to press");
  }
  await act(async () => {
    element.click();
    await Promise.resolve();
  });
  await settled();
};
/** Picks `words` from a filter's menu, its button named by its label and what it holds. */
const choose = async (label: string, words: string) => {
  await press(document.querySelector(`button[aria-label^="${label}: "]`));
  await press(
    [...document.querySelectorAll('[role="menuitemradio"]')].find(
      (item) => item.textContent.trim() === words
    )
  );
};
/** Picks `words` from a searchable list, opened by its button. */
const pick = async (list: string, words: string) => {
  await press(document.querySelector(`button[aria-label="Show the ${list}"]`));
  await press(
    [...document.querySelectorAll('[role="option"]')].find(
      (option) => option.textContent.trim() === words
    )
  );
};
const headings = () =>
  [...document.querySelectorAll("thead th")].map(
    (cell) => cell.firstChild?.textContent
  );

describe("the comparison on the page", () => {
  it("shows a column per version of the chosen group, and switches groups", async () => {
    const root = await show(
      <ConversationComparison
        added={added}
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
    await pick("groups", "Ada · revision 2");
    expect(headings()).toContain("Stephen v1");
    expect(headings()).toContain("Stephen v2");
    expect(
      document.querySelector<HTMLInputElement>('[role="combobox"]')?.value
    ).toBe("Ada · revision 2");
    await act(async () => {
      root.unmount();
      await Promise.resolve();
    });
  });
});

describe("what each group of figures rests on", () => {
  it("says it beside the group's title, from a mark that opens and closes by keyboard or a tap", async () => {
    const root = await show(
      <ConversationComparison added={added} rows={[row({ score: 80 })]} />
    );
    const mark = document.querySelector<HTMLButtonElement>(
      'th[scope="rowgroup"] button[aria-label="About Sample"]'
    );
    expect({
      inTitle: mark?.closest("th")?.textContent,
      expanded: mark?.getAttribute("aria-expanded"),
      repeated: document.body.textContent.includes(
        "How these figures are measured"
      ),
    }).toStrictEqual({ inTitle: "Sample", expanded: "false", repeated: false });
    // Reached by Tab, then pressed: its words hold no control, so focus stays.
    mark?.focus();
    await press(mark);
    const panel = document.querySelector('[data-slot="popover-content"]');
    expect({
      expanded: mark?.getAttribute("aria-expanded"),
      says: panel?.textContent.includes("Small groups vary a lot by chance."),
      variantTip: panel?.textContent.includes(
        "When variant mixes differ, filter by Variant to compare like for like."
      ),
      focus: document.activeElement === mark,
    }).toStrictEqual({
      expanded: "true",
      says: true,
      variantTip: true,
      focus: true,
    });
    await act(async () => {
      mark?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
      );
      await Promise.resolve();
    });
    await settled();
    expect(mark?.getAttribute("aria-expanded")).toBe("false");
    await act(async () => {
      root.unmount();
      await Promise.resolve();
    });
  });
});

const caption = () => document.querySelector("caption")?.textContent;

describe("the order and layout of versions on the page", () => {
  it("keeps versions in the order staff added them whatever was invited first or filtered, and says so", async () => {
    const root = await show(
      <ConversationComparison
        added={added}
        rows={[
          // Stephen v2 was invited first, and alone in Dutch.
          row({ version: "Stephen v2", locale: "nl" }),
          row({ version: "Stephen v2" }),
          row({ version: "Pilot 10" }),
          row({ version: "Pilot 9" }),
          row(),
        ]}
      />
    );
    expect({ headings: headings(), caption: caption() }).toStrictEqual({
      headings: ["Measure", "Stephen v1", "Stephen v2", "Pilot 9", "Pilot 10"],
      caption:
        "Interviewer versions, oldest added first (unrecorded versions last, by name).",
    });
    await choose("Language", "English");
    expect(headings()).toStrictEqual([
      "Measure",
      "Stephen v1",
      "Stephen v2",
      "Pilot 9",
      "Pilot 10",
    ]);
    await act(async () => {
      root.unmount();
      await Promise.resolve();
    });
  });

  it("names the version beside each value once there are too many to set side by side", async () => {
    const many = ["v1", "v2", "v3", "v4"].map((name) => `Stephen ${name}`);
    const root = await show(
      <ConversationComparison
        added={many}
        rows={[
          row(),
          row({ version: "Stephen v2", status: "started", completedAt: null }),
          row({ version: "Stephen v3" }),
          row({ version: "Stephen v4" }),
        ]}
      />
    );
    const completed = [...document.querySelectorAll("tbody tr")].find(
      (each) => each.firstElementChild?.textContent === "Completed"
    );
    // Each named on sight; a screen reader hears the column head instead.
    expect(
      [...(completed?.querySelectorAll("td") ?? [])].map((cell) => [
        cell.querySelector('[aria-hidden="true"]')?.textContent,
        cell.textContent,
      ])
    ).toStrictEqual([
      ["Stephen v1", "Stephen v11 of 1started"],
      ["Stephen v2", "Stephen v20 of 1started"],
      ["Stephen v3", "Stephen v31 of 1started"],
      ["Stephen v4", "Stephen v41 of 1started"],
    ]);
    expect(headings()).toStrictEqual(["Measure", ...many]);
    await act(async () => {
      root.unmount();
      await Promise.resolve();
    });
  });
});

describe("the score chart and filters on the page", () => {
  it("draws a meter out of 100 only for scored versions, naming what each rests on, and clears filters back to every interview", async () => {
    const root = await show(
      <ConversationComparison
        added={added}
        rows={[
          row({ score: 80 }),
          row({ score: 60, locale: "nl" }),
          row({ version: "Stephen v2", score: 40 }),
          row({ version: "Stephen v3" }),
        ]}
      />
    );
    // A fixed scale: 70 fills 70% of its track, not all of it as the highest;
    // Stephen v3, with no scores, has no meter rather than one at zero.
    expect({
      missing: [
        "Stephen v1 · 2 scored",
        "70 / 100",
        "Stephen v2 · 1 scored",
        "40 / 100",
        "No scores yet for Stephen v3.",
      ].filter((words) => !chart().includes(words)),
      meters: meters("Average raw score by version"),
    }).toStrictEqual({
      missing: [],
      meters: [
        ["70", "100", "70 / 100 over 2 interviews"],
        ["40", "100", "40 / 100 over 1 interview"],
      ],
    });
    await choose("Language", "Dutch");
    // One version left: nothing to compare, so no chart.
    expect({
      headings: headings(),
      sample: document.body.textContent.includes("1 of 4 interviews"),
      chart: chart(),
    }).toStrictEqual({
      headings: ["Measure", "Stephen v1"],
      sample: true,
      chart: "",
    });
    await press(
      [...document.querySelectorAll("button")].find(
        (button) => button.textContent === "Clear filters"
      )
    );
    expect(headings()).toStrictEqual([
      "Measure",
      "Stephen v1",
      "Stephen v2",
      "Stephen v3",
    ]);
    expect(
      [...document.querySelectorAll("button")].some(
        (button) => button.textContent === "Clear filters"
      )
    ).toBeFalsy();
    await act(async () => {
      root.unmount();
      await Promise.resolve();
    });
  });
});

const moreButton = () =>
  [...document.querySelectorAll("button")].find((button) =>
    button.textContent.startsWith("More filters")
  );
const folded = (label: string) =>
  document
    .querySelector(`button[aria-label^="${label}: "]`)
    ?.closest("[hidden]") !== null;
const chips = () =>
  [...document.querySelectorAll('[data-slot="badge"]')].map(
    (chip) => chip.textContent
  );
const rareRows = () => [
  row({ metrics: metrics({ device: "phone" }) }),
  row({ version: "Stephen v2", metrics: metrics() }),
  row({
    version: "Stephen v2",
    metrics: metrics(),
    createdAt: Date.UTC(2026, 10, 5),
  }),
];
/** Opens More filters, sets screen size and month, and folds it again. */
const setRare = async () => {
  await press(moreButton());
  await choose("Screen size", "Desktop");
  await choose("Invited in", "Nov 2026");
  await press(moreButton());
};

describe("the rarer filters on the page", () => {
  it("folds screen size and month under More filters, and shows each one set while folded", async () => {
    const root = await show(
      <ConversationComparison added={added} rows={rareRows()} />
    );
    // The common filters stand in view; the rarer ones wait, folded.
    expect({
      folded: ["Variant", "Language", "Screen size", "Invited in"].map(folded),
      expanded: moreButton()?.getAttribute("aria-expanded"),
    }).toStrictEqual({
      folded: [false, false, true, true],
      expanded: "false",
    });
    await press(moreButton());
    expect({
      expanded: moreButton()?.getAttribute("aria-expanded"),
      folded: folded("Screen size"),
    }).toStrictEqual({ expanded: "true", folded: false });
    await press(moreButton());
    await setRare();
    // Folded again, what is set still shows, and the button counts it.
    expect({
      expanded: moreButton()?.getAttribute("aria-expanded"),
      button: moreButton()?.textContent,
      chips: chips(),
      headings: headings(),
      sample: document.querySelector("output")?.textContent,
    }).toStrictEqual({
      expanded: "false",
      button: "More filters (2)",
      chips: ["Screen size: Desktop", "Invited in: Nov 2026"],
      headings: ["Measure", "Stephen v2"],
      sample: "1 of 3 interviews · 1 version",
    });
    await unmount(root);
  });

  it("takes a folded filter away from its chip, and clears every filter, keeping focus on More filters", async () => {
    const root = await show(
      <ConversationComparison added={added} rows={rareRows()} />
    );
    await setRare();
    await press(
      document.querySelector('button[aria-label="Remove Invited in: Nov 2026"]')
    );
    expect({ chips: chips(), headings: headings() }).toStrictEqual({
      chips: ["Screen size: Desktop"],
      headings: ["Measure", "Stephen v2"],
    });
    // The last chip gone, focus lands on the button that opens them again.
    await press(
      document.querySelector('button[aria-label="Remove Screen size: Desktop"]')
    );
    expect({
      chips: chips(),
      focus: document.activeElement === moreButton(),
      button: moreButton()?.textContent,
      headings: headings(),
    }).toStrictEqual({
      chips: [],
      focus: true,
      button: "More filters",
      headings: ["Measure", "Stephen v1", "Stephen v2"],
    });
    await setRare();
    await choose("Language", "English");
    await press(
      [...document.querySelectorAll("button")].find(
        (button) => button.textContent === "Clear filters"
      )
    );
    expect({
      chips: chips(),
      language: document
        .querySelector('button[aria-label^="Language: "]')
        ?.getAttribute("aria-label"),
      focus: document.activeElement === moreButton(),
      headings: headings(),
    }).toStrictEqual({
      chips: [],
      language: "Language: All languages",
      focus: true,
      headings: ["Measure", "Stephen v1", "Stephen v2"],
    });
    await unmount(root);
  });
});

describe("a narrow matrix", () => {
  it("shows a short count under a value while a screen reader hears it in full", async () => {
    const root = await show(
      <ConversationComparison
        added={added}
        rows={[
          row({ roleReview: review() }),
          row({
            version: "Stephen v2",
            roleReview: review({ volunteered: 1 }),
          }),
        ]}
      />
    );
    const volunteered = [...document.querySelectorAll("tbody tr")].find(
      (each) => each.firstElementChild?.textContent === "Volunteered"
    );
    expect(
      [...(volunteered?.querySelectorAll("td") ?? [])].map((cell) => {
        const short = cell.querySelector('[aria-hidden="true"]');
        return {
          heard: short?.previousElementSibling?.textContent,
          shown: short?.textContent,
        };
      })
    ).toStrictEqual([
      { heard: "2 of 4 facts", shown: "2/4 facts" },
      { heard: "1 of 3 facts", shown: "1/3 facts" },
    ]);
    await unmount(root);
  });
});

describe("the role filter on the page", () => {
  it("defaults to Any, compares versions on interviews played as assigned, and hides the role filter for own work", async () => {
    const root = await show(
      <ConversationComparison
        added={added}
        rows={[
          row({ roleReview: review() }),
          row({
            version: "Stephen v2",
            roleReview: review({ adherence: "different" }),
          }),
          // Even if an own-work row carries a role review, own work never offers the role filter.
          row({
            persona: undefined,
            personaName: undefined,
            version: "Stephen v3",
            roleReview: review({ adherence: "different" }),
          }),
        ]}
      />
    );
    const ownWorkRole = document.querySelector(
      'button[aria-label^="Role play: "]'
    );
    await pick("groups", "Ada · revision 2");
    const before = {
      ownWorkRole,
      defaultLabel: document
        .querySelector('button[aria-label^="Role play: "]')
        ?.getAttribute("aria-label"),
      headings: headings(),
      warning: document.body.textContent.includes(
        "AI flagged 1 of 2 interviews across all versions as off script. “Played as assigned” excludes them and may bias the results."
      ),
      repeatsFilter: document.body.textContent.includes("Set Role play to"),
    };
    const roleAboutButton = document.querySelector<HTMLButtonElement>(
      'th[scope="rowgroup"] button[aria-label="About Role play (AI estimate)"]'
    );
    await press(roleAboutButton);
    const roleDisclosure =
      document.querySelector('[data-slot="popover-content"]')?.textContent ??
      "";
    await choose("Role play", "Played as assigned");
    expect({
      before,
      disclosure:
        roleDisclosure.includes("Set Role play to “Played as assigned”") &&
        roleDisclosure.includes("filtering may bias figures"),
      after: {
        headings: headings(),
        excluded: document.body.textContent.includes(
          "Excludes 1 of 2 interviews across all versions (1 off script). This filter may bias figures because interviewers can influence role play."
        ),
      },
    }).toStrictEqual({
      before: {
        ownWorkRole: null,
        defaultLabel: "Role play: Any",
        headings: ["Measure", "Stephen v1", "Stephen v2"],
        warning: true,
        repeatsFilter: false,
      },
      disclosure: true,
      after: {
        headings: ["Measure", "Stephen v1"],
        excluded: true,
      },
    });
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

const panelOf = (button: HTMLButtonElement | undefined) => {
  const panelId = button?.getAttribute("aria-controls") ?? "";
  return panelId === ""
    ? ""
    : (document.querySelector(`[id="${panelId}"]`)?.textContent ?? "");
};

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
        "Off — no audio kept",
        "The participant declined optional audio recording under an earlier notice.",
        "Audio training for StephenNot allowed",
      ].filter((words) => !text.includes(words))
    ).toStrictEqual([]);
    await act(async () => {
      root.unmount();
      await Promise.resolve();
    });
  });

  it("shows who spoke for how long, as a share of all measured time", async () => {
    const root = await show(
      <ConversationDetails interview={interview({ metrics: metrics() })} />
    );
    const speaking = figure("Speaking time")?.textContent ?? "";
    expect(
      [
        "Participant speaking",
        "4 min (60%)",
        "Stephen speaking",
        "2 min (30%)",
        "Share of the 6.67 min measured by the browser.",
      ].filter((words) => !speaking.includes(words))
    ).toStrictEqual([]);
    // Every track is all measured time, so each share fills its own part of it.
    expect(meters("Speaking time")).toStrictEqual([
      ["240000", "400000", "4 min, 60% of measured time"],
      ["120000", "400000", "2 min, 30% of measured time"],
      ["30000", "400000", "30 s, 8% of measured time"],
      ["10000", "400000", "10 s, 3% of measured time"],
    ]);
    await act(async () => {
      root.unmount();
      await Promise.resolve();
    });
  });

  it("keeps the core recording caveat in view and aligns the folded disclosure with training permission", async () => {
    const start = Date.UTC(2026, 11, 12, 10);
    const withClips = (required: boolean, trainingAllowed: boolean) =>
      interview({
        recordingRequired: required,
        configuration: {
          promptVersion: "prompt 3",
          model: "model",
          voice: "Ruth",
          conversationSettings: "",
          rubricRevision: "rubric 1",
          activeVersions: ["Stephen v1"],
          assignmentMode: "manual",
          recordingEnabled: true,
          trainingAllowed,
        },
        recording: {
          consentedAt: start,
          clips: [
            {
              id: "00000000-0000-4000-8000-000000000001",
              at: start,
              durationMs: 12_000,
              bytes: 1000,
              channels: 2,
            },
          ],
        },
      });
    const allowedRoot = await show(
      <ConversationDetails interview={withClips(true, true)} />
    );
    const trigger = [...document.querySelectorAll("button")].find(
      (button) =>
        button.textContent.trim() === "Recording terms and what’s kept"
    );
    const allowedPanel = panelOf(trigger);
    expect({
      summary: document.body.textContent.includes(
        "0:12 (1 clip) · required to take part · audio training allowed"
      ),
      caveat: document.body.textContent.includes(
        "Up to 1 hour of live audio with Stephen. Check the transcript for gaps."
      ),
      expanded: trigger?.getAttribute("aria-expanded"),
      privacy: allowedPanel.includes(
        "Only Grasp staff can stream clips for research and quality review. The player has no download option. Grasp may also train Stephen on this audio."
      ),
      contradicts: allowedPanel.includes("quality review only"),
    }).toStrictEqual({
      summary: true,
      caveat: true,
      expanded: "false",
      privacy: true,
      contradicts: false,
    });
    await press(trigger);
    expect(trigger?.getAttribute("aria-expanded")).toBe("true");
    await unmount(allowedRoot);

    const disallowedRoot = await show(
      <ConversationDetails interview={withClips(false, false)} />
    );
    const disallowedTrigger = [...document.querySelectorAll("button")].find(
      (button) =>
        button.textContent.trim() === "Recording terms and what’s kept"
    );
    const disallowedPanel = panelOf(disallowedTrigger);
    expect({
      summary: document.body.textContent.includes(
        "0:12 (1 clip) · optional opt-in · audio training not allowed"
      ),
      privacy: disallowedPanel.includes(
        "Only Grasp staff can stream clips for research and quality review. The player has no download option. Grasp can’t use this audio to train Stephen."
      ),
    }).toStrictEqual({
      summary: true,
      privacy: true,
    });
    await unmount(disallowedRoot);
  });

  it("says what an older interview never recorded", async () => {
    const root = await show(<ConversationDetails interview={interview({})} />);
    const text = document.body.textContent;
    expect(text).toContain("Not measured.");
    expect(text).not.toContain("Off — no audio kept");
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
        "Role play (AI estimate)",
        "never to judge a participant",
        "Off script",
        "Speaking style (assigned reserved)",
        "Matched style",
        "Contradicted persona",
        "2 volunteered, 1 on first question, and 1 on follow-up",
        "3 of 4 notes (75%), 1 uncertain excluded",
        "1 note — check against transcript",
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
    expect(document.body.textContent).toContain("Role review is in progress.");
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
    const value = "None checked (3 uncertain excluded)";
    expect(document.body.textContent).toContain(value);
    expect(
      cellsOf([row({ roleReview })], "Supported by transcript")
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
    expect(text.match(/Role play \(AI estimate\)/gu)).toHaveLength(1);
    await act(async () => {
      root.unmount();
      await Promise.resolve();
    });
  });
});

/** Each entry of the list `label` names, as its term and its words. */
const entries = (label: string) =>
  [...document.querySelectorAll(`dl[aria-label="${label}"] > div`)].map(
    (entry) => [...entry.children].map((part) => part.textContent)
  );
const overview = () =>
  document.querySelector('[aria-label="Interview overview"]')?.textContent ??
  "";

describe("the overview", () => {
  it("leads with how many invitations started and completed, then every stage adding up to all of them", async () => {
    const root = await show(
      <Overview
        expired={0}
        rows={[
          row({ delivery: "sent", returning: true }),
          row({
            delivery: "unconfirmed",
            status: "invited",
            completedAt: null,
          }),
          row({ status: "started", completedAt: null, delivery: "pending" }),
          row({ status: "opened", completedAt: null, delivery: "failed" }),
          row({}),
          // Completed, then its link revoked.
          row({ status: "revoked" }),
        ]}
      />
    );
    expect(
      [
        "Invitations6",
        "4 by email · 2 personal links",
        "Started3",
        "50% of 6 invitations",
        "Completed2",
        "33% of 6 invitations · 67% of started",
      ].filter((words) => !overview().includes(words))
    ).toStrictEqual([]);
    expect(entries("Invitations by stage")).toStrictEqual([
      ["Completed", "2 · 33%", "Finished the interview"],
      ["In progress", "1 · 17%", "Still underway"],
      ["Opened", "1 · 17%", "Waiting to start"],
      ["Unopened", "1 · 17%", "Link not opened yet"],
      ["Revoked", "1 · 17%", "Link no longer works · 1 completed first"],
    ]);
    // The track draws each stage that has an invitation, and says nothing
    // the legend doesn't.
    const track = figure("Where every invitation stands")?.querySelector(
      ':scope > div[aria-hidden="true"]'
    );
    expect(track?.children).toHaveLength(5);
    // Each delivery apart: an unconfirmed email is neither sent nor failed.
    expect(entries("Email invitations")).toStrictEqual([
      ["Sent", "1 of 4", "Accepted by the email service"],
      ["Pending", "1", "Being handed to the email service"],
      ["Unconfirmed", "1", "May still arrive"],
      ["Failed", "1", "Never sent"],
      ["Repeat invitations", "1 of 4", "To an address already invited"],
    ]);
    await unmount(root);
  });

  it("keeps email outcomes to what needs a look, and draws no stages before any invitation", async () => {
    const root = await show(
      <Overview
        expired={0}
        rows={[
          row({ delivery: "sent" }),
          row({ status: "opened", completedAt: null }),
        ]}
      />
    );
    expect(entries("Email invitations")).toStrictEqual([
      ["Sent", "1 of 1", "Accepted by the email service"],
      ["Repeat invitations", "0 of 1", "To an address already invited"],
    ]);
    expect(overview()).toContain(
      "Completed150% of 2 invitations · 100% of started"
    );
    await unmount(root);
    const empty = await show(<Overview expired={0} rows={[]} />);
    expect({
      stages: figure("Where every invitation stands"),
      emails: entries("Email invitations"),
      says: overview().match(/No invitations yet/gu)?.length,
    }).toStrictEqual({ stages: undefined, emails: [], says: 2 });
    await unmount(empty);
  });
});

describe("the key and group rows of a matrix", () => {
  it("identifies each version and its sample once across all groups, and explains the counts", async () => {
    const root = await show(
      <ConversationComparison
        added={added}
        rows={[row({ score: 80 }), row({ version: "Stephen v2" })]}
      />
    );
    expect(
      [...document.querySelectorAll('th[scope="rowgroup"]')].map(
        (cell) => cell.textContent
      )
    ).toStrictEqual([
      "Sample",
      "Outcomes",
      "AI review of transcripts",
      "Conversation timing (browser estimate)",
    ]);
    expect(
      [...document.querySelectorAll("thead th")].map((cell) => [
        cell.firstChild?.textContent,
        cell.querySelector("span")?.textContent,
      ])
    ).toStrictEqual([
      ["Measure", undefined],
      ["Stephen v1", "1 interview"],
      ["Stephen v2", "1 interview"],
    ]);
    const keyToggle = [...document.querySelectorAll("button")].find(
      (button) => button.textContent.trim() === "Why the counts differ"
    );
    expect(keyToggle?.getAttribute("aria-expanded")).toBe("false");
    await press(keyToggle);
    expect(keyToggle?.getAttribute("aria-expanded")).toBe("true");
    expect(
      entries("Why the counts differ").map(([term]) => term)
    ).toStrictEqual([
      "started",
      "completed",
      "timed",
      "rated",
      "scored",
      "reviews",
      "measured",
    ]);
    await unmount(root);
  });

  it("leaves scores out of own work's key, and the names beside the title once each value names its column", async () => {
    const many = ["v1", "v2", "v3", "v4"].map((name) => `Stephen ${name}`);
    const root = await show(
      <ConversationComparison
        added={many}
        rows={many.map((version) => row({ version, persona: undefined }))}
      />
    );
    const keyToggle = [...document.querySelectorAll("button")].find(
      (button) => button.textContent.trim() === "Why the counts differ"
    );
    await press(keyToggle);
    expect(
      entries("Why the counts differ").map(([term]) => term)
    ).not.toContain("scored");
    expect(headings()).toStrictEqual(["Measure", ...many]);
    expect(
      document.querySelector('th[scope="rowgroup"]')?.getAttribute("colspan")
    ).toBe("5");
    await unmount(root);
  });
});
