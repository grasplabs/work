import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import {
  interviewFactSchema,
  interviewLineSchema,
  interviewProgressSchema,
} from "../src/interview-links.ts";
import type { InterviewProgress } from "../src/interview-links.ts";

// An interview is kept as its page saves it (`interviewProgressSchema`), and
// the release before this one reads it strictly: one key it doesn't know
// makes the whole interview unreadable to it after a rollback, or in the
// minutes after a deploy while both run, and its next save replaces it.
// So what this release keeps must read with the release before's schema.
//
// The release before's schema, as it stands on main at ba03e924d (the
// release this one follows), copied here as it was: its enums, limits and
// checks. When a release adds a key to what it keeps, the release before
// reads it first, and this copy moves on to that release's schema.

const before = (() => {
  const interviewPhases = [
    "open",
    "week",
    "anchor",
    "story",
    "steps",
    "exceptions",
    "numbers",
    "result",
    "you",
    "readback",
  ] as const;
  const factTags = [
    "step",
    "system",
    "handoff",
    "wait",
    "exception",
    "rule",
    "judgment",
    "workaround",
    "ai",
    "wish",
    "number",
    "done",
    "stop",
    "case",
    "term",
    "next",
    "work",
    "who",
    "task",
  ] as const;
  const personStates = [
    "invited",
    "opened",
    "progress",
    "incomplete",
    "completed",
    "expired",
  ] as const;
  const voiceTags = [
    "warm, relaxed",
    "sincere, steady",
    "curious, gently",
    "softly",
    "interested, a little lighter",
    "patient",
    "neutral, light",
    "upbeat, understanding",
    "upbeat, reassuring",
    "sincere, steady, reassuring",
    "amused, soft chuckle",
    "warm",
    "easy, light",
    "clear, measured pace",
    "warm, grateful",
    "warm, kind",
  ] as const;
  const limits = {
    lines: 400,
    facts: 200,
    marks: 40,
    line: 4000,
    fact: 300,
    file: 200,
  } as const;
  const factTag = z.enum(factTags);
  const line = z.strictObject({
    from: z.enum(["stephen", "person"]),
    text: z.string().max(limits.line),
    typed: z.literal(true).optional(),
    marks: z
      .array(
        z.strictObject({ quote: z.string().max(limits.fact), tag: factTag })
      )
      .max(limits.marks)
      .optional(),
    file: z.string().max(limits.file).optional(),
    tone: z.enum(voiceTags).optional(),
    removed: z.literal(true).optional(),
  });
  const keptLine = line.refine(
    (each) =>
      each.removed !== true ||
      (each.text === "" &&
        each.marks === undefined &&
        each.file === undefined &&
        each.typed === undefined &&
        each.tone === undefined),
    "A removed line holds nothing"
  );
  const fact = z.strictObject({
    id: z.string().regex(/^[a-z]\d{1,4}$/u),
    tag: factTag,
    text: z.string().trim().min(1).max(limits.fact),
    record: z.string().max(limits.fact),
    out: z.literal(true).optional(),
    pin: z
      .int()
      .min(0)
      .max(limits.facts - 1)
      .optional(),
    agreed: z.literal(true).optional(),
    share: z.literal("team").optional(),
  });
  const keptFact = fact
    .extend({ text: z.string().trim().max(limits.fact) })
    .refine(
      (each) =>
        each.text === ""
          ? each.out === true &&
            each.record === "" &&
            each.pin === undefined &&
            each.share === undefined
          : true,
      "An erased fact holds nothing"
    );
  const progress = z.strictObject({
    person: z.enum(personStates),
    told: z.boolean(),
    mode: z.enum(["talk", "type"]).nullable(),
    lines: z.array(keptLine).max(limits.lines),
    facts: z
      .array(keptFact)
      .max(limits.facts)
      .refine(
        (each) => new Set(each.map(({ id }) => id)).size === each.length,
        "Each fact once"
      ),
    phase: z.enum(interviewPhases),
    wants: z.enum(["answer", "file", "readback", "end"]),
    startedAt: z.number().nonnegative().nullable(),
    seenAt: z.number().nonnegative().optional(),
    awayMs: z.number().nonnegative().optional(),
    confirmed: z.int().min(0).max(limits.facts),
    readBack: z.int().min(1).optional(),
    adding: z.boolean(),
    addedAt: z.number().nonnegative(),
    rating: z.int().min(1).max(5).optional(),
    interviewer: z.enum(["stephen", "claire"]).optional(),
  });
  return { line, fact, progress };
})();

/** An interview with every part this release keeps filled in: one line of each kind, one fact of each. */
const everything: InterviewProgress = {
  person: "completed",
  told: true,
  mode: "talk",
  lines: [
    { from: "stephen", text: "What starts one?", tone: "warm, relaxed" },
    {
      from: "person",
      text: "A ticket in Exact.",
      typed: true,
      marks: [{ quote: "Exact", tag: "system" }],
      file: "tickets.xlsx",
    },
    { from: "person", text: "", removed: true },
  ],
  facts: [
    {
      id: "f1",
      tag: "system",
      text: "Tickets come in through Exact.",
      record: "Tickets come in through Exact.",
      pin: 0,
      agreed: true,
      share: "team",
    },
    { id: "f2", tag: "wish", text: "", record: "", out: true },
  ],
  phase: "readback",
  wants: "end",
  startedAt: 1_795_000_000_000,
  seenAt: 1_795_000_900_000,
  awayMs: 60_000,
  confirmed: 2,
  readBack: 2,
  adding: false,
  addedAt: 1_795_000_900_000,
  rating: 4,
  interviewer: "stephen",
};

const keysOf = (schema: z.ZodObject): string[] =>
  Object.keys(schema.shape).toSorted();

describe("an interview kept by this release, read by the release before", () => {
  it("reads whole, as kept", () => {
    const kept = interviewProgressSchema.parse(everything);
    expect(before.progress.parse(kept)).toStrictEqual(kept);
  });

  it("holds no key the release before doesn't read, in the interview, its lines or its facts", () => {
    expect({
      progress: keysOf(interviewProgressSchema),
      line: keysOf(interviewLineSchema),
      fact: keysOf(interviewFactSchema),
    }).toStrictEqual({
      progress: keysOf(before.progress),
      line: keysOf(before.line),
      fact: keysOf(before.fact),
    });
  });
});
