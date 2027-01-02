/* oxlint-disable no-template-curly-in-string -- expressions are JavaScript source, template literals among them */

import { checkWorkflow } from "@grasp-os/workflow-schema/check";
import {
  expressionTypeRequest,
  brainEntityType,
  brainMemoryType,
  brainTypes,
  caughtErrorType,
  decisionType,
  eventWaitType,
  filesTypes,
  runFileType,
} from "@grasp-os/workflow-schema/expression-scope";
import { workflowSchemaUrl } from "@grasp-os/workflow-schema/format";
import { beforeAll, describe, expect, it } from "vite-plus/test";

import { baselineKitTypes } from "../build-harness.ts";
import { tsrsWasmModule } from "../tsrs-wasm/wasm.ts";
import { expressionTypeCheck, sdkValueTypes } from "./expression-types.ts";
import type {
  ExpressionScopeTypes,
  TypedExpression,
} from "./expression-types.ts";
import {
  kitTypesOf,
  serverTarget,
  typeCheck,
  typeCheckRequest,
} from "./type-check.ts";

// The check is pure (in memory) on both sides of the checker's isolate,
// so tested on its own: the request it builds, run by tsrs as the
// isolate runs it (checker.ts), with nothing of the kit, and its
// diagnostics read back.
const tsrs = await tsrsWasmModule();

const scope: ExpressionScopeTypes = {
  args: "{ lines: { amount: number; tags: string[] }[]; customer: string }",
  steps: {
    extract: "{ statements: { id: string; total: number }[] }",
    sendMail: "{ sent: boolean }",
  },
  params: "{ limit: number }",
  run: "{ id: string }",
};

/** `expressions` checked against `types`, as core and the checker check them. */
const typed = (
  types: ExpressionScopeTypes,
  expressions: Record<string, TypedExpression>
) => {
  const { request, checked } = expressionTypeCheck(types, expressions);
  return checked(
    request === undefined
      ? []
      : typeCheck(tsrs, kitTypesOf({}, {}), request).diagnostics
  );
};

const check = (expressions: Record<string, TypedExpression>) =>
  typed(scope, expressions);

/** Each expression's problems, by code, line and column. */
const placesOf = (
  expressions: Readonly<
    Record<string, { code: string; line: number; column: number }[]>
  >
) =>
  Object.fromEntries(
    Object.entries(expressions).map(([name, errors]) => [
      name,
      errors.map(({ code, line, column }) => ({ code, line, column })),
    ])
  );

