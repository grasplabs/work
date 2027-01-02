import { runInNewContext } from "node:vm";

import { isRecord } from "@grasp-os/shared/json";
import { checkWorkflow } from "@grasp-os/workflow-schema/check";
import { beforeAll, describe, expect, it } from "vite-plus/test";

import { followingSteps } from "./after-approval.ts";
import {
  branchOnAnswer,
  mayPartNoReply,
  partNoReply,
  underYes,
} from "./answer-branch.ts";
import {
  comparable,
  conditionIn,
  conditionText,
  firstValue,
  opsOf,
  pairOf,
  ruleOf,
} from "./conditions.ts";
import type { RuleOp } from "./conditions.ts";
import {
  documentOf,
  sourceOf as sourceText,
  StepEditError,
  stepRecordAt,
  topSteps,
} from "./draft-document.ts";
import { loadExpressionParser } from "./expression-reads.ts";
import { stepDataAt } from "./step-data.ts";
import { valueOfWords, wordsOf } from "./text-with-data.ts";
import { insertStep, updateStep } from "./workflow-edit.ts";

// What a step's controls write, and read again: every rule on every kind of
// data, and data among words, pass core's own check of the format and read
// back as what was picked. What Grasp wrote its own way reads as the same
// rule, and what no rule says is kept to the letter.

const answers = {
  kind: "object",
  fields: {
    brief: { kind: "string" },
    note: { kind: "string", optional: true },
    urgent: { kind: "boolean" },
    checked: { kind: "boolean", nullable: true },
    total: { kind: "number", nullable: true },
    team: { kind: "enum", values: ["Sales", "Support"] },
    tags: { kind: "array", item: { kind: "string" } },
  },
};

const ask = (id: string, more: Record<string, unknown> = {}) => ({
  id,
  type: "generate",
  instructions: "Read it",
  input: {},
  returns: answers,
  ...more,
});

/** A loop that holds `inner`, and a Try that holds it as what it tries or as what it does then. */
const loopOf = (inner: unknown[]) => ({
  id: "each",
  type: "forEach",
  items: { $expr: "args.lines" },
  do: inner,
});
const tryOf = (inner: unknown[], path: "try" | "catch") => ({
  id: "attempt",
  type: "try",
  try: path === "try" ? inner : [],
  catch: { do: path === "catch" ? inner : [] },
});

/** A draft whose last list holds `steps`, after one step of each kind with a result. */
const draftWith = (steps: unknown[]) => ({
  $schema: "https://joingrasp.app/schemas/workflow.v1.json",
  args: {
    kind: "object",
    fields: {
      customer: { kind: "string" },
      "order number": { kind: "string", optional: true },
      lines: {
        kind: "array",
        item: { kind: "object", fields: { sku: { kind: "string" } } },
      },
    },
  },
  state: { seen: { kind: "number" } },
  bindings: {
    model: { contract: "grasp/model-step" },
    decisions: { approval: { contract: "grasp/approval" } },
    events: { replies: { contract: "grasp/email-reply" } },
  },
  steps: [
    ask("review"),
    ask("skipped", { if: { $expr: "review.urgent" } }),
    {
      id: "approve",
      type: "decide",
      decision: "approval",
      recipients: ["role:admin"],
      prompt: "Go ahead?",
      input: {},
      timeout: "1 day",
    },
    {
      id: "reply",
      type: "waitForEvent",
      events: "replies",
      eventType: "grasp.email.reply",
      timeout: "1 day",
    },
    {
      id: "each",
      type: "forEach",
      items: { $expr: "args.lines" },
      do: [{ id: "here", type: "wait", for: "1 minute" }, ...steps],
    },
  ],
});

const dataHere = () =>
  stepDataAt(JSON.stringify(draftWith([])), "here").map((item, index) => ({
    ...item,
    token: `${item.known ?? item.name ?? "whole"} ${String(index)}`,
  }));

const branchOn = (id: string, condition: string) => ({
  id,
  type: "if",
  condition: { $expr: condition },
  // oxlint-disable-next-line unicorn/no-thenable -- the if step's list
  then: [],
  else: [],
});

/** A branch on `condition` that holds `yes` and `no`. */
const when = (condition: string, yes: unknown[], no: unknown[] = []) => ({
  ...branchOn("check", condition),
  // oxlint-disable-next-line unicorn/no-thenable -- the if step's list
  then: yes,
  else: no,
});

/** A call that writes a file of the run's. */
const writes = (id: string, more: Record<string, unknown> = {}) => ({
  id,
  type: "call",
  files: "made",
  action: "write",
  args: { name: "receipt.txt" },
  ...more,
});

const problemsOf = (steps: unknown[]): unknown[] => {
  const checked = checkWorkflow(draftWith(steps));
  return checked.ok ? [] : [...checked.problems];
};

/** A step that asks someone, and one that waits for a reply. */
const waits = (id: string, more: Record<string, unknown> = {}) => [
  { id: `${id}Ask`, type: "decide", decision: "approval", ...more },
  { id: `${id}Reply`, type: "waitForEvent", events: "replies", ...more },
];

/** The steps of `document` by ID, a branch as what its Yes holds. */
const shapeOf = (document: Record<string, unknown>) =>
  (Array.isArray(document.steps) ? document.steps : []).map((step: unknown) =>
    isRecord(step) && Array.isArray(step.then)
      ? step.then.map((each: unknown) => isRecord(each) && each.id)
      : isRecord(step) && step.id
  );

/** What the rules of `text` ask, each as its data, its op and what it compares with. */
const asked = (text: string) => {
  const condition = conditionIn(text, dataHere());
  return (
    condition && {
      join: condition.join,
      rules: condition.rules.map(({ source, read, pair }) => {
        if (pair !== undefined) {
          return [pair.item.expression, pair.op, pair.other.expression];
        }
        return read === undefined
          ? source
          : [read.item.expression, read.op, read.value];
      }),
    }
  );
};

/** Whether the rule holds, run as JavaScript with `one` on its left and `other` on its right. */
const says = (
  { source }: { source: string },
  one: unknown,
  other?: unknown
): boolean =>
  Boolean(
    runInNewContext(source, {
      review: { note: one, total: one },
      skipped: { note: other },
      state: { seen: other },
    })
  );

/** The rules `text` reads as, as `asked` says them. */
const rulesOf = (text: string) => asked(text)?.rules;

/** What `rulesOf` says of one rule about the customer. */
const customer = (op: RuleOp, value?: string) => [["args.customer", op, value]];

/** What `text` comes to where the customer, the note and the total are each `held`, run as JavaScript. */
const comesTo = (text: string, held: unknown): boolean | "throws" => {
  try {
    return Boolean(
      runInNewContext(text, {
        args: { customer: held },
        review: { note: held, total: held, urgent: false },
      })
    );
  } catch {
    return "throws";
  }
};

