import type {
  DiagramScope,
  DiagramTask,
} from "@grasp-os/shared/workflow-diagrams";
import { i18n } from "@lingui/core";
import { beforeAll, describe, expect, it } from "vite-plus/test";

import { loadExpressionParser } from "../expression-reads.ts";
import { emailReplyContract } from "../step-bindings.ts";
import { stepDeciders, stepSummaries } from "./step-summaries.ts";

// What a step's card says of it, from the draft: its own words, or what it
// reads as the steps it reads are called; nothing where that takes more
// than one short rule, and never an expression.

const task = (
  id: string,
  pointer: string,
  title: string | null = null,
  scopes: DiagramScope[] = []
): DiagramTask => ({
  id,
  pointer,
  kind: "call",
  label: title,
  detail: null,
  guarded: false,
  app: null,
  scopes,
});

const of = (steps: Record<string, unknown>[], tasks: DiagramTask[]) =>
  Object.fromEntries(
    stepSummaries(
      JSON.stringify({
        args: {
          kind: "object",
          fields: {
            customerName: { kind: "string" },
            vip: { kind: "boolean" },
            myLimit: { kind: "number" },
            due: { kind: "timestamp" },
          },
        },
        bindings: { events: { replies: { contract: emailReplyContract } } },
        steps,
      }),
      { tasks }
    ).summaries
  );

const expr = ($expr: string) => ({ $expr });

/** A rule of a choice in the draft, its path called by its ID. */
const rule = (id: string, condition: string, no: unknown[]) => ({
  id,
  type: "if",
  case: id,
  condition: expr(condition),
  // oxlint-disable-next-line unicorn/no-thenable -- the if step's list
  then: [],
  else: no,
});

/** That rule as core draws it. */
const drawnRule = (
  id: string,
  pointer: string,
  no: DiagramTask[]
): DiagramTask => ({
  ...task(id, pointer, null, [
    { kind: "then", name: id, guarded: false, tasks: [] },
    { kind: "else", name: null, guarded: false, tasks: no },
  ]),
  kind: "if",
});

/** A step that asks an AI for the numbers `fields`. */
const reads = (id: string, title: string, fields: string[]) => ({
  id,
  type: "generate",
  title,
  instructions: "Read it.",
  returns: {
    kind: "object",
    fields: Object.fromEntries(
      fields.map((name) => [name, { kind: "number" }])
    ),
  },
});

/** What the steps of a choice of these rules say, its paths `path0` and on. */
const choiceSays = (conditions: readonly string[]) => {
  let steps: unknown[] = [];
  let tasks: DiagramTask[] = [];
  for (const [index, condition] of [...conditions.entries()].toReversed()) {
    const id = `path${String(index)}`;
    steps = [rule(id, condition, steps)];
    tasks = [drawnRule(id, `/steps/0${"/else/0".repeat(index)}`, tasks)];
  }
  const source = JSON.stringify({
    args: {
      kind: "object",
      fields: {
        days: { kind: "number" },
        total: { kind: "number" },
        note: { kind: "string" },
        spare: { kind: "number", nullable: true },
      },
    },
    steps,
  });
  return stepSummaries(source, { tasks });
};

/** What each rule of a choice says, in its order. */
const rulesSay = (...conditions: string[]) => [
  ...choiceSays(conditions).summaries.values(),
];

