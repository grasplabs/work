import { erasedFact, factTags } from "@grasp-os/shared/interview-links";
import { readBackParts } from "@grasp-os/shared/interview-story";
import type { StephenTurn } from "@grasp-os/shared/interview-turn";
import type { InterviewKind } from "@grasp-os/shared/onboarding";
import { describe, expect, it } from "vite-plus/test";

import {
  afterTurn,
  approved,
  awayAfterMs,
  begun,
  freshProgress,
  markedPieces,
  minutesAt,
  openingEvent,
  reopened,
  ticked,
  withFactToggled,
  withLine,
  withoutLine,
  withShares,
} from "./progress.ts";

// From the prototype's `data/interviews.ts` (`takeTurn`), which these steps
// are ported from.

const turn = (more: Partial<StephenTurn> = {}): StephenTurn => ({
  say: "",
  tone: null,
  phase: "steps",
  facts: [],
  changes: [],
  wants: "answer",
  more: false,
  approved: false,
  ...more,
});

const said = withLine(
  withLine(freshProgress, { from: "stephen", text: "What do you do first?" }),
  { from: "person", text: "I open the invoice in Exact.", typed: true }
);

describe("where a line goes", () => {
  /** Where each tag's line starts out, in an interview of `kind`. */
  const startsOf = (kind: InterviewKind) =>
    afterTurn(
      said,
      turn({
        facts: factTags.map((tag) => ({
          tag,
          text: `A ${tag}.`,
          record: `A ${tag}.`,
          quote: "",
        })),
      }),
      { answered: 1, kind }
    ).facts.map(({ tag, share }) => `${tag}: ${share ?? "anonymous"}`);

  it("starts from what kind of line it is: how the work runs as how the team works; a wish, AI, an own list or tool, and any tag not listed, only counted anonymously; who does it never shared, nor the work someone says they do instead in their own interview", () => {
    expect({ own: startsOf("own"), lead: startsOf("lead") }).toStrictEqual({
      own: [
        "step: team",
        "system: team",
        "handoff: team",
        "wait: team",
        "exception: team",
        "rule: team",
        "judgment: team",
        "workaround: anonymous",
        "ai: anonymous",
        "wish: anonymous",
        "number: team",
        "done: team",
        "stop: team",
        "case: team",
        "term: team",
        "next: team",
        "work: anonymous",
        "who: anonymous",
        "task: team",
      ],
      lead: [
        "step: team",
        "system: team",
        "handoff: team",
        "wait: team",
        "exception: team",
        "rule: team",
        "judgment: team",
        "workaround: anonymous",
        "ai: anonymous",
        "wish: anonymous",
        "number: team",
        "done: team",
        "stop: team",
        "case: team",
        "term: team",
        "next: team",
        "work: team",
        "who: anonymous",
        "task: team",
      ],
    });
  });

  it("is theirs to move either way, and is kept as they chose it", () => {
    const written = afterTurn(
      said,
      turn({
        facts: (["step", "wish"] as const).map((tag) => ({
          tag,
          text: `A ${tag}.`,
          record: `A ${tag}.`,
          quote: "",
        })),
      }),
      { answered: 1, kind: "own" }
    );
    const idOf = (tag: string): string =>
      written.facts.find((fact) => fact.tag === tag)?.id ?? "";
    const moved = withShares(
      approved(written),
      new Map([
        [idOf("step"), undefined],
        [idOf("wish"), "team" as const],
      ])
    );
    expect(
      moved.facts.map(({ tag, share, agreed }) => [tag, share ?? null, agreed])
    ).toStrictEqual([
      ["step", null, true],
      ["wish", "team", true],
    ]);
  });
});

describe("a line they remove", () => {
  it("keeps its place and nothing of it, and a turn under way puts no marks on it", () => {
    const marked = withLine(said, {
      from: "person",
      text: "Then I book it.",
      typed: true,
      marks: [{ quote: "book it", tag: "step" }],
      file: "booking.pdf",
    });
    const removed = withoutLine(marked, 1);
    // The turn answering it comes back after it was removed.
    const after = afterTurn(
      removed,
      turn({
        facts: [
          { tag: "system", text: "Exact.", record: "Exact.", quote: "Exact" },
        ],
      }),
      { answered: 1, kind: "own" }
    );
    expect(after.lines).toStrictEqual([
      { from: "stephen", text: "What do you do first?" },
      { from: "person", text: "", removed: true },
      {
        from: "person",
        text: "Then I book it.",
        typed: true,
        marks: [{ quote: "book it", tag: "step" }],
        file: "booking.pdf",
      },
    ]);
  });
});

