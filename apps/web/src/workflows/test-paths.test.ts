import type { DiagramTask } from "@grasp-os/shared/workflow-diagrams";
import { beforeAll, describe, expect, it } from "vite-plus/test";

import { loadExpressionParser } from "./expression-reads.ts";
import type { SampleDraft, SampleWords } from "./sample-values.ts";
import { branchOf, otherWay, showingSteps } from "./test-paths.ts";
import { fittedDrafts, testPartsOf, usedParts } from "./test-samples.ts";
import type { TestDrafts } from "./test-samples.ts";

// The next way worth seeing after a draft's test: read from the draft's own
// rules, so what it changes is what sends the run the other way.

const words: SampleWords = {
  now: new Date("2026-03-04T10:30:00"),
  text: (name) => `Sample ${name}`,
};

const at = (
  id: string,
  kind: string,
  pointer: string,
  guarded = false
): DiagramTask => ({
  id,
  pointer,
  kind,
  label: null,
  detail: null,
  guarded,
  app: null,
  scopes: [],
});

/** An invoice read, then approved by someone where `condition` holds. */
const source = (condition: string): string =>
  JSON.stringify({
    args: { kind: "object", fields: { vip: { kind: "boolean" } } },
    steps: [
      {
        type: "generate",
        id: "read",
        returns: {
          kind: "object",
          fields: {
            total: { kind: "number" },
            kind: { kind: "enum", values: ["bill", "credit"] },
          },
        },
      },
      {
        type: "if",
        id: "large",
        condition: { $expr: condition },
        // oxlint-disable-next-line unicorn/no-thenable -- the workflow's Yes branch
        then: [{ type: "decide", id: "review", decision: "finance" }],
        else: [],
      },
    ],
  });

const tasksWith = (guarded: boolean): DiagramTask[] => [
  at("read", "generate", "/steps/0"),
  at("large", "if", "/steps/1", guarded),
  at("review", "decide", "/steps/1/then/0"),
];

/** The fields typed for sample `key`. */
const fieldsIn = (
  drafts: TestDrafts | undefined,
  key: string
): Readonly<Record<string, SampleDraft>> | undefined => {
  const draft = drafts?.[key];
  return typeof draft === "object" && draft.kind === "group"
    ? draft.fields
    : undefined;
};

/** Each way offered in turn on a draft that branches on `condition`, `turns` times, the approval reached where `reaches` says. */
const waysOf = (
  condition: string,
  turns: number,
  reaches: (drafts: TestDrafts) => boolean,
  guarded = false
) => {
  const text = source(condition);
  const tasks = tasksWith(guarded);
  const parts = testPartsOf(text, tasks);
  let drafts = fittedDrafts(parts, undefined, words);
  const ways: unknown[] = [];
  for (let turn = 0; turn < turns; turn += 1) {
    const other = otherWay({
      source: text,
      tasks,
      parts,
      used: usedParts(parts, ["read", ...(reaches(drafts) ? ["review"] : [])]),
      drafts,
    });
    ways.push([
      other?.way === "path" ? other.to : other?.way,
      {
        ...fieldsIn(other?.drafts, "start"),
        ...fieldsIn(other?.drafts, "ai/read"),
      },
    ]);
    drafts = other?.drafts ?? drafts;
  }
  return ways;
};

/** The first branch of a draft that branches on `condition`, with `total` typed for its total. */
const branchOn = (condition: string, total?: string) => {
  const text = source(condition);
  const tasks = tasksWith(false);
  const parts = testPartsOf(text, tasks);
  const drafts = fittedDrafts(parts, undefined, words);
  const read = fieldsIn(drafts, "ai/read") ?? {};
  return branchOf(text, tasks, parts, {
    ...drafts,
    ...(total === undefined
      ? {}
      : { "ai/read": { kind: "group", fields: { ...read, total } } }),
  });
};

/** The total a first test starts on, of a draft that branches on `condition`, drawn as `tasks`. */
const firstTotal = (condition: string, tasks: DiagramTask[]) => {
  const text = source(condition);
  const parts = testPartsOf(text, tasks);
  const drafts = fittedDrafts(parts, undefined, words);
  return fieldsIn(showingSteps(text, tasks, parts, drafts), "ai/read")?.total;
};

const never = (): boolean => false;
const over = (drafts: TestDrafts): boolean =>
  Number(fieldsIn(drafts, "ai/read")?.total) > 500;

