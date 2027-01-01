import { describe, expect, it } from "vite-plus/test";

import { nextStand, soulWorkOf, workInAnswer } from "./soul-work.ts";
import type { Stands } from "./soul-work.ts";

const now = {
  row: "answer 2",
  told: undefined,
  drafts: undefined,
  busy: false,
  thinking: "Thinking",
};

describe("what a Soul does now", () => {
  it("is one thing in every case", () => {
    expect({
      nothing: soulWorkOf(now),
      asked: soulWorkOf({ ...now, row: undefined, busy: true }),
      // What it did for an earlier answer is over.
      askedAgain: soulWorkOf({
        ...now,
        busy: true,
        told: { row: "answer 1", work: "Searching" },
      }),
      stoppedBeforeItBegan: soulWorkOf({ ...now, row: undefined }),
      searches: soulWorkOf({
        ...now,
        busy: true,
        told: { row: "answer 2", work: "Searching" },
      }),
      // Core is done, its words still come.
      writes: soulWorkOf({
        ...now,
        told: { row: "answer 2", work: "Writing" },
      }),
      drafts: soulWorkOf({
        ...now,
        drafts: "Writing the reply",
        told: { row: "answer 2", work: undefined },
      }),
      done: soulWorkOf({ ...now, told: { row: "answer 2", work: undefined } }),
    }).toStrictEqual({
      nothing: undefined,
      asked: "Thinking",
      askedAgain: "Thinking",
      stoppedBeforeItBegan: undefined,
      searches: "Searching",
      writes: "Writing",
      drafts: "Writing the reply",
      done: undefined,
    });
  });

  it("is writing until the last word of an answer is out", () => {
    const words = { writing: "Writing" };
    expect([
      workInAnswer({ ...words, coming: false, working: "Searching" }),
      workInAnswer({ ...words, coming: true, working: undefined }),
      workInAnswer({ ...words, coming: true, working: "Searching" }),
      workInAnswer({ ...words, coming: false, working: undefined }),
    ]).toStrictEqual(["Searching", "Writing", "Writing", undefined]);
  });
});

/** Every way its line goes from how it `stands`, while it `works`. */
const wayOf = (stands: Stands, works: boolean): string => {
  const next = nextStand(stands, works, 250);
  return next === undefined ? "stays" : `${next.next} after ${next.after}`;
};

describe("the line a Soul works on", () => {
  it("comes after a moment, stays over a short gap, and is back at once", () => {
    expect({
      works: [
        wayOf("nothing", true),
        wayOf("there", true),
        wayOf("leaving", true),
      ],
      rests: [
        wayOf("nothing", false),
        wayOf("there", false),
        wayOf("leaving", false),
      ],
    }).toStrictEqual({
      works: ["there after 400", "stays", "there after 0"],
      rests: ["stays", "leaving after 200", "nothing after 250"],
    });
  });
});