/** What `text` comes to where a step was skipped and no answer came, run as JavaScript. */
const ofNone = (text: string): boolean | "throws" => {
  try {
    return Boolean(
      runInNewContext(text, {
        review: { team: "Sales" },
        skipped: null,
        approve: { timedOut: true },
      })
    );
  } catch {
    return "throws";
  }
};

/** The condition `text` once the rule that it is urgent is added to it. */
const besideUrgent = (text: string): string =>
  conditionText({
    join: "all",
    rules: [
      ...(conditionIn(text, dataHere())?.rules ?? []),
      { source: "review.urgent" },
    ],
  });

/** The rule of `op` on the data `read`, as this page writes it. */
const writtenOf = (read: string, op: RuleOp): string => {
  const item = dataHere().find(({ expression }) => expression === read);
  return item === undefined ? "" : ruleOf(item, op).source;
};

/** Each way that says of `read` that it is empty, or filled in, also where it is missing. */
const waysFor = (read: string) => ({
  empty: [
    `(${read} ?? "").trim() === ""`,
    `(${read} ?? "").trim().length === 0`,
    `!(${read} ?? "").trim()`,
    `${read} == null || ${read}.trim() === ""`,
    `${read} == undefined || ${read}.trim().length === 0`,
    `${read} == null || !${read}.trim()`,
    `!${read}?.trim()`,
  ],
  filled: [
    `(${read} ?? "").trim() !== ""`,
    `(${read} ?? "").trim().length > 0`,
    `Boolean((${read} ?? "").trim())`,
    `${read} != null && ${read}.trim() !== ""`,
    `${read} != undefined && ${read}.trim().length > 0`,
    `${read} != null && Boolean(${read}.trim())`,
    `Boolean(${read}?.trim())`,
    `${read}?.trim().length > 0`,
  ],
});

/** All that text may hold, and what text that may be missing may hold besides. */
const heldTexts = ["", "   ", "0", "hello"];
const heldOrNone = [undefined, null, ...heldTexts];