describe("type-checking a workflow's expressions", () => {
  it.each([
    { type: "forEach", items: { $expr: "[1, 2]" }, root: "item" },
    { type: "repeat", until: { $expr: "true" }, root: "current" },
  ])(
    "checks collected fields in callbacks and requires a guard for a skipped $type",
    ({ root, ...loop }) => {
      const checked = checkWorkflow({
        $schema: workflowSchemaUrl,
        steps: [
          {
            id: "invoices",
            ...loop,
            if: { $expr: "true" },
            do: [],
            collect: { total: { $expr: root } },
          },
          {
            id: "report",
            type: "value",
            value: {
              valid: { $expr: "invoices?.map((x) => x.total)" },
              typo: { $expr: "invoices?.map((x) => x.amount)" },
              skipped: { $expr: "invoices.length" },
            },
          },
        ],
      });
      if (!checked.ok) {
        throw new Error(JSON.stringify(checked.problems));
      }
      const request = expressionTypeRequest(checked.workflow, () => {});
      const { expressions } = typed(request.scope, request.expressions);
      expect(expressions["/steps/1/value/valid"]).toStrictEqual([]);
      expect(expressions["/steps/1/value/typo"]).toMatchObject([
        { code: "TS2339" },
      ]);
      expect(expressions["/steps/1/value/skipped"]).toMatchObject([
        { code: "TS18047" },
      ]);
    }
  );

  it("narrows a cursor or a decision only after the stopping rule", () => {
    const checked = checkWorkflow({
      $schema: workflowSchemaUrl,
      bindings: {
        model: { contract: "summary" },
        decisions: { approvers: { contract: "grasp.approvals@1" } },
      },
      steps: [
        {
          id: "pages",
          type: "repeat",
          do: [
            {
              id: "page",
              type: "generate",
              instructions: "Get the next page.",
              input: {},
              returns: {
                kind: "object",
                fields: {
                  next: {
                    kind: "object",
                    nullable: true,
                    fields: { token: { kind: "string" } },
                  },
                },
              },
            },
          ],
          until: { $expr: "!page.next" },
          next: { $expr: "page.next.token" },
          collect: { $expr: "page.next.token" },
        },
        {
          id: "poll",
          type: "repeat",
          do: [
            {
              id: "ask",
              type: "decide",
              decision: "approvers",
              recipients: ["person:ada"],
              prompt: "Continue?",
              input: {},
            },
          ],
          until: { $expr: "ask.timedOut" },
          next: { $expr: "ask.payload" },
          collect: { $expr: "ask.payload" },
        },
      ],
    });
    if (!checked.ok) {
      throw new Error(JSON.stringify(checked.problems));
    }
    const request = expressionTypeRequest(checked.workflow, () => {});
    const { expressions } = typed(request.scope, request.expressions);
    expect(expressions["/steps/0/next"]).toStrictEqual([]);
    expect(expressions["/steps/1/next"]).toStrictEqual([]);
    expect(expressions["/steps/0/collect"]).toMatchObject([
      { code: "TS18047" },
    ]);
    expect(expressions["/steps/1/collect"]).toMatchObject([{ code: "TS2339" }]);
  });

  it("checks each expression under every guard around it that passes the subset, however many expressions share them", () => {
    const guards = [
      "extract !== undefined",
      "sendMail !== undefined",
      // Not in the subset: its own expression reports it, and nothing
      // stands under it.
      "args.lines.push(1)",
      // In the subset, but no field: its own expression reports it.
      "args.missing",
    ];
    const { expressions } = typed(
      {
        ...scope,
        steps: {
          extract:
            "{ statements: { id: string; total: number }[] } | undefined",
          sendMail: "{ sent: boolean } | undefined",
        },
      },
      {
        both: {
          source: "extract.statements.length > 0 && sendMail.sent",
          guards,
        },
        again: { source: "sendMail.sent", guards },
        dropped: { source: "sendMail.sent", guards: ["args.lines.push(1)"] },
        wrong: { source: "extract.statements.length + args.missing", guards },
      }
    );
    expect(placesOf(expressions)).toStrictEqual({
      both: [],
      again: [],
      dropped: [{ code: "TS18048", line: 1, column: 1 }],
      wrong: [{ code: "TS2339", line: 1, column: 34 }],
    });
  });

  it("infers the value returned by each built-in and list or text operation", () => {
    const sources = [
      'String(args.lines.length).padStart(4, "0").padEnd(6).replace("0", "1").replaceAll("1", "2").lastIndexOf("1").toFixed(0)',
      'args.lines.flatMap((line, index) => line.tags.slice(index)).toSorted().toReversed().lastIndexOf("x").toFixed()',
      "args.lines.map(line => line.tags).flat().map(tag => tag.trim())",
      "args.lines.toSorted((a, b) => a.amount - b.amount).reduce((sum, line, index) => sum + line.amount * index, 0).toFixed(2)",
      "Math.max(Math.min(Math.abs(-1), Math.trunc(3.2)), Math.ceil(2), Math.floor(3), Math.round(Number(args.customer))).toFixed()",
      "Object.keys(args).map(key => key.trim())",
      "Object.values({ count: 2 }).map(value => value.toFixed())",
      'Object.entries({ name: "x" }).map(entry => entry[0].trim())',
      "Array.isArray(args.lines) && Boolean(args.customer)",
      "Date.parse(args.customer).toFixed() + Date.UTC(2026, 1, 2, 3, 4, 5, 6).toFixed()",
    ];
    const checks = Object.fromEntries(
      sources.map((source) => [source, { source }])
    );
    const { request } = expressionTypeCheck(scope, checks);
    if (request === undefined) {
      throw new Error("No expressions to check.");
    }
    // Check both the plain and method-read forms before diagnostics are filtered.
    expect(
      typeCheck(tsrs, kitTypesOf({}, {}), request).diagnostics
    ).toStrictEqual([]);
    expect(check(checks).expressions).toStrictEqual(
      Object.fromEntries(sources.map((source) => [source, []]))
    );
  });

  it("keeps element and accumulator types on readonly workflow lists", () => {
    const { expressions } = typed(
      {
        ...scope,
        args: "{ groups: ReadonlyArray<readonly number[]>; amounts: readonly number[] }",
      },
      {
        sorted: {
          source:
            "args.amounts.toSorted((a, b) => a - b).toReversed().map(n => n.toFixed())",
        },
        flattened: { source: "args.groups.flat().map(n => n.toFixed())" },
        mapped: {
          source:
            "args.groups.flatMap(group => group).lastIndexOf(1).toFixed()",
        },
        total: {
          source:
            "args.amounts.reduce((sum, n, i, all) => sum + n / all.length, 0).toFixed()",
        },
        last: { source: "args.amounts.lastIndexOf(3).toFixed()" },
      }
    );
    expect(expressions).toStrictEqual({
      sorted: [],
      flattened: [],
      mapped: [],
      total: [],
      last: [],
    });
  });

  it("refuses uncalled methods, invalid comparators and wrong result types", () => {
    const { expressions } = check({
      text: { source: "args.customer.replace" },
      list: { source: "args.lines.toSorted" },
      global: { source: "Math.round" },
      comparison: {
        source: "args.lines.toSorted((a, b) => a.amount > b.amount)",
      },
      sum: {
        source: "args.lines.reduce((sum, line) => sum + line.amount, 0).trim()",
      },
      date: { source: "Date.parse(args.customer).trim()" },
    });
    expect(
      Object.fromEntries(
        Object.entries(expressions).map(([key, errors]) => [
          key,
          errors[0]?.code,
        ])
      )
    ).toStrictEqual({
      text: "expression.method",
      list: "expression.method",
      global: "expression.global",
      comparison: "TS2345",
      sum: "TS2339",
      date: "TS2339",
    });
  });

  it("passes what reads the values that are there", () => {
    expect(
      check({
        total: {
          source:
            "args.lines.map((line) => line.amount).filter((amount) => amount > params.limit)",
        },
        statement: {
          source: "extract.statements.find((s) => s.total > 0)?.id ?? run.id",
        },
        sent: { source: "sendMail.sent" },
        label: { source: "`${args.customer.trim()} (${args.lines.length})`" },
      })
    ).toStrictEqual({
      expressions: { total: [], statement: [], sent: [], label: [] },
      scope: [],
    });
  });

  it("finds a wrong reference, at its line and column in the expression", () => {
    const { expressions } = check({
      field: { source: "extract.statments" },
      step: { source: "args.customer +\n  args.lins" },
      // A line separator ends a line, as TypeScript counts them.
      separated: {
        source: `args.customer +${String.fromCodePoint(0x20_28)}  args.lins`,
      },
      callback: {
        source: "args.lines.some((line) => line.tag.includes('x'))",
      },
      method: { source: "args.customer.toFixed(2)" },
    });
    expect(
      Object.fromEntries(
        Object.entries(expressions).map(([name, errors]) => [
          name,
          errors.map(({ code, line, column }) => ({ code, line, column })),
        ])
      )
    ).toStrictEqual({
      field: [{ code: "TS2551", line: 1, column: 9 }],
      step: [{ code: "TS2551", line: 2, column: 8 }],
      separated: [{ code: "TS2551", line: 2, column: 8 }],
      callback: [{ code: "TS2551", line: 1, column: 32 }],
      method: [{ code: "TS2551", line: 1, column: 15 }],
    });
  });

  it("reads what JavaScript reads: comparisons, never a generic call", () => {
    const { expressions } = typed(
      { ...scope, args: "{ a: number; b: number; c: number; d: number }" },
      { pair: { source: "[args.a < args.b, args.c > (args.d)]" } }
    );
    expect(expressions.pair).toStrictEqual([]);
  });

  it("maps an error back past the parentheses it adds, to the source", () => {
    const { expressions } = check({
      sum: { source: "1 + -args.lines.length * args.custmer" },
      lines: { source: "args.customer\n  // a note\n  + !args.lnes" },
    });
    expect(
      Object.fromEntries(
        Object.entries(expressions).map(([name, errors]) => [
          name,
          errors.map(({ code, line, column }) => ({ code, line, column })),
        ])
      )
    ).toStrictEqual({
      sum: [{ code: "TS2551", line: 1, column: 31 }],
      lines: [{ code: "TS2551", line: 3, column: 11 }],
    });
  });

  it("can't be silenced from inside an expression", () => {
    const { expressions } = check({
      ignored: { source: "// @ts-ignore\nargs.custmer" },
      // An emoji is two UTF-16 units: the error stays at its column after it.
      emoji: { source: "/*\u{1F600}*/ args.custmer < 1" },
    });
    expect(
      Object.fromEntries(
        Object.entries(expressions).map(([name, errors]) => [
          name,
          errors.map(({ code, line, column }) => ({ code, line, column })),
        ])
      )
    ).toStrictEqual({
      ignored: [{ code: "TS2551", line: 2, column: 6 }],
      emoji: [{ code: "TS2551", line: 1, column: 13 }],
    });
  });

  it("reads a data field named like a method, but no method without a call", () => {
    const { expressions } = typed(
      {
        ...scope,
        args: "{ at: string; map: { join: number }; list: string[] }",
      },
      {
        field: { source: "args.at.trim() + args.map.join" },
        called: { source: "args.list.map((item) => item.at(0)).join(', ')" },
        method: { source: "args.list.map" },
        optional: { source: "[args.list?.join, args.at['trim']]" },
        inCallback: { source: "args.list.map((item) => item.trim)" },
      }
    );
    expect(
      Object.fromEntries(
        Object.entries(expressions).map(([name, errors]) => [
          name,
          errors.map(({ code, line, column }) => ({ code, line, column })),
        ])
      )
    ).toStrictEqual({
      field: [],
      called: [],
      method: [{ code: "expression.method", line: 1, column: 11 }],
      optional: [
        { code: "expression.method", line: 1, column: 13 },
        { code: "expression.method", line: 1, column: 27 },
      ],
      inCallback: [{ code: "expression.method", line: 1, column: 30 }],
    });
  });

  it("refuses a read that may be a method, by a union", () => {
    const { expressions } = typed(
      {
        ...scope,
        args: "{ un: string[] | { map: number }; list: string[] }",
      },
      {
        union: { source: "args.un.map" },
        notAllowed: { source: "args.list.push" },
      }
    );
    expect(
      Object.fromEntries(
        Object.entries(expressions).map(([name, errors]) => [
          name,
          errors.map(({ code, column, message }) => ({
            code,
            column,
            message,
          })),
        ])
      )
    ).toStrictEqual({
      union: [
        {
          code: "expression.method",
          column: 9,
          message: "`map` is a method, read without a call: it has no value.",
        },
      ],
      notAllowed: [
        {
          code: "expression.method",
          column: 11,
          message: "`push` is not one of the methods an expression can call.",
        },
      ],
    });
  });

  it("reads any field of a value typed `any`, one named like a method too", () => {
    const { expressions } = typed(
      {
        ...scope,
        steps: { ...scope.steps, loose: "any" },
        roots: { item: "any" },
      },
      {
        at: { source: "item.at" },
        computed: { source: "item['map']" },
        output: { source: "loose.slice" },
        field: { source: "loose.total" },
      }
    );
    expect(placesOf(expressions)).toStrictEqual({
      at: [],
      computed: [],
      output: [],
      field: [],
    });
  });

  it("refuses a method read once, not again at the reads of what holds it", () => {
    const { expressions } = typed(
      { ...scope, args: "{ s: string }" },
      {
        inArray: { source: "[args.s.trim][0]" },
        inObject: { source: "({ f: args.s.trim }).f" },
      }
    );
    expect(placesOf(expressions)).toStrictEqual({
      inArray: [{ code: "expression.method", line: 1, column: 9 }],
      inObject: [{ code: "expression.method", line: 1, column: 14 }],
    });
  });

  it("narrows a field by a check of it, as TypeScript does", () => {
    const { expressions } = typed(
      {
        ...scope,
        args: '{ note?: string; v: string | number; shape: { kind: "circle"; radius: number } | { kind: "square"; side: number }; maybe: { a: number } | null; s: string }',
      },
      {
        and: { source: "args.note && args.note.trim()" },
        typeofCheck: {
          source: "typeof args.v === 'string' ? args.v.trim() : ''",
        },
        discriminant: {
          source: "args.shape.kind === 'circle' ? args.shape.radius : 0",
        },
        nullCheck: { source: "args.maybe === null ? 0 : args.maybe.a" },
        undefinedCheck: {
          source: "args.note !== undefined ? args.note.trim() : ''",
        },
        notNarrowed: { source: "args.maybe.a" },
      }
    );
    expect(placesOf(expressions)).toStrictEqual({
      and: [],
      typeofCheck: [],
      discriminant: [],
      nullCheck: [],
      undefinedCheck: [],
      notNarrowed: [{ code: "TS18047", line: 1, column: 1 }],
    });
  });

  it("refuses a method read inside an optional chain, at its name", () => {
    const { expressions } = typed(
      {
        ...scope,
        args: "{ s?: string; maybe: { a: number } | null; list?: string[] }",
      },
      {
        chain: { source: "args.s?.trim.length" },
        deeper: { source: "args.maybe?.a.toFixed.length" },
        last: { source: "args.list?.join" },
        called: { source: "args.s?.trim().length ?? 0" },
      }
    );
    expect(placesOf(expressions)).toStrictEqual({
      chain: [{ code: "expression.method", line: 1, column: 9 }],
      deeper: [{ code: "expression.method", line: 1, column: 15 }],
      last: [{ code: "expression.method", line: 1, column: 12 }],
      called: [],
    });
  });

  it("checks the subset before the types, and splices nothing it refuses", () => {
    const { expressions, scope: scopeErrors } = check({
      global: { source: "globalThis.fetch(args.customer)" },
      escape: { source: "args.customer)\n;globalThis.x\n;(" },
      fine: { source: "args.customer" },
    });
    expect({
      global: expressions.global?.map(({ code }) => code),
      escape: expressions.escape?.map(({ code }) => code),
      fine: expressions.fine,
      scopeErrors,
    }).toStrictEqual({
      global: ["expression.global", "expression.method"],
      escape: ["expression.syntax"],
      fine: [],
      scopeErrors: [],
    });
  });

  it("reads a further root, such as a loop's item, by the type it is given", () => {
    const { expressions } = typed(
      { ...scope, roots: { item: "{ amount: number }" } },
      {
        fine: { source: "item.amount > params.limit" },
        wrong: { source: "item.amout" },
      }
    );
    expect({
      fine: expressions.fine,
      wrong: expressions.wrong?.map(({ code, column }) => ({ code, column })),
    }).toStrictEqual({ fine: [], wrong: [{ code: "TS2551", column: 6 }] });
  });

  it("reads a file, an amount, a schedule, an ID and any JSON by the SDK's value types", () => {
    const { expressions, scope: problems } = typed(
      {
        ...scope,
        args: '{ doc: FileValue; price: MoneyValue; when: ScheduleValue; row: Id<"rows">; custom: JsonValue }',
      },
      {
        fine: {
          source:
            "args.doc.id + args.price.currency + args.when.cron + args.row + args.price.minorUnits + JSON.stringify(args.custom)",
        },
        wrong: { source: "args.doc.name" },
      }
    );
    expect({
      problems,
      fine: expressions.fine,
      wrong: expressions.wrong?.map(({ code }) => code),
    }).toStrictEqual({ problems: [], fine: [], wrong: ["TS2339"] });
  });

  it("takes no root that is a default one again, or no plain identifier", () => {
    const refused = [
      "eval",
      "args",
      "item: unknown) => globalThis; ((x",
    ].filter((name) => {
      try {
        typed({ ...scope, roots: { [name]: "unknown" } }, {});
        return true;
      } catch {
        return false;
      }
    });
    expect(refused, "accepted as a root").toStrictEqual([]);
  });
});