describe("what a step's card says of it", () => {
  beforeAll(async () => {
    await loadExpressionParser();
  });

  it("says what an AI or a person is asked, why it stops, what is looked up and that a reply is waited for, on one line", () => {
    expect(
      of(
        [
          {
            id: "triage",
            type: "generate",
            instructions: "Read the message.\n  Flag urgent ones.",
          },
          { id: "ask", type: "decide", prompt: "Ready to send?" },
          {
            id: "find",
            type: "call",
            brain: "brain",
            action: "recall",
            args: { question: expr("args.customerName") },
          },
          { id: "reply", type: "waitForEvent", events: "replies" },
          { id: "halt", type: "raise", error: { message: "No order found." } },
        ],
        ["triage", "ask", "find", "reply", "halt"].map((id, index) =>
          task(id, `/steps/${String(index)}`)
        )
      )
    ).toStrictEqual({
      triage: "Read the message. Flag urgent ones.",
      ask: "Ready to send?",
      find: "Customer name",
      halt: "No order found.",
      reply: "Until someone replies",
    });
  });

  it("says who decides by role and for how long, and nothing where the draft alone doesn't name everyone", () => {
    const asks = {
      admins: { recipients: ["role:admin"], timeout: "1 day" },
      several: {
        recipients: ["role:builder", "role:admin"],
        timeout: "2 weeks",
      },
      untimed: { recipients: ["role:user"] },
      person: { recipients: ["role:admin", "person:u_eva"], timeout: "1 day" },
      team: { recipients: ["team:t_fin"], timeout: "1 day" },
      unknown: { recipients: ["role:owner"], timeout: "1 day" },
      formula: { recipients: expr("[args.approver]"), timeout: "1 day" },
      nobody: { recipients: [], timeout: "1 day" },
    };
    const steps: unknown[] = Object.entries(asks).map(([id, ask]) => ({
      id,
      type: "decide",
      prompt: "Go?",
      ...ask,
    }));
    const halt = { id: "halt", type: "raise", error: { code: "a.b" } };
    const late = { id: "late", type: "decide", recipients: ["role:admin"] };

    expect(
      Object.fromEntries(
        stepDeciders(JSON.stringify({ steps: [...steps, halt, late] }), i18n)
      )
    ).toStrictEqual({
      admins: "Admins · 1 day",
      several: "Admins and Builders · 2 weeks",
      untimed: "Users",
    });
    expect([...stepDeciders("{", i18n)]).toStrictEqual([]);
  });

  it("says which date a wait lasts until, and to choose one where it has none, leaving a time and a formula to the card", () => {
    const waits = [
      { until: expr("args.due") },
      { until: expr("triage.due") },
      { until: expr("") },
      { until: expr("args.due + 1000") },
      { for: "1 day" },
    ];
    expect(
      of(
        [
          {
            id: "triage",
            type: "generate",
            title: "Review the request",
            instructions: "Read it.",
            returns: { kind: "object", fields: { due: { kind: "timestamp" } } },
          },
          ...waits.map((wait, index) => ({
            id: `wait${String(index)}`,
            type: "wait",
            ...wait,
          })),
        ],
        waits.map((_wait, index) =>
          task(`wait${String(index)}`, `/steps/${String(index + 1)}`)
        )
      )
    ).toStrictEqual({
      wait0: "Until Due",
      wait1: "Until Review the request · Due",
      wait2: "Choose a date",
    });
  });

  it("says what a step prepares by name, and that one with nothing in it waits for that", () => {
    expect(
      of(
        [
          {
            id: "prices",
            type: "value",
            value: { totalWithTax: expr("args.total * 1.21"), note: "Hi" },
          },
          { id: "empty", type: "value", value: {} },
        ],
        [task("prices", "/steps/0"), task("empty", "/steps/1")]
      )
    ).toStrictEqual({
      prices: "Total with tax and Note",
      empty: "Add what to prepare",
    });
  });

  it("says a step never runs in place of what it does, once what is before it always stops the run", () => {
    expect(
      of(
        [
          {
            id: "halt",
            type: "raise",
            title: "No budget",
            error: { message: "Over budget." },
          },
          { id: "ask", type: "decide", prompt: "Ready to send?" },
        ],
        [task("halt", "/steps/0"), task("ask", "/steps/1")]
      )
    ).toStrictEqual({
      halt: "Over budget.",
      ask: "Never runs after “No budget”",
    });
  });

  it("names the stopping rule from the completed turn", () => {
    expect(
      of(
        [
          {
            id: "poll",
            type: "repeat",
            do: [{ id: "job", type: "value", value: { done: true } }],
            until: expr("job.done"),
          },
          { id: "once", type: "repeat", do: [], until: expr("true") },
        ],
        [task("poll", "/steps/0"), task("once", "/steps/1")]
      )
    ).toStrictEqual({ poll: "Until Done", once: "Runs once" });
  });

  it("says what a branch and a loop read, by the names of the steps they read, and nothing for more than one rule", () => {
    const conditions = [
      "triage.urgent",
      "triage.urgent == true",
      "triage.score >= 1250.004",
      'triage.kind === "refund"',
      "!triage.urgent",
      "triage.urgent && args.vip",
      "unknown.field",
      // Data beside other data, either way round.
      "triage.score > args.myLimit",
      "args.myLimit <= triage.score",
    ];
    const inner = conditions.map((condition, index) => ({
      id: `if${String(index)}`,
      type: "if",
      condition: expr(condition),
    }));
    expect(
      of(
        [
          {
            id: "triage",
            type: "generate",
            title: "Review the request",
            instructions: "Read it.",
            returns: {
              kind: "object",
              fields: {
                urgent: { kind: "boolean" },
                score: { kind: "number" },
                kind: { kind: "string" },
                lines: { kind: "array", item: { kind: "string" } },
              },
            },
          },
          {
            id: "each",
            type: "forEach",
            items: expr("triage.lines"),
            do: inner,
          },
        ],
        [
          task("triage", "/steps/0", "Review the request"),
          task("each", "/steps/1", null, [
            {
              kind: "each",
              name: "item",
              guarded: false,
              tasks: inner.map(({ id }, index) =>
                task(id, `/steps/1/do/${String(index)}`)
              ),
            },
          ]),
        ]
      )
    ).toStrictEqual({
      triage: "Read it.",
      each: "Review the request · Lines",
      if0: "Urgent",
      if1: "Urgent",
      if2: "Score ≥ 1,250.004",
      if3: "Kind is refund",
      if4: "Urgent is no",
      if7: "Score > My limit",
      if8: "My limit ≤ Score",
    });
  });

  it("names the step a rule's data comes from only where other data it may ask about has that name too", () => {
    const conditions = [
      "invoice.total > 500",
      "invoice.tax > 5",
      "invoice.total > order.total",
      // The run's own has no step to name.
      "invoice.myLimit > args.myLimit",
    ];
    const steps = [
      reads("invoice", "Read the invoice", ["total", "tax", "myLimit"]),
      { id: "early", type: "if", condition: expr("invoice.total > 500") },
      reads("order", "Read the order", ["total"]),
      ...conditions.map((condition, index) => ({
        id: `if${String(index)}`,
        type: "if",
        condition: expr(condition),
      })),
    ];
    const { early, if0, if1, if2, if3 } = of(
      steps,
      steps.map(({ id }, index) => task(id, `/steps/${String(index)}`))
    );

    expect({ early, if0, if1, if2, if3 }).toStrictEqual({
      // The order isn't read yet where this one stands.
      early: "Total > 500",
      if0: "Read the invoice · Total > 500",
      if1: "Tax > 5",
      if2: "Read the invoice · Total > Read the order · Total",
      if3: "Read the invoice · My limit > My limit",
    });
  });

  it("says what a step still as it was added needs, or does as it stands, and only of what its own text proves", () => {
    const steps = [
      { id: "ai", type: "generate", instructions: " " },
      { id: "find", type: "call", brain: "brain", args: { question: "" } },
      { id: "write", type: "call", teammate: "ada", args: {} },
      { id: "reply", type: "call", teammate: "ada", args: { task: "Reply" } },
      { id: "ask", type: "decide", prompt: "" },
      { id: "yes", type: "if", condition: expr("true") },
      { id: "no", type: "if", condition: expr("false") },
      { id: "loop", type: "forEach", items: expr("[]") },
      // Worked out as it runs: nothing is known of these.
      { id: "aiLater", type: "generate", instructions: expr("lookup.text") },
      { id: "ifLater", type: "if", condition: expr("lookup.ok && true") },
      { id: "loopLater", type: "forEach", items: expr("lookup.rows ?? []") },
    ];
    expect(
      of(
        steps,
        steps.map(({ id }, index) => task(id, `/steps/${String(index)}`))
      )
    ).toStrictEqual({
      ai: "Add instructions",
      find: "Add a search question",
      write: "Add what to write",
      reply: "Reply",
      ask: "Add a question",
      yes: "Always takes Yes",
      no: "Always takes No",
      loop: "Choose a list",
    });
  });

  it("says nothing of a step the draft no longer has where the drawing has it, nor of a draft that doesn't read", () => {
    const tasks = [task("old", "/steps/0")];
    expect(
      of([{ id: "new", type: "decide", prompt: "Go?" }], tasks)
    ).toStrictEqual({});
    expect(stepSummaries("not a workflow", { tasks }).summaries.size).toBe(0);
  });

  it("says each rule of a choice, in words where it has them, and that there is one where it has none", () => {
    const [first, always] = ["args.days <= 30", "Always takes this path"];

    expect({
      words: rulesSay(first, "args.total <= 45"),
      more: rulesSay(first, "args.days <= 45 && args.total > 5"),
      either: rulesSay(first, "args.days <= 45 || args.total > 5"),
      said: rulesSay('args.note.includes("late")', 'args.note !== ""'),
      unread: rulesSay(first, "args.note.length > 5 * args.days"),
      none: rulesSay(first, "true"),
    }).toStrictEqual({
      words: ["Days ≤ 30", "Total ≤ 45"],
      more: ["Days ≤ 30", "All 2 rules"],
      either: ["Days ≤ 30", "Any of 2 rules"],
      said: ["Note contains late", "Note is filled in"],
      unread: ["Days ≤ 30", "1 rule"],
      none: ["Days ≤ 30", always],
    });
  });

  it.each([
    [["days <= 45", "days <= 30"], "≤ 30 never runs after ≤ 45"],
    [["days <= 30", "days < 30"], "< 30 never runs after ≤ 30"],
    [["days < 30", "days < 30"], "< 30 never runs after < 30"],
    [["days >= 10", "days > 10"], "> 10 never runs after ≥ 10"],
    [["days <= 45", "days == 45"], "= 45 never runs after ≤ 45"],
    // Past another path, and the first of two that do.
    [["days <= 45", "total > 1", "days < 9"], "< 9 never runs after ≤ 45"],
    // One that may be missing, where both ask first whether it is there.
    [
      [
        "spare != null && args.spare <= 45",
        "spare != null && args.spare <= 30",
      ],
      "≤ 30 never runs after ≤ 45",
    ],
  ])(
    "says of a path that one before it takes all its runs: %j",
    (rules, says) => {
      const { summaries, covered } = choiceSays(
        rules.map((each) => `args.${each}`)
      );
      const last = `path${String(rules.length - 1)}`;

      expect({
        says: summaries.get(last),
        covered: [...covered],
      }).toStrictEqual({ says, covered: [last] });
    }
  );

  it.each([
    [["days <= 30", "days <= 45"]],
    [["days < 30", "days <= 30"]],
    [["days < 45", "days == 45"]],
    [["days <= 45", "days >= 10"]],
    [["total <= 45", "days <= 30"]],
    [["days <= 45 && args.total > 5", "days <= 30"]],
    [["days <= 45 || args.total > 5", "days <= 30"]],
    [["days <= 45", "days <= 30 || args.total > 5"]],
    [["days <= args.total", "days <= 30"]],
    [["days <= 45", "days <= args.total"]],
    [["days * 2 <= 45", "days <= 30"]],
    // `null <= 30` holds, which the first leaves out.
    [["spare != null && args.spare <= 45", "spare <= 30"]],
  ])("says no such thing where it isn't certain: %j", (rules) => {
    const { summaries, covered } = choiceSays(
      rules.map((each) => `args.${each}`)
    );

    expect([...summaries.values()].join(" ")).not.toContain("never runs");
    expect(covered.size).toBe(0);
  });

  it("quotes the first short text an outcome of a choice gives back that its name doesn't say, and nothing of a step that ends the run elsewhere", () => {
    const outcome = (result: unknown) => {
      const finish = { id: "done", type: "end", title: "Approve", result };
      const steps = [
        {
          id: "choose",
          type: "if",
          case: "Small",
          condition: expr("true"),
          // oxlint-disable-next-line unicorn/no-thenable -- the if step's list
          then: [finish],
        },
        { ...finish, id: "last" },
      ];
      const end = (id: string, pointer: string) => ({
        ...task(id, pointer, "Approve"),
        kind: "end",
      });
      const said = of(steps, [
        {
          ...task("choose", "/steps/0", null, [
            {
              kind: "then",
              name: "Small",
              guarded: false,
              tasks: [end("done", "/steps/0/then/0")],
            },
          ]),
          kind: "if",
        },
        end("last", "/steps/1"),
      ]);
      return [said.done, said.last];
    };

    expect([
      outcome({
        outcome: "Approve",
        days: expr("args.total"),
        next: "Send it",
      }),
      outcome("Send it"),
      outcome({ note: "word ".repeat(20), days: expr("args.total") }),
    ]).toStrictEqual([
      ["“Send it”", undefined],
      ["“Send it”", undefined],
      [undefined, undefined],
    ]);
  });
});
