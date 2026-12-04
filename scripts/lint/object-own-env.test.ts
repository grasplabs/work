import { RuleTester } from "oxlint/plugins-dev";
import { describe, it } from "vite-plus/test";

import grasp from "./grasp-plugin.ts";

// grasp/object-own-env as oxlint runs it, over core's objects: what it
// refuses and what it lets through.

// Its cases as Vitest's own: RuleTester takes them through its static
// `describe` and `it`.
Object.assign(RuleTester, { describe, it });

const tester = new RuleTester();

/**
 * Whether `value` is a rule as RuleTester takes it. The plugin is written
 * to oxlint's rule API, but its own types name only the parts of a node and
 * a context it reads, so they don't line up with oxlint's.
 */
const isRule = (value: unknown): value is Parameters<RuleTester["run"]>[1] =>
  typeof value === "object" && value !== null && "create" in value;

const rule = grasp.rules["object-own-env"];
if (!isRule(rule)) {
  throw new Error("grasp/object-own-env isn't a rule");
}

/** A constructor of an object's class, its body `body`. */
const object = (body: string): string =>
  `class Store extends CoreObject {\n  constructor(ctx: DurableObjectState, env: Env) {\n${body}\n  }\n}`;

tester.run("grasp/object-own-env", rule, {
  invalid: [
    {
      name: "the raw env kept",
      code: object("    super(ctx, env);\n    this.kept = env;"),
      filename: "store.ts",
      errors: [{ messageId: "rawEnv" }],
    },
    {
      name: "the raw env handed to a helper",
      code: object("    super(ctx, env);\n    this.host = new Host(ctx, env);"),
      filename: "store.ts",
      errors: [{ messageId: "rawEnv" }],
    },
    {
      name: "the raw env given as a shorthand property",
      code: object("    super(ctx, env);\n    run({ env });"),
      filename: "store.ts",
      errors: [{ messageId: "rawEnv" }],
    },
    {
      name: "an env spread",
      code: "const copy = { ...env, EXTRA: 1 };\nconst again = { ...this.env };",
      filename: "store.ts",
      errors: [{ messageId: "spread" }, { messageId: "spread" }],
    },
  ],
  valid: [
    {
      name: "the raw env to super, the own one after",
      code: object(
        "    super(ctx, env);\n    this.host = new Host(ctx, this.env);"
      ),
      filename: "store.ts",
    },
    {
      name: "the raw env to objectEnv",
      code: object(
        "    const own = objectEnv(env, ctx);\n    super(ctx, own);\n    this.kept = own;"
      ),
      filename: "store.ts",
    },
    {
      name: "a helper of no base, given the object's own env",
      code: "class Outbox {\n  constructor(ctx: DurableObjectState, env: Env) {\n    this.env = env;\n  }\n}",
      filename: "store.ts",
    },
    {
      name: "an env's binding read by name, or a property named env",
      code: object(
        "    super(ctx, env);\n    this.flow = this.env.START;\n    run({ env: this.env });"
      ),
      filename: "store.ts",
    },
  ],
});