describe("the notes of a part", () => {
  const conversation = withLine(
    withLine(said, { from: "stephen", text: "And then?" }),
    { from: "person", text: "Then I book it.", typed: true }
  );
  const part = turn({
    noted: true,
    covered: ["story"],
    facts: [
      {
        tag: "system",
        text: "You open the invoice in Exact.",
        record: "Open the invoice in Exact.",
        quote: "open the invoice in Exact",
        at: 1,
      },
      {
        tag: "step",
        text: "You book it.",
        record: "Book it.",
        quote: "book it",
        at: 3,
      },
    ],
  });

  it("marks each quote on the line it is from, keeps that line with what was written, and says how far it is written down", () => {
    const after = afterTurn(conversation, part, {
      answered: 3,
      kind: "own",
      noted: 4,
    });
    expect({
      marks: after.lines.map(({ marks }) => marks ?? []),
      from: after.facts.map(({ line }) => line),
      covered: after.covered,
      notedTo: after.notedTo,
    }).toStrictEqual({
      marks: [
        [],
        [{ quote: "open the invoice in Exact", tag: "system" }],
        [],
        [{ quote: "book it", tag: "step" }],
      ],
      from: [1, 3],
      covered: ["story"],
      notedTo: 4,
    });
  });

  it("is taken out with the line it was written from, and writes nothing from a line removed meanwhile", () => {
    const written = afterTurn(conversation, part, {
      answered: 3,
      kind: "own",
      noted: 4,
    });
    const removed = withoutLine(written, 3);
    const late = afterTurn(withoutLine(conversation, 3), part, {
      answered: 3,
      kind: "own",
      noted: 4,
    });
    expect({
      out: removed.facts.map(
        ({ text, out }) => `${text} ${out === true ? "out" : "in"}`
      ),
      late: late.facts.map(({ text }) => text),
    }).toStrictEqual({
      out: ["You open the invoice in Exact. in", "You book it. out"],
      late: ["You open the invoice in Exact."],
    });
  });

  it("adds what each answer covered to what was, each once", () => {
    const first = afterTurn(said, turn({ covered: ["tasks", "wish"] }), {
      answered: 1,
      kind: "own",
    });
    expect(
      afterTurn(first, turn({ covered: ["wish", "story"] }), {
        answered: 1,
        kind: "own",
      }).covered
    ).toStrictEqual(["tasks", "wish", "story"]);
  });
});

describe("a statement erased", () => {
  it("numbers what is written down next past the highest id held, gaps and all", () => {
    const held = {
      ...said,
      facts: [
        {
          id: "f2",
          tag: "step" as const,
          text: "Open it.",
          record: "Open it.",
        },
        {
          id: "f7",
          tag: "step" as const,
          text: "Sign it.",
          record: "Sign it.",
        },
      ],
    };
    const after = afterTurn(
      held,
      turn({
        facts: [
          { tag: "step", text: "You book it.", record: "Book it.", quote: "" },
          { tag: "step", text: "You file it.", record: "File it.", quote: "" },
        ],
      }),
      { answered: 1, kind: "own" }
    );
    expect(after.facts.map(({ id }) => id)).toStrictEqual([
      "f2",
      "f7",
      "f8",
      "f9",
    ]);
  });

  it("keeps its id taken, and is read back nowhere", () => {
    const held = {
      ...said,
      facts: [
        erasedFact({
          id: "f1",
          tag: "step" as const,
          text: "You open it.",
          record: "Open it.",
        }),
        { id: "f2", tag: "handoff" as const, text: "Sam.", record: "Sam." },
      ],
    };
    const after = afterTurn(
      held,
      turn({
        facts: [
          { tag: "step", text: "You book it.", record: "Book it.", quote: "" },
        ],
      }),
      { answered: 1, kind: "own" }
    );
    expect({
      ids: after.facts.map(({ id }) => id),
      read: readBackParts(after.facts).flatMap(({ facts }) =>
        facts.map(({ id }) => id)
      ),
    }).toStrictEqual({ ids: ["f1", "f2", "f3"], read: ["f2", "f3"] });
  });
});

