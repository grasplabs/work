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
});
