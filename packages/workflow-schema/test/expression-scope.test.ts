import type { ValueDescriptor } from "@grasp-os/runtime/app";
import { checkExpression } from "@grasp-os/runtime/check";
import { describe, expect, it } from "vite-plus/test";

import { expressionTypeRequest } from "../src/expression-scope.ts";
import { checked, followedBy } from "./fixtures.ts";

// The conditions each expression is type-checked under (its guards), as
// the generated code evaluates it: a guard that doesn't parse would be
// left out, and one of a name an inner step binds afresh would narrow
// what no longer is it.

/** The guards of `document`'s expressions at `pointers`, by pointer. */
const guardsAt = (
  document: unknown,
  pointers: readonly string[]
): Record<string, readonly string[]> => {
  // No step of these reads a call's contract.
  const outputs = new Map<string, ValueDescriptor>();
  const { expressions } = expressionTypeRequest(checked(document), (step) =>
    outputs.get(step.id)
  );
  return Object.fromEntries(
    pointers.map((pointer) => [pointer, expressions[pointer]?.guards ?? []])
  );
};

/** A mail call as step `id`, its subject `subject`. */
const mailing = (id: string, subject: unknown = "x") => ({
  id,
  type: "call",
  connection: "mail",
  action: "mail.send",
  args: { to: "ada@example.com", subject },
});