describe("a step's data, as rules and among words", () => {
  beforeAll(async () => {
    await loadExpressionParser();
  });

  it("writes every rule on every kind of data so the format passes it, and reads it back as picked", () => {
    const rules = dataHere()
      .filter(({ only }) => only !== "value")
      .flatMap((item) =>
        opsOf(item).map((op) => {
          const first = firstValue(item, op);
          return ruleOf(item, op, first === "" ? 'a "b"' : first);
        })
      );
    const lost = rules.filter((rule) => {
      const [back, ...more] = conditionIn(rule.source, dataHere())?.rules ?? [];
      return (
        more.length > 0 ||
        back?.read?.op !== rule.read?.op ||
        back?.read?.value !== rule.read?.value ||
        back?.read?.item.expression !== rule.read?.item.expression
      );
    });

    expect({
      kinds: new Set(rules.map(({ read }) => read?.item.kind)),
      lost,
      problems: problemsOf(
        rules.map(({ source }, index) => branchOn(`r${String(index)}`, source))
      ),
    }).toStrictEqual({
      kinds: new Set([
        "string",
        "array",
        "number",
        "object",
        "boolean",
        "enum",
        "decision",
        "event",
      ]),
      lost: [],
      problems: [],
    });
  });

  it("reads what Grasp wrote its own way as the same rules, an answer read once it came as one", () => {
    expect([
      asked("review.urgent === true"),
      asked("!approve.timedOut && approve.approved"),
      asked(
        "review.team === 'Sales' && approve.timedOut === false && !approve.approved"
      ),
      asked("(review.urgent) || args.customer != 'Acme'"),
      asked("true"),
    ]).toStrictEqual([
      { join: "all", rules: [["review.urgent", "yes", undefined]] },
      { join: "all", rules: [["approve", "approved", undefined]] },
      {
        join: "all",
        rules: [
          ["review.team", "is", "Sales"],
          ["approve", "declined", undefined],
        ],
      },
      {
        join: "any",
        rules: [
          ["review.urgent", "yes", undefined],
          ["args.customer", "isNot", "Acme"],
        ],
      },
      { join: "all", rules: [] },
    ]);
  });

  it("writes every comparison of data with other data so the format passes it, and reads it back as picked", () => {
    const data = dataHere().filter(({ only }) => only !== "value");
    const pairs = data.flatMap((item) =>
      opsOf(item).flatMap((op) =>
        data
          .filter((other) => comparable(item, op, other))
          .map((other) => pairOf(item, op, other))
      )
    );
    const lost = pairs.filter(({ source, pair }) => {
      // Beside another rule too, where its own guards are in parentheses.
      const beside = conditionText({
        join: "all",
        rules: [{ source: "review.urgent" }, { source }],
      });
      return [source, beside].some((text) => {
        const back = conditionIn(text, dataHere())?.rules.at(-1)?.pair;
        return (
          back?.op !== pair?.op ||
          back?.item.expression !== pair?.item.expression ||
          back?.other.expression !== pair?.other.expression
        );
      });
    });

    expect({
      kinds: new Set(
        pairs.map(({ pair }) => [pair?.item.kind, pair?.other.kind].join(" "))
      ),
      lost,
      // A list holds up to 200 steps, and the draft has one there already.
      problems: [0, 1, 2, 3, 4].flatMap((list) =>
        problemsOf(
          pairs
            .slice(list * 150, (list + 1) * 150)
            .map(({ source }, index) => branchOn(`p${String(index)}`, source))
        )
      ),
      all: pairs.length <= 750,
    }).toStrictEqual({
      kinds: new Set([
        "string string",
        "string enum",
        "number number",
        "enum string",
        "enum enum",
      ]),
      lost: [],
      problems: [],
      all: true,
    });
  });

  it("offers for comparison only other data that can hold the same", () => {
    const data = dataHere();
    const offered = (expression: string, op: RuleOp) => {
      const item = data.find((each) => each.expression === expression);
      return data
        .filter((other) => item !== undefined && comparable(item, op, other))
        .map((other) => other.expression);
    };

    expect({
      number: offered("review.total", "over"),
      // The skipped step's team is the same set; what a reply holds is text.
      choice: offered("review.team", "is").filter(
        (each) => !each.startsWith("args")
      ),
      yes: offered("review.urgent", "yes"),
      filled: offered("args.customer", "filled"),
      // Text that may be missing is known to be there only by its name.
      within: offered("args.customer", "contains"),
    }).toStrictEqual({
      number: ["state.seen", "skipped?.total"],
      choice: [
        "item.sku",
        "review.brief",
        "review.note",
        "skipped?.brief",
        "skipped?.note",
        "skipped?.team",
        "approve.timedOut === false ? approve.payload?.comment : null",
        "reply.timedOut === false ? reply.event.data.text : null",
        "reply.timedOut === false ? reply.event.data.subject : null",
        "reply.timedOut === false ? reply.event.data.from.address : null",
      ],
      yes: [],
      filled: [],
      within: [
        "item.sku",
        "review.brief",
        "review.note",
        "review.team",
        "skipped?.brief",
        "skipped?.note",
        "skipped?.team",
      ],
    });
  });

  it("holds for missing data as a rule with a fixed value does: missing is never more, the same, or within", () => {
    const data = dataHere();
    const [note, late, total, seen] = [
      "review.note",
      "skipped?.note",
      "review.total",
      "state.seen",
    ].map((expression) => data.find((each) => each.expression === expression));
    if (!(note && late && total && seen)) {
      throw new Error("The draft holds other data");
    }
    expect({
      is: says(pairOf(note, "is", late), undefined, null),
      isNot: says(pairOf(note, "isNot", late), undefined, null),
      same: says(pairOf(note, "is", late), "a", "a"),
      contains: says(pairOf(note, "contains", late), "undefined"),
      without: says(pairOf(note, "notContains", late), "undefined"),
      atLeast: says(pairOf(total, "atLeast", seen), null),
      below: says(pairOf(total, "under", seen), null, 5),
      over: says(pairOf(total, "over", seen), 6, 5),
    }).toStrictEqual({
      is: false,
      isNot: true,
      same: true,
      contains: false,
      without: true,
      atLeast: false,
      below: false,
      over: true,
    });
  });

  it("takes a yes or no that is missing, or whose step was skipped, for neither", () => {
    const data = dataHere();
    /** What the rule of `op` on `expression` says of each result of its step. */
    const holds = (expression: string, op: RuleOp, results: unknown[]) => {
      const item = data.find((each) => each.expression === expression);
      if (item === undefined) {
        throw new Error("The draft holds other data");
      }
      const { source } = ruleOf(item, op);
      return results.map((result) =>
        Boolean(runInNewContext(source, { review: result, skipped: result }))
      );
    };
    const checked = [
      { checked: true },
      { checked: false },
      { checked: null },
      {},
    ];
    const urgent = [{ urgent: true }, { urgent: false }, null];

    expect({
      checked: holds("review.checked", "yes", checked),
      unchecked: holds("review.checked", "no", checked),
      urgent: holds("skipped?.urgent", "yes", urgent),
      calm: holds("skipped?.urgent", "no", urgent),
    }).toStrictEqual({
      checked: [true, false, false, false],
      unchecked: [false, true, false, false],
      urgent: [true, false, false],
      calm: [false, true, false],
    });
  });

  it("reads as no only what is no: a formula that also holds for what is missing stays one", () => {
    const also = [
      "!review.checked",
      "review.checked != true",
      "!skipped?.urgent",
      "skipped?.urgent !== true",
    ];

    expect({
      also: also.map(rulesOf),
      no: [
        "review.checked == false",
        "skipped?.urgent === false",
        // Always there, so each says the same of it.
        "!review.urgent",
        "review.urgent !== true",
      ].map(rulesOf),
    }).toStrictEqual({
      also: also.map((text) => [text]),
      no: [
        [["review.checked", "no", undefined]],
        [["skipped?.urgent", "no", undefined]],
        [["review.urgent", "no", undefined]],
        [["review.urgent", "no", undefined]],
      ],
    });
  });

  it("reads what is asked of an answer or a reply as a rule only where it holds for just what that says, come, late or skipped", () => {
    const data = stepDataAt(
      JSON.stringify({
        ...draftWith([]),
        steps: [
          ...waits("the"),
          // Null where its own condition skips it.
          ...waits("late", { if: { $expr: "args.customer == 'Acme'" } }),
          { id: "here", type: "if" },
        ],
      }),
      "here"
    ).map((item) => ({ ...item, token: item.expression }));
    const results = {
      approved: { timedOut: false, approved: true },
      declined: { timedOut: false, approved: false },
      reply: { timedOut: false, event: {} },
      unanswered: { timedOut: true },
      skipped: null,
    };
    /** The rule `text` reads as, and each result of step `id` it holds for. */
    const read = (id: string, text: string) => {
      const condition = conditionIn(text, data);
      const came = id.endsWith("Ask") ? ["approved", "declined"] : ["reply"];
      return [
        condition?.rules.map((rule) => rule.read?.op ?? "formula").join(" "),
        Object.entries(results)
          .filter(([name, result]) => {
            if (![...came, "unanswered", "skipped"].includes(name)) {
              return false;
            }
            try {
              return Boolean(runInNewContext(text, { [id]: result }));
            } catch {
              // Read of a skipped step: the run fails, so nothing holds.
              return false;
            }
          })
          .map(([name]) => name)
          .join(" "),
        // It is there to be read back as it was.
        condition !== undefined && conditionText(condition) === text,
      ];
    };

    expect({
      declined: [
        read("theAsk", "theAsk.timedOut === false && !theAsk.approved"),
        read("theAsk", "!theAsk.timedOut && !theAsk.approved"),
        read("theAsk", "theAsk.approved === false"),
        read("lateAsk", "lateAsk?.timedOut === false && !lateAsk.approved"),
      ],
      approved: [
        read("theAsk", "theAsk.approved"),
        read("theAsk", "!theAsk.timedOut && theAsk.approved === true"),
        read("lateAsk", "lateAsk?.timedOut === false && lateAsk.approved"),
      ],
      late: [
        read("theAsk", "theAsk.timedOut"),
        read("lateAsk", "lateAsk?.timedOut === true"),
        read("lateReply", "lateReply?.timedOut"),
      ],
      came: [
        read("theReply", "!theReply.timedOut"),
        read("lateReply", "lateReply?.timedOut === false"),
      ],
      // Declined, or nobody answered; or the step was skipped.
      more: [
        read("theAsk", "!theAsk.approved"),
        read("theAsk", "theAsk.approved !== true"),
        read("lateAsk", "!lateAsk?.approved"),
        read("lateAsk", "!lateAsk?.timedOut && !lateAsk?.approved"),
        read("lateReply", "!lateReply?.timedOut"),
      ],
      // Each fails where the step was skipped, as no rule does.
      fails: [
        read("lateAsk", "lateAsk.approved"),
        read("lateAsk", "!lateAsk.timedOut && lateAsk.approved"),
        read("lateAsk", "lateAsk.approved === false"),
        read("lateAsk", "lateAsk.timedOut"),
        read("lateReply", "!lateReply.timedOut"),
        read("lateReply", "lateReply.timedOut === false"),
      ],
    }).toStrictEqual({
      declined: Array.from({ length: 4 }, () => ["declined", "declined", true]),
      approved: Array.from({ length: 3 }, () => ["approved", "approved", true]),
      late: Array.from({ length: 3 }, () => ["unanswered", "unanswered", true]),
      came: Array.from({ length: 2 }, () => ["answered", "reply", true]),
      more: [
        ["formula", "declined unanswered", true],
        ["formula", "declined unanswered", true],
        ["formula", "declined unanswered skipped", true],
        ["formula", "declined skipped", true],
        ["formula", "reply skipped", true],
      ],
      fails: [
        ["formula", "approved", true],
        ["formula", "approved", true],
        ["formula", "declined", true],
        ["formula", "unanswered", true],
        ["formula", "reply", true],
        ["formula", "reply", true],
      ],
    });
  });

  it("reads text as empty or filled in only where the formula comes to just what that rule does, whatever the text holds or lacks", () => {
    const one = "args.customer";
    const none = "review.note";
    const there = {
      empty: [
        ...waysFor(one).empty,
        `${one}.trim() === ""`,
        `${one}.trim().length === 0`,
        `!${one}.trim()`,
        `${one}?.trim() === ""`,
      ],
      filled: [
        ...waysFor(one).filled,
        `${one}.trim() !== ""`,
        `${one}.trim().length > 0`,
        `Boolean(${one}.trim())`,
        `${one}?.trim() !== ""`,
      ],
    };
    const cases = [
      { read: one, held: heldTexts, ways: there },
      { read: none, held: heldOrNone, ways: waysFor(none) },
    ].flatMap(({ read, held, ways }) =>
      (["empty", "filled"] as const).flatMap((op) =>
        ways[op].map((text) => ({ read, held, op, text }))
      )
    );
    expect({
      writes: [writtenOf(one, "empty"), writtenOf(none, "filled")],
      rules: cases.map(({ text }) => rulesOf(text)),
      // Run on each, a throw told from a no.
      comes: cases.map(({ text, held }) =>
        held.map((each) => comesTo(text, each))
      ),
    }).toStrictEqual({
      writes: [
        '(args.customer ?? "").trim() == ""',
        '(review.note ?? "").trim() != ""',
      ],
      rules: cases.map(({ read, op }) => [[read, op, undefined]]),
      comes: cases.map(({ read, op, held }) =>
        held.map((each) => comesTo(writtenOf(read, op), each))
      ),
    });
  });

  it("leaves text asked about in a way that comes to anything else, or fails where it is missing, a formula", () => {
    const texts = {
      "args.customer": [
        "args.customer.length === 0",
        "args.customer.length > 0",
        "!args.customer",
        '(args.customer ?? "") === ""',
      ],
      "review.note": [
        "review.note.length === 0",
        "!review.note",
        "!review.note.trim()",
        'review.note.trim() === ""',
        'review.note?.trim() === ""',
        'review.note?.trim() !== ""',
        '(review.note ?? "") !== ""',
        // Past the parentheses, no `?.` answers for text that is missing.
        "(review.note?.trim()).length > 0",
        "((review.note)?.trim()).length > 0",
        // Strictly, `null` and `undefined` are two.
        'review.note === null || review.note.trim() === ""',
        'review.note !== null && review.note.trim() !== ""',
        'review.note === undefined || review.note.trim() === ""',
        'review.note !== undefined && review.note.trim() !== ""',
      ],
    };
    const cases = Object.entries(texts).flatMap(([read, all]) =>
      all.map((text) => ({
        text,
        held: read === "args.customer" ? heldTexts : heldOrNone,
        rules: [writtenOf(read, "empty"), writtenOf(read, "filled")],
      }))
    );

    expect({
      rules: cases.map(({ text }) => rulesOf(text)),
      // None comes to what a rule does, whatever it holds.
      same: cases.filter(({ text, held, rules }) =>
        rules.some((rule) =>
          held.every((each) => comesTo(text, each) === comesTo(rule, each))
        )
      ),
      // Compared with no text at all, it is what it says.
      is: rulesOf('args.customer === ""'),
      isNot: rulesOf('args.customer != ""'),
      acme: rulesOf('args.customer === "Acme"'),
    }).toStrictEqual({
      rules: cases.map(({ text }) => [text]),
      same: [],
      is: customer("is", ""),
      isNot: customer("isNot", ""),
      acme: customer("is", "Acme"),
    });
  });

  it("reads a rule with its guard among others that any one of will do, and a number's however its guard is written", () => {
    const text =
      'review.urgent || review.note == null || review.note.trim() === ""';
    const condition = conditionIn(text, dataHere());
    const back = condition === undefined ? "" : conditionText(condition);
    const numbers = [undefined, null, -1, 6];
    const guarded = [">", "<="].map((than) => ({
      loose: `review.total != null && review.total ${than} 5`,
      strict: `review.total !== null && review.total ${than} 5`,
    }));

    expect({
      any: asked(text),
      same: heldOrNone.map((each) => comesTo(back, each)),
      numbers: guarded.map(({ strict }) => rulesOf(strict)),
      comes: guarded.map(({ strict }) =>
        numbers.map((each) => comesTo(strict, each))
      ),
    }).toStrictEqual({
      any: {
        join: "any",
        rules: [
          ["review.urgent", "yes", undefined],
          ["review.note", "empty", undefined],
        ],
      },
      same: heldOrNone.map((each) => comesTo(text, each)),
      numbers: [[["review.total", "over", 5]], [["review.total", "atMost", 5]]],
      comes: guarded.map(({ loose }) =>
        numbers.map((each) => comesTo(loose, each))
      ),
    });
  });

  it("reads parts in parentheses as the one rule they are together, to the letter", () => {
    const empty = [
      '(review.note == null) || review.note.trim() === ""',
      'review.note == null || (review.note.trim() === "")',
      '((review.note == null)) || /* ( */ (review.note.trim() === "")',
    ];
    const texts = empty.flatMap((each) => [
      `review.urgent || ${each}`,
      `${each} || review.urgent`,
      `(review.urgent || ${each})`,
      `(${each} || review.urgent)`,
      `(review.urgent) /* ) */ || ${each} || (review.urgent)`,
    ]);
    const conditions = texts.map((text) => conditionIn(text, dataHere()));
    const ops = conditions.map((condition) =>
      condition?.rules.map(({ read }) => read?.op)
    );

    expect({
      ops,
      sources: conditions.map(
        (condition) =>
          condition?.rules.find(({ read }) => read?.op === "empty")?.source
      ),
      comes: conditions.map((condition) =>
        heldOrNone.map((each) =>
          comesTo(condition === undefined ? "" : conditionText(condition), each)
        )
      ),
    }).toStrictEqual({
      ops: empty.flatMap(() => [
        ["yes", "empty"],
        ["empty", "yes"],
        ["yes", "empty"],
        ["empty", "yes"],
        ["yes", "empty", "yes"],
      ]),
      sources: empty.flatMap((each) => Array.from({ length: 5 }, () => each)),
      comes: texts.map((text) => heldOrNone.map((each) => comesTo(text, each))),
    });
  });

  it("reads text that may be missing as containing words only where asked with ?., which never fails", () => {
    const [safe, bare] = [
      'review.note?.includes("hello")',
      'review.note.includes("hello")',
    ];

    expect({
      safe: [safe, `!${safe}`].map(rulesOf),
      bare: [bare, `!${bare}`].map(rulesOf),
      // Always there, so nothing can fail.
      there: rulesOf('args.customer.includes("hello")'),
      comes: [safe, bare].map((text) => comesTo(text, null)),
    }).toStrictEqual({
      safe: [
        [["review.note", "contains", "hello"]],
        [["review.note", "notContains", "hello"]],
      ],
      bare: [[bare], [`!${bare}`]],
      there: customer("contains", "hello"),
      comes: [false, "throws"],
    });
  });

  it("leaves what reads past a skipped step or an answer that never came without ?. a formula, as it fails there and no rule does", () => {
    // Each beside the rule it looks like, and is once it reads with `?.`.
    const cases = [
      ['(skipped.note ?? "").trim() === ""', "skipped?.note", "empty"],
      ['(skipped.note ?? "").trim() !== ""', "skipped?.note", "filled"],
      ['skipped.note == "Acme"', "skipped?.note", "is"],
      ['skipped.note?.includes("Acme")', "skipped?.note", "contains"],
      ["skipped.total > 5", "skipped?.total", "over"],
      ["skipped.urgent", "skipped?.urgent", "yes"],
      ["(skipped.tags?.length ?? 0) > 0", "skipped?.tags", "filled"],
      ["skipped.team == review.team", "skipped?.team", "is"],
      [
        '(approve.payload.comment ?? "").trim() === ""',
        "approve.timedOut === false ? approve.payload?.comment : null",
        "empty",
      ],
    ] as const;
    const safe = cases.map(([text]) =>
      text
        .replace("skipped.", "skipped?.")
        .replace("approve.payload.", "approve.payload?.")
    );

    expect({
      bare: cases.map(([text]) => [rulesOf(text), ofNone(text)]),
      safe: safe.map((text) =>
        conditionIn(text, dataHere())?.rules.map(({ read, pair }) => {
          const asks = read ?? pair;
          return [asks?.item.expression, asks?.op];
        })
      ),
      comes: safe.map(ofNone),
    }).toStrictEqual({
      bare: cases.map(([text]) => [[text], "throws"]),
      safe: cases.map(([, read, op]) => [[read, op]]),
      // Missing is empty, and nothing else.
      comes: cases.map((each) => each[2] === "empty"),
    });
  });

  it("reads a comparison of what may be missing as a rule only where it says the same of null and undefined", () => {
    const held = [undefined, null, -5, -1, 0, 1, 5, 6];
    const total = "review.total";
    const fixed = [-5, 0, 5].flatMap((value) =>
      (["over", "atLeast", "under", "atMost", "is", "isNot"] as const).map(
        (op) => ({ op, value })
      )
    );
    const symbols: Partial<Record<RuleOp, string>> = {
      over: ">",
      atLeast: ">=",
      under: "<",
      atMost: "<=",
      is: "==",
      isNot: "!=",
    };
    const item = dataHere().find(({ expression }) => expression === total);
    const alone = fixed.map(({ op, value }) => {
      const text = `${total} ${symbols[op] ?? ""} ${String(value)}`;
      const written = item && ruleOf(item, op, value).source;
      return {
        text,
        reads: conditionIn(text, dataHere())?.rules[0]?.read?.op === op,
        same: held.every(
          (each) => comesTo(text, each) === comesTo(written ?? "", each)
        ),
      };
    });
    const pairs = Object.values(symbols).flatMap((symbol) => [
      `state.seen ${symbol} ${total}`,
      `${total} ${symbol} state.seen`,
    ]);

    expect({
      // Read as the rule just where the two say the same.
      wrong: alone.filter(({ reads, same }) => reads !== same),
      custom: alone.flatMap(({ text, reads }) => (reads ? [] : [text])),
      // Data may be anything, so none says the same without a guard.
      pairs: pairs.map(rulesOf),
      both: ["===", "=="].map((is) =>
        rulesOf(`state.seen != null && state.seen ${is} ${total}`)
      ),
      // Of two that may be missing, one that is always there needs none.
      one: rulesOf("review.brief === review.note"),
    }).toStrictEqual({
      wrong: [],
      custom: [
        "review.total > -5",
        "review.total >= -5",
        "review.total >= 0",
        "review.total <= 0",
        "review.total < 5",
        "review.total <= 5",
      ],
      pairs: pairs.map((text) => [text]),
      both: [[["state.seen", "is", total]], [["state.seen", "is", total]]],
      one: [["review.brief", "is", "review.note"]],
    });
  });

  it("reads a comparison of data Grasp wrote its own way, and changes nothing of it", () => {
    const texts = [
      "review.brief === args.customer",
      "(args.customer) !== review.brief",
      "review.urgent && review.total != null && state.seen != null && review.total > state.seen && args.customer == 'Acme'",
    ];

    expect(
      texts.map((text) => {
        const condition = conditionIn(text, dataHere());
        return {
          asked: asked(text),
          back: condition && conditionText(condition),
        };
      })
    ).toStrictEqual([
      {
        asked: {
          join: "all",
          rules: [["review.brief", "is", "args.customer"]],
        },
        back: texts[0],
      },
      {
        asked: {
          join: "all",
          rules: [["args.customer", "isNot", "review.brief"]],
        },
        back: texts[1],
      },
      {
        asked: {
          join: "all",
          rules: [
            ["review.urgent", "yes", undefined],
            ["review.total", "over", "state.seen"],
            ["args.customer", "is", "Acme"],
          ],
        },
        back: "review.urgent && (review.total != null && state.seen != null && review.total > state.seen) && args.customer == 'Acme'",
      },
    ]);
  });

  it("leaves a comparison no rule says a formula: sums, defaults, other kinds, data it can't name", () => {
    const texts = [
      "review.total > state.seen * 2",
      "review.total > (state.seen ?? 0)",
      "review.brief == review.total",
      "review.brief == review.brief",
      "review.brief == args.nobody",
    ];

    expect(texts.map((text) => asked(text)?.rules)).toStrictEqual(
      texts.map((text) => [text])
    );
  });

  it("keeps what no rule says to the letter, and what it means beside another rule", () => {
    const own = "review.urgent || review.tags.some((tag) => tag === 'vip')";
    const text = `review.total > 5 && (${own})`;
    const condition = conditionIn(text, dataHere());

    expect({
      rules: asked(text)?.rules,
      back: condition && conditionText(condition),
      broken: conditionIn("review.urgent ==", dataHere()),
    }).toStrictEqual({
      rules: [["review.total", "over", 5], own],
      back: text,
      broken: undefined,
    });
  });

  it("keeps a condition none of whose parts reads as a rule whole, also beside a rule added to it", () => {
    const text = 'args.customer.startsWith("VIP_") || args.customer.length > 6';
    const rules = conditionIn(text, dataHere())?.rules ?? [];

    expect({
      whole: asked(text),
      beside: conditionText({
        join: "all",
        rules: [...rules, { source: "review.urgent" }],
      }),
    }).toStrictEqual({
      whole: { join: "all", rules: [text] },
      beside: `(${text}) && review.urgent`,
    });
  });

  it("keeps a rule that ends in a comment whole beside another, which the comment never takes in", () => {
    const either =
      'args.customer.startsWith("x") || args.customer.endsWith("y")';
    const slashes =
      'args.customer.startsWith("http://") || args.customer.endsWith("//")';
    const texts = [
      `${either} // comment`,
      `${either} /* one */ // two /* three`,
      'args.customer.startsWith("x") // comment',
      'args.customer == "x" // a rule',
    ];

    expect({
      closed: texts.map(besideUrgent),
      // Each still asks for both, and is there to be changed again.
      comes: texts.map((text) => [
        comesTo(besideUrgent(text), "x"),
        comesTo(besideUrgent(text).replace("review.urgent", "true"), "x"),
        rulesOf(besideUrgent(text))?.length,
      ]),
      // What only looks like one takes nothing.
      others: [slashes, `${either} /* // */`].map(besideUrgent),
    }).toStrictEqual({
      closed: texts.map((text) => `(${text}\n) && review.urgent`),
      comes: texts.map(() => [false, true, 2]),
      others: [
        `(${slashes}) && review.urgent`,
        `(${either} /* // */) && review.urgent`,
      ],
    });
  });

  it("reads the branch added after an approval as the rule it is, in a draft the format passes", () => {
    const made = branchOnAnswer(
      JSON.stringify(draftWith([])),
      "approve",
      "Is it approved?"
    );
    const document = documentOf(made.source);
    const checked = checkWorkflow(document);
    const branch = stepRecordAt(document, made.pointer);
    const condition = isRecord(branch?.condition)
      ? String(branch.condition.$expr)
      : "";

    expect({
      after: made.pointer,
      problems: checked.ok ? [] : checked.problems,
      rule: asked(condition),
    }).toStrictEqual({
      after: "/steps/3",
      problems: [],
      rule: { join: "all", rules: [["approve", "approved", undefined]] },
    });
  });

  it("tells no reply from a refusal, as a branch is added or in one that is there, whose No stays what a refusal does", () => {
    const timed = JSON.stringify(draftWith([]));
    const three = branchOnAnswer(timed, "approve", "Approved?", "No reply?");
    const two = branchOnAnswer(timed, "approve", "Approved?");
    const filled = updateStep(two.source, two.pointer, {
      // oxlint-disable-next-line unicorn/no-thenable -- the if step's list
      then: [ask("send")],
      else: [
        ask("tell"),
        ask("log", { input: { was: { $expr: "tell.brief" } } }),
      ],
    });
    const parted = partNoReply(filled, "approve", "No reply?");
    const inner = stepRecordAt(parted.source, parted.pointer);
    const no: unknown[] = Array.isArray(inner?.else) ? inner.else : [];
    const checks = [three, parted].map(({ source }) =>
      checkWorkflow(documentOf(source))
    );

    expect({
      problems: checks.flatMap((each) => (each.ok ? [] : each.problems)),
      same:
        partNoReply(two.source, "approve", "No reply?").source === three.source,
      rule: inner?.condition,
      silent: inner?.then,
      declined: no.map((each) => isRecord(each) && each.id),
      offered: [timed, two.source, three.source, parted.source].map((source) =>
        mayPartNoReply(source, "approve")
      ),
      branched: followingSteps(parted.source, "approve").branched,
    }).toStrictEqual({
      problems: [],
      same: true,
      rule: { $expr: "approve.timedOut" },
      silent: [],
      declined: ["tell", "log"],
      offered: [false, true, false, false],
      branched: true,
    });
  });

  it("puts just the steps that follow an approval under Yes, in order, in a draft the format still passes; and an empty branch leaves them", () => {
    const source = JSON.stringify({
      ...draftWith([]),
      steps: [
        ...draftWith([]).steps.slice(0, 3),
        ask("draftIt", { input: { was: { $expr: "review.brief" } } }),
        ask("send", { input: { text: { $expr: "draftIt.brief" } } }),
      ],
    });
    const moved = documentOf(
      underYes(
        source,
        "approve",
        followingSteps(source, "approve").seen,
        "Is it approved?"
      ).source
    );
    const plain = branchOnAnswer(source, "approve", "Is it approved?");
    const late = underYes(
      plain.source,
      plain.id,
      followingSteps(plain.source, plain.id).seen,
      ""
    ).source;
    const checked = checkWorkflow(moved);

    expect({
      moved: shapeOf(moved),
      problems: checked.ok ? [] : checked.problems,
      plain: shapeOf(documentOf(plain.source)),
      late: late === sourceText(moved),
    }).toStrictEqual({
      moved: ["review", "skipped", "approve", ["draftIt", "send"]],
      problems: [],
      plain: ["review", "skipped", "approve", [], "draftIt", "send"],
      late: true,
    });
  });

  it("puts what follows a branch on an approval's yes at the end of that Yes, never the branch itself, and nothing once someone changed its rule", () => {
    const made = branchOnAnswer(
      JSON.stringify({
        ...draftWith([]),
        steps: [...draftWith([]).steps.slice(0, 3), ask("send")],
      }),
      "approve",
      "Is it approved?"
    );
    const filled = updateStep(made.source, made.pointer, {
      // oxlint-disable-next-line unicorn/no-thenable -- the if step's list
      then: [ask("pay")],
      else: [ask("tell")],
    });
    const { seen } = followingSteps(filled, "approve");
    const moved = underYes(filled, "approve", seen, "Unused");
    const checked = checkWorkflow(documentOf(moved.source));
    const otherRule = updateStep(filled, made.pointer, {
      condition: { $expr: "review.urgent || approve.approved" },
    });

    expect({
      into: moved.id === made.id,
      moved: shapeOf(documentOf(moved.source)),
      problems: checked.ok ? [] : checked.problems,
      refused: [seen, followingSteps(otherRule, "approve").seen].map((was) => {
        try {
          return underYes(otherRule, "approve", was, "").id;
        } catch (error) {
          return error instanceof StepEditError;
        }
      }),
    }).toStrictEqual({
      into: true,
      moved: ["review", "skipped", "approve", ["pay", "send"]],
      problems: [],
      refused: [true, true],
    });
  });

  it("says steps outside go on after an answer unless a branch on it ends the run, which a Try around it takes back only for a Stop it goes on from", () => {
    const approve = draftWith([]).steps.at(2);
    const ends = {
      id: "check",
      type: "if",
      condition: { $expr: "approve.approved" },
      // oxlint-disable-next-line unicorn/no-thenable -- the if step's list
      then: [],
      else: [
        { id: "stop", type: "raise", error: { code: "a.no", message: "No." } },
      ],
    };
    const finish = { id: "finish", type: "end" };
    const finishes = { ...ends, else: [finish] };
    const caughtRate = {
      ...tryOf([approve, ends], "try"),
      catch: { code: "connect.rate_limited", do: [] },
    };
    const caughtSame = {
      ...tryOf([approve, ends], "try"),
      catch: { code: "a.no", do: [] },
    };
    const caughtOuter = tryOf([caughtRate], "try");
    const goesOn = (outer: Record<string, unknown>) =>
      followingSteps(
        JSON.stringify({ ...draftWith([]), steps: [outer, ask("send")] }),
        "approve"
      ).goesOn;
    expect({
      plain: goesOn(loopOf([approve])),
      branched: goesOn(loopOf([approve, { ...ends, else: [] }])),
      ends: goesOn(loopOf([approve, ends])),
      caught: goesOn(tryOf([approve, ends], "try")),
      caughtSame: goesOn(caughtSame),
      caughtOtherCode: goesOn(caughtRate),
      caughtByOuter: goesOn(caughtOuter),
      uncaught: goesOn(tryOf([approve, ends], "catch")),
      finished: goesOn(tryOf([approve, finishes], "try")),
      finishedInLoop: goesOn(tryOf([loopOf([approve, finishes])], "try")),
      caughtToFinish: goesOn({
        ...tryOf([approve, ends], "try"),
        catch: { do: [finish] },
      }),
    }).toStrictEqual({
      plain: true,
      branched: true,
      ends: false,
      caught: true,
      caughtSame: true,
      caughtOtherCode: false,
      caughtByOuter: true,
      uncaught: false,
      finished: false,
      finishedInLoop: false,
      caughtToFinish: false,
    });
  });

  it("warns about writes unless every way past a repeat needs a yes", () => {
    const approve = { ...draftWith([]).steps[2] };
    const poll = {
      id: "poll",
      type: "repeat",
      do: [],
      until: { $expr: "approve.approved" },
    };
    const other = { ...poll, id: "other" };
    const condition = { $expr: "args.urgent" };
    const branch = { id: "choose", type: "if", condition };
    // The same repeat on both paths requires a yes even after they rejoin.
    const both = when("args.urgent", [poll], [other]);
    const cases = {
      yes: poll,
      timedYes: {
        ...poll,
        until: { $expr: "approve.timedOut === false && approve.approved" },
      },
      timeout: {
        ...poll,
        until: { $expr: "approve.approved || approve.timedOut" },
      },
      declined: { ...poll, until: { $expr: "!approve.approved" } },
      guarded: { ...poll, if: condition },
      // oxlint-disable-next-line unicorn/no-thenable -- the if step's list
      noElse: { ...branch, then: [poll] },
      emptyElse: when("args.urgent", [poll]),
      otherWay: when("args.urgent", [poll], [ask("other")]),
      both,
      guardedBranch: { ...both, if: condition },
      caught: tryOf([poll], "try"),
      bothTried: { ...tryOf([poll], "try"), catch: { do: [other] } },
      emptyList: loopOf([poll]),
      firstTurn: { ...poll, until: { $expr: "true" }, do: [other] },
    };
    const warnings = Object.entries(cases).flatMap(([name, step]) => {
      const source = JSON.stringify({
        ...draftWith([]),
        steps: [approve, step, writes("send")],
      });
      return followingSteps(source, "approve").unheld.map(
        (id) => `${name}: ${id}`
      );
    });
    expect(warnings).toStrictEqual([
      "timeout: send",
      "declined: send",
      "guarded: send",
      "noElse: send",
      "emptyElse: send",
      "otherWay: send",
      "guardedBranch: send",
      "caught: send",
      "emptyList: send",
    ]);
  });

  it("checks writes on the first turn against the starting cursor alone", () => {
    const steps = [
      draftWith([]).steps[2],
      {
        id: "poll",
        type: "repeat",
        initial: { send: true, done: false },
        do: [writes("send", { if: { $expr: "current.send" } })],
        until: { $expr: "current.done" },
        next: { send: { $expr: "approve.approved" }, done: true },
      },
    ];
    expect(
      followingSteps(JSON.stringify({ ...draftWith([]), steps }), "approve")
        .unheld
    ).toStrictEqual(["send"]);
  });

  it("tells the actions no answer holds back from those one does, also by a rule it can't read", () => {
    const approve = { ...draftWith([]).steps[2] };
    const stop = {
      id: "stop",
      type: "raise",
      error: { code: "a.no", message: "No." },
    };
    const finish = { id: "finish", type: "end" };
    const yes = "approve.timedOut === false && approve.approved";
    const reads = {
      id: "read",
      type: "value",
      value: { ok: { $expr: yes } },
    };
    const urgent = "args.urgent";
    const pay = writes("pay");
    const cases: Record<string, unknown[]> = {
      plain: [approve, pay],
      afterBranch: [approve, when(yes, [writes("mail")]), pay],
      beforeStop: [approve, pay, when("!approve.approved", [stop])],
      onlyLate: [approve, when("approve.timedOut", [stop]), pay],
      looped: [approve, loopOf([pay])],
      // The collection reads the answer only after the write has run.
      collectedAfter: [
        approve,
        {
          ...loopOf([
            { id: "price", type: "value", value: 5 },
            when("price > 0", [pay]),
          ]),
          collect: { $expr: yes },
        },
      ],
      repeatAfter: [
        approve,
        {
          id: "poll",
          type: "repeat",
          do: [pay],
          until: { $expr: yes },
          next: { $expr: yes },
          collect: { $expr: yes },
        },
      ],
      otherWay: [
        approve,
        when(
          urgent,
          [{ id: "poll", type: "repeat", do: [], until: { $expr: yes } }],
          [pay]
        ),
      ],
      askedInside: [
        {
          id: "poll",
          type: "repeat",
          do: [approve, writes("record")],
          until: { $expr: "approve.approved" },
        },
        pay,
      ],
      askedBefore: [
        approve,
        {
          id: "poll",
          type: "repeat",
          do: [writes("record")],
          until: { $expr: "approve.approved" },
        },
        pay,
      ],
      byState: [
        approve,
        {
          id: "poll",
          type: "repeat",
          do: [
            writes("record", {
              state: { seen: { $expr: "(state.seen ?? 0) + 1" } },
            }),
            when("state.seen > 1", [pay]),
          ],
          until: { $expr: yes },
        },
      ],
      byCursor: [
        approve,
        {
          id: "poll",
          type: "repeat",
          initial: { $expr: yes },
          do: [when("current", [pay])],
          until: { $expr: "true" },
        },
      ],
      byNext: [
        approve,
        {
          id: "poll",
          type: "repeat",
          next: { $expr: yes },
          do: [],
          until: { $expr: "current" },
          collect: { $expr: "current" },
        },
        when("poll.some(row => row)", [pay]),
      ],
      tried: [approve, tryOf([pay], "try")],
      caught: [tryOf([approve, when(yes, [], [stop])], "try"), pay],
      caughtAfter: [approve, tryOf([when(yes, [], [stop])], "try"), pay],
      caughtMatchingCode: [
        {
          ...tryOf([approve, when(yes, [], [stop])], "try"),
          catch: { code: "a.no", do: [] },
        },
        pay,
      ],
      caughtByOuter: [
        tryOf(
          [
            {
              ...tryOf([approve, when(yes, [], [stop])], "try"),
              catch: { code: "connect.rate_limited", do: [] },
            },
          ],
          "try"
        ),
        pay,
      ],
      onlyDeclined: [
        tryOf([approve, when("approve.approved === false", [finish])], "try"),
        pay,
      ],
      ownRule: [approve, when(urgent, [pay])],
      pastBranch: [when(urgent, [approve]), pay],
      commented: [
        approve,
        writes("pay", {
          args: { note: { $expr: "approve.payload?.comment" } },
        }),
      ],
      // Held back, or not surely loose: nothing is said of these.
      onYes: [approve, when(yes, [pay])],
      ownIf: [approve, writes("pay", { if: { $expr: yes } })],
      onYesInLoop: [approve, loopOf([when(yes, [pay])])],
      stopped: [approve, when(yes, [], [stop]), pay],
      finishedInTry: [tryOf([approve, when(yes, [], [finish])], "try"), pay],
      finishedAfterInTry: [
        approve,
        tryOf([when(yes, [], [finish])], "try"),
        pay,
      ],
      otherCatchCode: [
        {
          ...tryOf([approve, when(yes, [], [stop])], "try"),
          catch: { code: "connect.rate_limited", do: [] },
        },
        pay,
      ],
      otherCatchCodeAfter: [
        approve,
        {
          ...tryOf([when(yes, [], [stop])], "try"),
          catch: { code: "connect.rate_limited", do: [] },
        },
        pay,
      ],
      catchWithWhen: [
        {
          ...tryOf([approve, when(yes, [], [stop])], "try"),
          catch: { when: { $expr: "error.code === 'a.no'" }, do: [] },
        },
        pay,
      ],
      catchWithWhenAfter: [
        approve,
        {
          ...tryOf([when(yes, [], [stop])], "try"),
          catch: { when: { $expr: "error.code === 'a.no'" }, do: [] },
        },
        pay,
      ],
      stoppedOtherwise: [approve, when("!approve.approved", [stop]), pay],
      stoppedInLoop: [approve, loopOf([when(yes, [], [stop])]), pay],
      byAnotherStep: [approve, reads, when("read.ok", [pay])],
      byList: [
        approve,
        { ...loopOf([]), collect: { ok: { $expr: yes } } },
        when("each.some(row => row.ok)", [pay]),
      ],
      byComment: [approve, when("approve.payload.comment === 'ok'", [pay])],
      opposite: [
        when(urgent, [approve]),
        { ...when("!args.urgent", [pay]), id: "other" },
      ],
      recorded: [approve, writes("pay", { args: { ok: { $expr: yes } } })],
      reading: [approve, writes("pay", { action: "read" })],
    };

    expect(
      Object.entries(cases).flatMap(([name, steps]) =>
        followingSteps(
          JSON.stringify({ ...draftWith([]), steps }),
          "approve"
        ).unheld.map((id) => `${name}: ${id}`)
      )
    ).toStrictEqual([
      "plain: pay",
      "afterBranch: pay",
      "beforeStop: pay",
      "onlyLate: pay",
      "looped: pay",
      "collectedAfter: pay",
      "repeatAfter: pay",
      "otherWay: pay",
      "askedInside: record",
      "askedBefore: record",
      "byState: record",
      "tried: pay",
      "caught: pay",
      "caughtAfter: pay",
      "caughtMatchingCode: pay",
      "caughtByOuter: pay",
      "onlyDeclined: pay",
      "ownRule: pay",
      "pastBranch: pay",
      "commented: pay",
    ]);
    // Step panel agrees with runtime when Try follows the approval too.
    expect({
      caughtAfterPayRuled: followingSteps(
        JSON.stringify({ ...draftWith([]), steps: cases.caughtAfter }),
        "approve"
      ).steps.find(({ id }) => id === "pay")?.ruled,
      finishedAfterPayRuled: followingSteps(
        JSON.stringify({ ...draftWith([]), steps: cases.finishedAfterInTry }),
        "approve"
      ).steps.find(({ id }) => id === "pay")?.ruled,
    }).toStrictEqual({
      caughtAfterPayRuled: false,
      finishedAfterPayRuled: true,
    });
  });

  it("moves nothing its builder didn't see, under no condition they didn't, nor what something outside reads", () => {
    const steps = [...draftWith([]).steps.slice(0, 3), ask("send")];
    const source = JSON.stringify({ ...draftWith([]), steps });
    const read = JSON.stringify({
      ...draftWith([]),
      steps,
      returns: { kind: "string" },
      result: { $expr: "send.brief" },
    });
    const { seen } = followingSteps(source, "approve");
    const branch = branchOnAnswer(source, "approve", "Is it approved?");
    const shown = followingSteps(branch.source, branch.id).seen;
    // What someone else wrote meanwhile, on which the move is made again.
    const more = insertStep(source, { ...topSteps, index: 9 }, ask("more"));
    const otherRule = updateStep(branch.source, branch.pointer, {
      condition: { $expr: "review.urgent" },
    });
    const filled = updateStep(branch.source, branch.pointer, {
      // oxlint-disable-next-line unicorn/no-thenable -- the if step's list
      then: [ask("theirs")],
    });

    const refused = (
      [
        [more.source, "approve", seen],
        [read, "approve", seen],
        [otherRule, branch.id, shown],
        [filled, branch.id, shown],
      ] as const
    ).map(([text, id, was]) => {
      try {
        return underYes(text, id, was, "").id;
      } catch (error) {
        return error instanceof StepEditError;
      }
    });

    expect({
      readers: followingSteps(read, "approve").readers,
      refused,
      unchanged: underYes(branch.source, branch.id, shown, "").id,
    }).toStrictEqual({
      readers: ["/result"],
      refused: [true, true, true, true],
      unchanged: branch.id,
    });
  });

  it("puts data among words so the format passes it, and never runs what a person typed", () => {
    const data = dataHere();
    const values = data.filter(({ only }) => only !== "rule");
    // oxlint-disable-next-line no-template-curly-in-string -- typed words, which must stay words
    const around = "`${args.customer}` \\ costs $5";
    const written = values.map(({ token }) =>
      valueOfWords(`${around} {${token}}`, data)
    );

    expect({
      problems: problemsOf(
        written.map((value, index) =>
          ask(`w${String(index)}`, { input: { value } })
        )
      ),
      back: written.map((value) => wordsOf(value, data)),
      plain: valueOfWords(around, data),
    }).toStrictEqual({
      problems: [],
      back: values.map(({ token }) => `${around} {${token}}`),
      plain: around,
    });
  });

  it("leaves a name in braces that words held already as words", () => {
    const [item] = dataHere();
    const held = `Fill in {${item?.token ?? ""}}`;

    expect(valueOfWords(`${held} soon`, dataHere(), held)).toBe(`${held} soon`);
  });

  it("offers a loop's own details, and what the run started with, to the steps inside", () => {
    expect(
      stepDataAt(
        JSON.stringify(documentOf(JSON.stringify(draftWith([])))),
        "here"
      )
        .filter(({ source }) => ["item", "args"].includes(source.kind))
        .map(({ expression, kind }) => [expression, kind])
    ).toStrictEqual([
      ["args.customer", "string"],
      ['args["order number"]', "string"],
      ["args.lines", "array"],
      ["item.sku", "string"],
      ["item", "object"],
    ]);
  });
});