/** A choice's rule in the draft: its named path for up to `most` days. */
const pathStep = (id: string, name: string, most: number, no: unknown[]) => ({
  type: "if",
  id,
  case: name,
  condition: { $expr: `args.days <= ${String(most)}` },
  // oxlint-disable-next-line unicorn/no-thenable -- the workflow's named path
  then: [],
  else: no,
});

/** That rule as core draws it. */
const pathTask = (
  id: string,
  name: string,
  pointer: string,
  no: DiagramTask[]
): DiagramTask => ({
  ...at(id, "if", pointer),
  scopes: [
    { kind: "then", name, guarded: false, tasks: [] },
    { kind: "else", name: null, guarded: false, tasks: no },
  ],
});

describe("the other ways a draft's test may go", () => {
  beforeAll(async () => {
    await loadExpressionParser();
  });

  it("goes over a threshold, through the approval's answers there, and back under it", () => {
    expect(waysOf("read.total > 500", 5, over)).toMatchObject([
      [
        {
          name: "total",
          is: "over",
          value: 500,
        },
        { total: "501" },
      ],
      ["declined", { total: "501" }],
      ["unanswered", { total: "501" }],
      [{ is: "atMost", value: 500 }, { total: "500" }],
      [{ is: "over", value: 500 }, { total: "501" }],
    ]);
  });

  it("turns a choice and a yes or no of the input, by the rule's own sense", () => {
    expect({
      choice: waysOf('read.kind === "bill"', 1, never),
      input: waysOf("args.vip", 1, never),
    }).toMatchObject({
      choice: [
        [{ name: "kind", is: "value", value: "credit" }, { kind: "credit" }],
      ],
      input: [[{ name: "vip", is: "value", value: false }, { vip: false }]],
    });
  });

  it("offers no other path where the rule can't be read as one, or a run may never come to it", () => {
    expect({
      two: waysOf("read.total > 500 && args.vip", 1, never),
      sum: waysOf("read.total * 2 > 500", 1, never),
      guarded: waysOf("read.total > 500", 1, never, true),
    }).toStrictEqual({
      two: [[undefined, {}]],
      sum: [[undefined, {}]],
      guarded: [[undefined, {}]],
    });
  });

  it("names the first branch and the sample that decides it, also while that sample can't be sent", () => {
    expect({
      now: branchOn("read.total > 500"),
      typing: branchOn("read.total > 500", ""),
      input: branchOn("args.vip"),
      none: branchOn("read.total > 500 && args.vip"),
    }).toMatchObject({
      now: {
        step: "Large",
        key: "ai/read",
        name: "total",
        answered: true,
        turn: { from: { value: 1, holds: false } },
      },
      typing: { name: "total", answered: true, turn: undefined },
      input: { name: "vip", answered: false, turn: { from: { holds: true } } },
      none: undefined,
    });
  });

  it("starts the examples on the way that has steps, and leaves them where theirs has some or no rule tells", () => {
    const tasks = tasksWith(false);

    expect({
      skipped: firstTotal("read.total > 500", tasks),
      taken: firstTotal("read.total < 500", tasks),
      both: firstTotal("read.total > 500", [
        ...tasks,
        at("file", "call", "/steps/1/else/0"),
      ]),
      unread: firstTotal("read.total * 2 > 500", tasks),
    }).toStrictEqual({ skipped: "501", taken: "1", both: "1", unread: "1" });
  });

  it("names the path a choice takes, and offers each other path in turn", () => {
    const text = JSON.stringify({
      args: { kind: "object", fields: { days: { kind: "number" } } },
      steps: [
        pathStep("first", "Standard", 30, [
          pathStep("second", "Review", 45, []),
        ]),
      ],
    });
    const second = pathTask("second", "Review", "/steps/0/else/0", []);
    const tasks = [pathTask("first", "Standard", "/steps/0", [second]), second];
    const parts = testPartsOf(text, tasks);
    let drafts: TestDrafts = {
      ...fittedDrafts(parts, undefined, words),
      start: { kind: "group", fields: { days: "12" } },
    };
    const taken: unknown[] = [];
    for (let turn = 0; turn < 4; turn += 1) {
      const next = branchOf(text, tasks, parts, drafts)?.turn;
      taken.push([next?.from.value, next?.from.path]);
      drafts = next?.drafts ?? drafts;
    }

    expect(taken).toStrictEqual([
      [12, "Standard"],
      [31, "Review"],
      [46, null],
      [30, "Standard"],
    ]);
  });
});