describe("an expression's guards", () => {
  it("keeps outer cursor guards only for the initial value of a nested repeat", () => {
    const document = followedBy({
      id: "pages",
      type: "repeat",
      if: { $expr: "args.deadline > 0" },
      until: { $expr: "true" },
      do: [
        {
          id: "parts",
          type: "repeat",
          if: { $expr: "current.ready" },
          initial: { $expr: "current.start" },
          do: [{ id: "part", type: "value", value: { $expr: "current" } }],
          next: { $expr: "part.next" },
          until: { $expr: "part.done" },
          collect: { $expr: "part" },
        },
      ],
    });
    const base = "/steps/5/do/0";
    const fields = ["initial", "do/0/value", "next", "until", "collect"];
    const outer = "args.deadline > 0";
    expect(
      guardsAt(
        document,
        fields.map((key) => `${base}/${key}`)
      )
    ).toStrictEqual({
      [`${base}/initial`]: [outer, "current.ready"],
      [`${base}/do/0/value`]: [outer],
      [`${base}/next`]: [outer, "!(part.done\n)"],
      [`${base}/until`]: [outer],
      [`${base}/collect`]: [outer],
    });
  });

  it("types collected values under the current item's guards", () => {
    const document = followedBy({
      id: "pages",
      type: "forEach",
      items: { $expr: "args.pages" },
      if: { $expr: "args.deadline > 0" },
      while: { $expr: "item.open" },
      do: [
        {
          id: "marks",
          type: "forEach",
          items: { $expr: "item.marks" },
          while: { $expr: "item > 0" },
          do: [],
          collect: { $expr: "item" },
        },
      ],
      collect: { owner: { $expr: "item.owner" }, scores: { $expr: "marks" } },
    });
    const { scope, expressions } = expressionTypeRequest(
      checked(document),
      () => {}
    );
    expect({
      outer: scope.steps.pages,
      inner: scope.steps.marks,
      owner: expressions["/steps/5/collect/owner"]?.guards,
      mark: expressions["/steps/5/do/0/collect"]?.guards,
    }).toStrictEqual({
      outer:
        '(readonly ({ readonly "owner": any; readonly "scores": any; })[]) | null',
      inner: "readonly (any)[]",
      owner: ["args.deadline > 0", "item.open"],
      mark: ["args.deadline > 0", "item > 0"],
    });
  });

  it("negate an `if`'s condition in its `else` so that it parses, a line comment at its end too", () => {
    const condition = 'args.who === "Ada" // Ada alone';
    const document = followedBy({
      id: "branch",
      type: "if",
      condition: { $expr: condition },
      // oxlint-disable-next-line unicorn/no-thenable -- the if step's list
      then: [mailing("hello")],
      else: [{ id: "later", type: "wait", until: { $expr: "args.deadline" } }],
    });
    const guards = guardsAt(document, ["/steps/5/else/0/until"]);

    expect({
      guards,
      parse: Object.values(guards)
        .flat()
        .map((guard) => checkExpression(guard).ok),
    }).toStrictEqual({
      guards: { "/steps/5/else/0/until": [`!(${condition}\n)`] },
      parse: [true],
    });
  });

  it("leave an outer catch's `error` and an outer loop's `item` out where an inner one binds its own", () => {
    const document = followedBy(
      {
        id: "outer",
        type: "try",
        try: [mailing("first")],
        catch: {
          code: "connect.unavailable",
          when: { $expr: 'error.message !== "final"' },
          do: [
            {
              id: "inner",
              type: "try",
              try: [mailing("second", { $expr: "error.message" })],
              catch: {
                code: "connect.unavailable",
                when: { $expr: 'error.message !== "again"' },
                do: [mailing("told", { $expr: "error.code" })],
              },
            },
          ],
        },
      },
      {
        id: "pages",
        type: "forEach",
        items: { $expr: "args.pages" },
        while: { $expr: "item.open" },
        do: [
          {
            id: "rows",
            type: "forEach",
            items: { $expr: "item.rows" },
            while: { $expr: 'item.name !== ""' },
            do: [{ id: "hold", type: "wait", until: { $expr: "item.due" } }],
          },
        ],
      }
    );
    const outer = [
      'error.code === "connect.unavailable"',
      'error.message !== "final"',
    ];

    expect(
      guardsAt(document, [
        "/steps/5/catch/do/0/try/0/args/subject",
        "/steps/5/catch/do/0/catch/when",
        "/steps/5/catch/do/0/catch/do/0/args/subject",
        "/steps/6/do/0/items",
        "/steps/6/do/0/while",
        "/steps/6/do/0/do/0/until",
      ])
    ).toStrictEqual({
      // The inner try's own steps still read the outer catch's `error`.
      "/steps/5/catch/do/0/try/0/args/subject": outer,
      "/steps/5/catch/do/0/catch/when": [
        'error.code === "connect.unavailable"',
      ],
      "/steps/5/catch/do/0/catch/do/0/args/subject": [
        'error.code === "connect.unavailable"',
        'error.message !== "again"',
      ],
      // The inner loop's items are read before it binds its `item`.
      "/steps/6/do/0/items": ["item.open"],
      "/steps/6/do/0/while": [],
      "/steps/6/do/0/do/0/until": ['item.name !== ""'],
    });
  });

  it("drops guards from if, step.if and cross-nested steps that read an outer error or item when an inner step rebinds it", () => {
    const document = followedBy(
      {
        id: "outerTry",
        type: "try",
        try: [mailing("first", { $expr: "args.note" })],
        catch: {
          code: "connect.unavailable",
          do: [
            {
              id: "narrowError",
              type: "if",
              condition: { $expr: "error.step !== undefined" },
              // oxlint-disable-next-line unicorn/no-thenable -- the if step's list
              then: [
                {
                  id: "innerTry",
                  type: "try",
                  if: { $expr: 'error.message !== ""' },
                  try: [mailing("retry", { $expr: "error.step" })],
                  catch: {
                    code: "connect.rate_limited",
                    do: [mailing("afterInner", { $expr: "error.code" })],
                  },
                },
              ],
            },
          ],
        },
      },
      {
        id: "outerLoop",
        type: "forEach",
        items: { $expr: "args.pages" },
        do: [
          {
            id: "narrowItem",
            type: "if",
            condition: { $expr: "item.open" },
            // oxlint-disable-next-line unicorn/no-thenable -- the if step's list
            then: [
              {
                id: "tryInLoop",
                type: "try",
                try: [mailing("sendItem", { $expr: "item.name" })],
                catch: {
                  when: { $expr: "item.retryable && error.retryable" },
                  do: [
                    {
                      id: "innerLoop",
                      type: "forEach",
                      items: { $expr: "item.rows" },
                      while: { $expr: "error.code !== undefined" },
                      do: [
                        {
                          id: "innerLoopTry",
                          type: "try",
                          try: [
                            {
                              id: "waitRow",
                              type: "wait",
                              until: { $expr: "item.due" },
                            },
                          ],
                          catch: {
                            do: [mailing("rowFailed", { $expr: "error.code" })],
                          },
                        },
                      ],
                    },
                  ],
                },
              },
            ],
          },
        ],
      }
    );

    expect(
      guardsAt(document, [
        "/steps/5/catch/do/0/then/0/try/0/args/subject",
        "/steps/5/catch/do/0/then/0/catch/do/0/args/subject",
        "/steps/6/do/0/then/0/catch/do/0/while",
        "/steps/6/do/0/then/0/catch/do/0/do/0/try/0/until",
        "/steps/6/do/0/then/0/catch/do/0/do/0/catch/do/0/args/subject",
      ])
    ).toStrictEqual({
      // Inner try body still reads the outer catch's `error`.
      "/steps/5/catch/do/0/then/0/try/0/args/subject": [
        'error.code === "connect.unavailable"',
        "error.step !== undefined",
        'error.message !== ""',
      ],
      // Inner catch drops outer `catch.code`, `if`, and `step.if` guards reading `error`.
      "/steps/5/catch/do/0/then/0/catch/do/0/args/subject": [
        'error.code === "connect.rate_limited"',
      ],
      // Inner loop drops outer `if` and `catch.when` guards reading `item`.
      "/steps/6/do/0/then/0/catch/do/0/while": [],
      "/steps/6/do/0/then/0/catch/do/0/do/0/try/0/until": [
        "error.code !== undefined",
      ],
      // Inner catch inside inner loop drops `forEach.while` guard reading `error`.
      "/steps/6/do/0/then/0/catch/do/0/do/0/catch/do/0/args/subject": [],
    });
  });
});

/** No step's call has a contract. */
const noOutput = (): ValueDescriptor | undefined => undefined;

describe("a prepared value's type", () => {
  it("names the fields it writes out, `any` for what an expression gives, and `null` where its `if` skips it", () => {
    const { scope } = expressionTypeRequest(
      checked(
        followedBy(
          {
            id: "invoice",
            type: "value",
            value: {
              total: { $expr: "args.deadline * 2" },
              labels: ["new", null],
            },
          },
          {
            id: "note",
            type: "value",
            if: { $expr: 'args.who === "Ada"' },
            value: "Hello",
          }
        )
      ),
      noOutput
    );
    expect({
      invoice: scope.steps.invoice,
      note: scope.steps.note,
    }).toStrictEqual({
      invoice:
        '{ readonly "labels": readonly (string | null)[]; readonly "total": any; }',
      note: "(string) | null",
    });
  });
});
