import {
  erasedFact,
  factTags,
  interviewLimits,
} from "@grasp-os/shared/interview-links";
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
  withLine,
  withLineText,
  withoutLine,
  withoutStranger,
  withSpoken,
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

describe("where a line goes", () => {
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
});

describe("a line of his said again straight after itself", () => {
  it("stands once, however often he says it", () => {
    const back = "Welcome back. Ready to continue?";
    let progress = withSpoken(freshProgress, {
      from: "stephen",
      text: "What do you do first?",
    });
    for (let pause = 0; pause < 5; pause += 1) {
      progress = withSpoken(progress, { from: "stephen", text: back });
    }
    expect(progress.lines.map(({ text }) => text)).toStrictEqual([
      `What do you do first? ${back}`,
    ]);
  });

  it("is said again once they answered in between", () => {
    const back = "Welcome back. Ready to continue?";
    const first = withSpoken(freshProgress, { from: "stephen", text: back });
    const answered = withLine(first, { from: "person", text: "Yes." });
    const again = withSpoken(answered, { from: "stephen", text: back });
    expect(again.lines).toHaveLength(3);
  });

  it("stands apart from his goodbye when it opens a new conversation", () => {
    const bye = withSpoken(freshProgress, {
      from: "stephen",
      text: "Goodbye.",
    });
    const back = withSpoken(
      bye,
      { from: "stephen", text: "Welcome back. Ready to continue?" },
      true
    );
    expect(back.lines.map(({ text }) => text)).toStrictEqual([
      "Goodbye.",
      "Welcome back. Ready to continue?",
    ]);
  });
});

describe("what a stranger on the link said", () => {
  it("is taken out from where their conversation began: their lines and what was written from them, including his replies, keeping what came before", () => {
    const before = withLine(said, { from: "stephen", text: "And then?" });
    const from = {
      lines: before.lines,
      facts: [
        { id: "f1", tag: "step" as const, text: "Hers.", record: "Hers." },
      ],
    };
    const stranger = {
      ...withLine(withLine(before, { from: "person", text: "I am Daan." }), {
        from: "stephen",
        text: "Then I can't go on.",
      }),
      facts: [
        {
          id: "f1",
          tag: "step" as const,
          text: "Changed.",
          record: "Changed.",
        },
        { id: "f2", tag: "step" as const, text: "His.", record: "His." },
      ],
    };
    const out = withoutStranger(stranger, from);
    expect({
      removed: out.lines.map(({ removed }) => removed === true),
      facts: out.facts,
    }).toStrictEqual({
      removed: [false, false, false, true, true],
      facts: [
        ...from.facts,
        { id: "f2", tag: "step", text: "", record: "", out: true },
      ],
    });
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

  it("keeps its id taken", () => {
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
    expect(after.facts.map(({ id }) => id)).toStrictEqual(["f1", "f2", "f3"]);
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

describe("a line longer than core keeps", () => {
  const long = "word ".repeat(interviewLimits.line);
  const kept = long.slice(0, interviewLimits.line);

  it("is cut to what core keeps, heard, typed or put right, so the interview goes on being saved", () => {
    const heard = withSpoken(said, { from: "person", text: long });
    const typed = withLine(said, { from: "person", text: long, typed: true });
    const right = withLineText(typed, typed.lines.length - 1, `So ${long}`);
    expect({
      heard: heard.lines.at(-1)?.text,
      typed: typed.lines.at(-1)?.text,
      right: right.lines.at(-1)?.text,
    }).toStrictEqual({
      heard: kept,
      typed: kept,
      right: `So ${long}`.slice(0, interviewLimits.line),
    });
  });
});

describe("a line of theirs put right in the transcript", () => {
  it("takes their words and keeps only the marks still in them", () => {
    const now = withLineText(
      {
        ...freshProgress,
        lines: [
          { from: "stephen", text: "How many?" },
          {
            from: "person",
            text: "About 400 invoices a month.",
            marks: [
              { quote: "400 invoices", tag: "case" },
              { quote: "a month", tag: "case" },
            ],
          },
        ],
      },
      1,
      "About 450 invoices a month."
    );
    expect(now.lines[1]).toStrictEqual({
      from: "person",
      text: "About 450 invoices a month.",
      marks: [{ quote: "a month", tag: "case" }],
    });
  });

  it("never changes his lines", () => {
    const before = {
      ...freshProgress,
      lines: [{ from: "stephen" as const, text: "Hi." }],
    };
    expect(withLineText(before, 0, "Bye.").lines[0]?.text).toBe("Hi.");
  });
});