// The SDK's types that the expressions' scope and module write as text
// (@grasp-os/workflow-schema's expression-scope.ts, `sdkValueTypes`),
// each held to the SDK's own declaration, as the generated module's
// check reads it (`@grasp-os/sdk/app` and `@grasp-os/sdk/workflow` in the
// release's kit): the same type exactly, so a copy that drifts, a
// `readonly` included, fails whichever side changed.

/** What the scope answers of each action: its promise's value. */
const answers = (
  texts: Readonly<Record<string, string>>,
  actions: string
): [string, [string, string]][] =>
  Object.entries(texts).map(([action, text]) => [
    `${actions}_${action.replaceAll(".", "_")}`,
    [text, `Answer<${actions}[${JSON.stringify(action)}]>`],
  ]);

/** Each text type, by a name of its own, and the SDK's type it copies. */
const pairs: Record<string, readonly [string, string]> = {
  caughtError: [caughtErrorType, "CaughtError"],
  decision: [decisionType, "Decision"],
  eventWait: [
    eventWaitType(["grasp.job.completed", "grasp.job.failed"]),
    'EventWait<"grasp.job.completed" | "grasp.job.failed">',
  ],
  runFile: [runFileType, "RunFile"],
  brainEntity: [brainEntityType, "BrainEntity"],
  brainMemory: [brainMemoryType, "BrainMemory"],
  ...Object.fromEntries(answers(filesTypes, "FilesActions")),
  ...Object.fromEntries(answers(brainTypes, "BrainActions")),
  id: ["Text.Id", "Id"],
  fileValue: ["Text.FileValue", "FileValue"],
  moneyValue: ["Text.MoneyValue", "MoneyValue"],
  scheduleValue: ["Text.ScheduleValue", "ScheduleValue"],
  jsonValue: ["Text.JsonValue", "JsonValue"],
};