describe("a turn of Stephen's", () => {
  it("marks his quotes on the line it answered, writes each fact down once, and moves on", () => {
    const after = afterTurn(
      said,
      turn({
        facts: [
          {
            tag: "system",
            text: "You open the invoice in Exact.",
            record: "Open the invoice in Exact.",
            quote: "in Exact",
          },
          {
            tag: "step",
            text: "You open the invoice in Exact",
            record: "Open the invoice.",
            quote: "",
          },
        ],
        wants: "readback",
      }),
      { answered: 1, kind: "own" }
    );
    expect({
      marks: after.lines[1]?.marks,
      facts: after.facts,
      phase: after.phase,
      wants: after.wants,
    }).toStrictEqual({
      marks: [{ quote: "in Exact", tag: "system" }],
      facts: [
        {
          id: "f1",
          tag: "system",
          text: "You open the invoice in Exact.",
          record: "Open the invoice in Exact.",
          share: "team",
        },
      ],
      phase: "steps",
      wants: "readback",
    });
  });

  it("puts right or takes out what it changes, to be read back again, and pins what is new to the part on screen", () => {
    const first = approved(
      afterTurn(
        said,
        turn({
          facts: [
            { tag: "step", text: "One.", record: "One.", quote: "" },
            { tag: "step", text: "Two.", record: "Two.", quote: "" },
          ],
        }),
        { answered: 1, kind: "own" }
      )
    );
    const after = afterTurn(
      reopened(first),
      turn({
        facts: [{ tag: "rule", text: "Three.", record: "Three.", quote: "" }],
        changes: [
          { id: "f1", text: "One, put right.", record: "One, put right." },
          { id: "f2", text: null, record: null },
        ],
      }),
      { answered: 1, pin: 0, kind: "own" }
    );
    expect(after.facts).toStrictEqual([
      {
        id: "f1",
        tag: "step",
        text: "One, put right.",
        record: "One, put right.",
        share: "team",
      },
      {
        id: "f2",
        tag: "step",
        text: "Two.",
        record: "Two.",
        out: true,
        share: "team",
      },
      {
        id: "f3",
        tag: "rule",
        text: "Three.",
        record: "Three.",
        pin: 0,
        share: "team",
      },
    ]);
  });
});

describe("where a conversation starts", () => {
  it.each([
    ["nothing said", freshProgress, "start"],
    ["an answer he never answered", said, "answer"],
    [
      "after his line",
      withLine(said, { from: "stephen", text: "And then?" }),
      "resume",
    ],
    ["back to add something", reopened(approved(said)), "add"],
  ])("with %s", (_name, progress, event) => {
    expect(openingEvent(progress)).toBe(event);
  });
});

describe("a line of the read-back", () => {
  it("is taken out and put back", () => {
    const written = afterTurn(
      said,
      turn({
        facts: [{ tag: "step", text: "One.", record: "One.", quote: "" }],
      }),
      { answered: 1, kind: "own" }
    );
    const out = withFactToggled(written, "f1");
    expect([
      out.facts[0]?.out,
      withFactToggled(out, "f1").facts[0]?.out,
    ]).toStrictEqual([true, undefined]);
  });
});

describe("what someone said, in pieces", () => {
  it("marks the words Stephen quoted, whatever their capitals, and never one mark inside another", () => {
    expect(
      markedPieces("I check it in Exact, then send it.", [
        { quote: "in exact", tag: "system" },
        { quote: "Exact", tag: "term" },
        { quote: "not said", tag: "step" },
      ])
    ).toStrictEqual([
      { at: 0, text: "I check it ", tag: null },
      { at: 11, text: "in Exact", tag: "system" },
      { at: 19, text: ", then send it.", tag: null },
    ]);
  });
});

describe("the interview's clock", () => {
  const minute = 60_000;
  const start = 1_000_000;
  /** Turns a minute apart from the start, as a conversation goes. */
  const turns = (count: number) => {
    let progress = begun(freshProgress, start, "type");
    for (let step = 1; step <= count; step += 1) {
      progress = ticked(progress, start + step * minute);
    }
    return progress;
  };

  it("counts the minutes from the start while they are there", () => {
    expect(minutesAt(turns(9), start + 9 * minute)).toBeCloseTo(9, 5);
  });

  it("leaves a day away out: back the next day is where they left off", () => {
    const back = start + 9 * minute + 20 * 60 * minute;
    const after = ticked(turns(9), back);
    // The break counts its first five minutes, as a long pause would.
    expect(minutesAt(after, back)).toBeCloseTo(9 + awayAfterMs / minute, 5);
    // And it goes on from there, not from the end of the clock.
    const next = ticked(after, back + minute);
    expect(minutesAt(next, back + minute)).toBeCloseTo(15, 5);
  });

  it("counts a pause to think in full, up to five minutes", () => {
    const begin = begun(freshProgress, start, "talk");
    expect(
      minutesAt(ticked(begin, start + 4 * minute), start + 4 * minute)
    ).toBeCloseTo(4, 5);
    expect(
      minutesAt(ticked(begin, start + 8 * minute), start + 8 * minute)
    ).toBeCloseTo(5, 5);
  });

  it("counts an interview kept before this clock from the start, as before", () => {
    const old = {
      ...freshProgress,
      person: "progress" as const,
      startedAt: start,
    };
    expect(minutesAt(old, start + 30 * minute)).toBeCloseTo(30, 5);
    // Its first turn on this clock starts counting gaps from there.
    expect(ticked(old, start + 30 * minute).awayMs).toBe(0);
  });

  it("stands still before they start, and never says more than core takes", () => {
    expect(minutesAt(freshProgress, start)).toBe(0);
    expect(ticked(freshProgress, start)).toBe(freshProgress);
    expect(
      minutesAt(begun(freshProgress, start, "type"), start + 600 * minute)
    ).toBe(240);
  });
});
