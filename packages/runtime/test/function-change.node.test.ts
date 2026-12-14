import { describe, expect, test } from "vite-plus/test";

import type { FunctionManifest } from "../src/app/app-types.ts";
import { functionBreak } from "../src/app/function-change.ts";
import { descriptorOf } from "../src/common/sealed-descriptors.ts";
import type { AnySchema } from "../src/common/value-schema.ts";
import { v } from "../src/common/values.ts";

// Whether a function still serves a workflow bound to it as another
// version declared it (function-change.ts): what an App's publish checks
// of every function a workflow calls. Pure, so unit tests; the publish
// that refuses a break is tested through core
// (apps/core/test/workflow-app-functions.test.ts).

/** A public function of `kind` taking `args` and answering `returns`. */
const fn = (
  args: Record<string, AnySchema>,
  returns: AnySchema | null,
  kind: FunctionManifest["kind"] = "mutation"
): FunctionManifest => ({
  path: "tasks.create",
  kind,
  visibility: "public",
  args: descriptorOf(v.object(args)),
  returns: returns === null ? null : descriptorOf(returns),
  stream: null,
});

/** Arguments holding `field` in an object at each depth and container. */
const nested = (field: AnySchema): Record<string, AnySchema> => ({
  config: v.object({ status: field }),
  items: v.array(v.object({ status: field })),
  byKey: v.record(v.object({ status: field })),
  either: v.union(v.object({ status: field }), v.string()),
  deep: v.object({ inner: v.array(v.object({ status: field })) }),
});

const before = fn({ title: v.string().max(200) }, v.object({ id: v.string() }));

/** A function taking `status` alone. */
const taking = (status: AnySchema): FunctionManifest => fn({ status }, null);