/** The module's start: the SDK's types, the text ones and the comparison. */
const sameHeader = `import type { FileValue, Id, JsonValue, MoneyValue, ScheduleValue } from "@grasp-os/sdk/app";
import type { BrainActions, BrainEntity, BrainMemory, CaughtError, Decision, EventWait, FilesActions, RunFile } from "@grasp-os/sdk/workflow";
import type * as Text from "./values.ts";
type Same<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
type Answer<Action> = Action extends (...args: never[]) => Promise<infer Value> ? Value : never;
`;

describe(
  "the SDK's types the expressions are checked against",
  {
    timeout: 300_000,
  },
  () => {
    let kit = kitTypesOf({}, {});
    beforeAll(() => {
      kit = baselineKitTypes();
    }, 300_000);

    /** The names of `checked`'s pairs that aren't the same type, or the check's other diagnostics. */
    const differing = (
      checked: Readonly<Record<string, readonly [string, string]>>
    ): string[] => {
      const names = Object.keys(checked);
      const lines = names.map((name) => {
        const [text, sdk] = checked[name] ?? ["never", "never"];
        return `export const ${name}: Same<${text}, ${sdk}> = true;`;
      });
      const first = sameHeader.split("\n").length;
      const { diagnostics } = typeCheck(
        tsrs,
        kit,
        typeCheckRequest(
          {
            "same.ts": `${sameHeader}${lines.join("\n")}\n`,
            "values.ts": `${sdkValueTypes}export type { Id, FileValue, MoneyValue, ScheduleValue, JsonValue };\n`,
          },
          // As the expressions are checked: no DOM, and the SDK's modules
          // the header imports.
          serverTarget(
            {},
            new Set(["@grasp-os/sdk/app", "@grasp-os/sdk/workflow"])
          )
        )
      );
      return diagnostics.map(
        ({ file, line, message }) =>
          (file === "same.ts" && line !== undefined
            ? names[line - first]
            : undefined) ?? `${file ?? ""}:${line ?? 0} ${message}`
      );
    };

    it("are the SDK's own, exactly", () => {
      expect(differing(pairs)).toStrictEqual([]);
    });

    it("differ from the SDK's where a copy drifts, by a `readonly` alone too", () => {
      expect(
        differing({
          loosened: [
            caughtErrorType.replace("readonly code", "code"),
            "CaughtError",
          ],
          fewer: [
            brainTypes.recall.replace(' | "channel"', ""),
            'Answer<BrainActions["recall"]>',
          ],
        })
      ).toStrictEqual(["loosened", "fewer"]);
    });
  }
);
