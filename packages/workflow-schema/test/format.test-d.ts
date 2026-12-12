// Compile-time guarantees of the format's types, inferred from its schema
// (schema.ts): each as narrow as the schema it is inferred from. This
// file is type-checked by `vp check` and never run: every
// `@ts-expect-error` below must stay an error.
import { expectTypeOf } from "vite-plus/test";

import type {
  AliasedPermission,
  DecideStep,
  Expression,
} from "../src/format.ts";

// An expression is an object of its one key.
expectTypeOf<Expression>().toEqualTypeOf<{ $expr: string }>();
// @ts-expect-error -- no key but `$expr`
const _withOther: Expression = { $expr: "args.who", other: 1 };

// What `aliasedPermissions` holds by alias: never an App's.
expectTypeOf<AliasedPermission["kind"]>().toEqualTypeOf<
  "connections" | "decisions" | "events" | "files" | "brain"
>();

// A decision's recipients and prompt, as the schema takes them.
expectTypeOf<DecideStep["recipients"]>().toEqualTypeOf<
  Expression | (Expression | string)[]
>();
expectTypeOf<DecideStep["prompt"]>().toEqualTypeOf<Expression | string>();