describe(functionBreak, () => {
  test("takes any JSON where a record ID was, and answers a shape where any JSON was", () => {
    expect([
      functionBreak(
        fn({ task: v.id("tasks") }, v.json()),
        fn({ task: v.json() }, v.object({ task: v.id("tasks") }))
      ),
      functionBreak(
        fn({ task: v.json() }, null),
        fn({ task: v.id("tasks") }, null)
      ),
    ]).toStrictEqual([undefined, expect.stringMatching(/arguments/u)]);
  });

  test("takes an argument a caller may leave out as one it may still leave out", () => {
    const defaulted = fn(
      { title: v.string(), status: v.string().default("open") },
      null
    );

    expect([
      functionBreak(
        defaulted,
        fn({ title: v.string(), status: v.string().optional() }, null)
      ),
      functionBreak(
        defaulted,
        fn({ title: v.string(), status: v.string() }, null)
      ),
    ]).toStrictEqual([undefined, expect.stringMatching(/arguments/u)]);
  });

  test("takes a nested argument a caller may leave out as one it may still leave out", () => {
    const status = v.string().default("open");
    const defaulted = fn(nested(status), null);

    expect(
      functionBreak(defaulted, fn(nested(v.string().optional()), null))
    ).toBeUndefined();
    // Each place made required on its own: a call sending `{}` there fails.
    for (const [place, schema] of Object.entries(nested(v.string()))) {
      const required = { ...nested(status), [place]: schema };
      expect(functionBreak(defaulted, fn(required, null))).toMatch(
        /arguments/u
      );
    }
  });

  test("serves itself where a union of objects takes a field a caller may leave out", () => {
    const either = fn(
      {
        either: v.union(
          v.object({ status: v.string().default("open") }),
          v.object({ count: v.number() })
        ),
      },
      null
    );

    expect(functionBreak(either, either)).toBeUndefined();
  });

  test("lets a field be added to an answer inside a record, a union or deeper", () => {
    const answers: [AnySchema, AnySchema][] = [
      [
        v.record(v.object({ id: v.string() })),
        v.record(v.object({ id: v.string(), at: v.number() })),
      ],
      [
        v.union(v.object({ id: v.string() }), v.null()),
        v.union(v.object({ id: v.string(), at: v.number() }), v.null()),
      ],
      [
        v.object({
          pages: v.array(
            v.record(v.union(v.object({ id: v.string() }), v.string()))
          ),
        }),
        v.object({
          pages: v.array(
            v.record(
              v.union(v.object({ id: v.string(), at: v.number() }), v.string())
            )
          ),
          total: v.number(),
        }),
      ],
    ];
    for (const [read, answered] of answers) {
      expect(functionBreak(fn({}, read), fn({}, answered))).toBeUndefined();
    }
    // A field the caller reads, removed inside a record: still a break.
    expect(
      functionBreak(
        fn({}, v.record(v.object({ id: v.string() }))),
        fn({}, v.record(v.object({ at: v.number() })))
      )
    ).toMatch(/answer/u);
  });

  test("refuses a field added that another member of the union declares as another type, at any depth", () => {
    // A caller seeing `n` can't tell which member it reads: the one that
    // declares `n` promised a number.
    const read = v.union(
      v.object({ a: v.object({}) }),
      v.object({ a: v.object({ x: v.string(), n: v.number() }) })
    );
    const answered = v.union(
      v.object({ a: v.object({ n: v.string() }) }),
      v.object({ a: v.object({ x: v.string(), n: v.number() }) })
    );
    expect(functionBreak(fn({}, read), fn({}, answered))).toMatch(/answer/u);
  });

  test("lets a nullable answer narrow to what it was, or to null", () => {
    const answers: [AnySchema, AnySchema][] = [
      [
        v.union(v.string(), v.number(), v.null()),
        v.union(v.string(), v.null()),
      ],
      [v.union(v.string(), v.number(), v.null()), v.null()],
      [v.union(v.string(), v.null()), v.null()],
    ];
    for (const [read, answered] of answers) {
      expect(functionBreak(fn({}, read), fn({}, answered))).toBeUndefined();
    }
  });

  test("takes an enum's values wherever a member of a union takes each, its lengths and format checked", () => {
    const served: [AnySchema, AnySchema][] = [
      [
        v.enum(["ab", "abcdef", "a@b.io", "c"]),
        v.union(
          v.string().max(2),
          v.string().min(5).max(9),
          v.string().email(),
          v.number()
        ),
      ],
      // Trimmed, as a string that trims checks its lengths.
      [v.enum([" ab "]), v.union(v.string().trim().max(2), v.number())],
      // Strings that trim and strings that don't are checked apart.
      [v.enum([" ab "]), v.union(v.string().max(2), v.string().trim().max(2))],
      [v.enum(["ab"]), v.union(v.string(), v.number())],
      [v.enum(["c", "d"]), v.union(v.literal("c"), v.enum(["d", "e"]))],
    ];
    for (const [was, now] of served) {
      expect(functionBreak(taking(was), taking(now))).toBeUndefined();
    }
    const refused: [AnySchema, AnySchema][] = [
      // A length between two a union's strings take.
      [
        v.enum(["ab", "abc"]),
        v.union(v.string().max(2), v.string().min(4).max(9)),
      ],
      [v.enum([" ab "]), v.union(v.string().max(2), v.number())],
      // No email, and longer than the other string takes.
      [v.enum(["abc"]), v.union(v.string().email(), v.string().max(1))],
      // A format is checked apart from the lengths of strings without it.
      [v.enum(["abc"]), v.union(v.string().max(1), v.string().email())],
      [v.enum(["c", "f"]), v.union(v.literal("c"), v.enum(["d", "e"]))],
    ];
    for (const [was, now] of refused) {
      expect(functionBreak(taking(was), taking(now))).toMatch(/arguments/u);
    }
  });

  test("lets through what serves every call the workflow makes", () => {
    const serving = [
      before,
      // A new optional argument, a looser bound, a narrower answer.
      fn(
        { title: v.string().max(500), note: v.string().optional() },
        v.object({ id: v.string() })
      ),
      fn({ title: v.string() }, v.object({ id: v.string().max(36) })),
      // A field added to the answer, at any depth: no caller reads it.
      fn(
        { title: v.string().max(200) },
        v.object({ id: v.string(), createdAt: v.number() })
      ),
    ];
    for (const after of serving) {
      expect(functionBreak(before, after)).toBeUndefined();
    }
    // A function that promised no answer may answer anything.
    expect(
      functionBreak(fn({}, null), fn({}, v.object({ id: v.string() })))
    ).toBeUndefined();
  });

  test("names what breaks a call the workflow makes", () => {
    const id = v.object({ id: v.string() });
    const breaks: [FunctionManifest, RegExp][] = [
      [{ ...before, visibility: "internal" }, /internal/u],
      [{ ...before, kind: "action" }, /action now, not a mutation/u],
      // An argument dropped, one required added, one narrowed or retyped.
      [fn({}, id), /arguments/u],
      [fn({ title: v.string().max(200), due: v.string() }, id), /arguments/u],
      [fn({ title: v.string().max(100) }, id), /arguments/u],
      [fn({ title: v.number() }, id), /arguments/u],
      // An answer retyped, a field it had removed, or no longer promised.
      [
        fn({ title: v.string().max(200) }, v.object({ id: v.number() })),
        /answer/u,
      ],
      [
        fn({ title: v.string().max(200) }, v.object({ other: v.string() })),
        /answer/u,
      ],
      [fn({ title: v.string().max(200) }, null), /answer/u],
    ];
    for (const [after, reason] of breaks) {
      expect(functionBreak(before, after)).toMatch(reason);
    }
  });
});
