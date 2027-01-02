import type { ValueDescriptor } from "@grasp-os/runtime/app";
import { brainCatalog } from "@grasp-os/runtime/brain";
import { valueTypeOf } from "@grasp-os/runtime/host";
import { z } from "zod";

import type { CheckedWorkflow } from "./check.ts";
import {
  brainActions,
  eachStep,
  isValueList,
  stepHasResult,
} from "./format.ts";
import type {
  BrainAction,
  ExpressionRoot,
  FilesAction,
  Step,
  TeammateAction,
  Value,
} from "./format.ts";

// What a checked document's expressions read, as TypeScript types, for
// the compiler's typed check (@grasp-os/compiler's `expressionTypeCheck`):
// the run's args and parameters from the document's own schemas, each
// step's result from what it declares or calls, and each expression's
// source by the pointer of its `{ $expr }`. The checks of check.ts come
// first: what this reads is a document that passed them, so every read of
// a step that may not have run, or of a root out of its place (`error`
// outside a catch, `item` or `current` outside its loop, `output` outside a step's
// `state`), is already refused there. Its roots are the format's
// (`expressionRoots`), each typed here.
//
// What the document doesn't type is `any`: a decision's payload, an event
// wait's data, a loop's `item` and a step's own `output`. The check passes
// what reads it rather than refuse what it can't know. A prepared value is
// typed as far as it is written out: its fields by name, each part an
// expression gives `any`.
//
// The SDK's types written here as text (`caughtErrorType` and the rest,
// exported for it) are held to the SDK's own declarations by a test of
// the compiler's (expression-types.test.ts), as the generated module's
// check reads them.

/** The types an expression reads, as the compiler's check takes them. */
export interface ExpressionScope {
  readonly args: string;
  readonly steps: Readonly<Record<string, string>>;
  readonly params: string;
  readonly run: string;
  readonly roots: Readonly<Record<string, string>>;
}

/** What the compiler's typed check of a document's expressions takes. */
export interface ExpressionTypeRequest {
  readonly scope: ExpressionScope;
  /** Each expression's source, by the pointer of its `{ $expr }`. */
  readonly expressions: Readonly<
    Record<
      string,
      { readonly source: string; readonly guards?: readonly string[] }
    >
  >;
}

/** A failure a catch reads as `error` (the SDK's `CaughtError`). */
export const caughtErrorType =
  "{ readonly code: string; readonly message: string; readonly details?: any; readonly step?: string }";

/**
 * A decision's result, as the SDK's `Decision` types it in the generated
 * module: what an expression reads of it is typed as the build types it.
 */
export const decisionType =
  "{ readonly timedOut: false; readonly approved: boolean; readonly by: string; readonly payload: any } | { readonly timedOut: true }";

/** An event wait's result for `types`, as the SDK's `EventWait` types it. */
export const eventWaitType = (types: readonly string[]): string =>
  `{ readonly timedOut: false; readonly event: { readonly id: string; readonly type: ${types.map((type) => JSON.stringify(type)).join(" | ")}; readonly source: string; readonly subject?: string; readonly time: string; readonly data: any } } | { readonly timedOut: true }`;

/** The source of `expression`, if it is one. */
const sourceOf = (expression: unknown): string | undefined =>
  typeof expression === "object" &&
  expression !== null &&
  "$expr" in expression &&
  typeof expression.$expr === "string"
    ? expression.$expr
    : undefined;

/**
 * A condition that holds where an expression is evaluated, and the roots
 * it reads (`CheckedWorkflow.reads`): the generated code binds `error`
 * afresh in an inner catch and `item` or `current` in an inner loop, where any outer
 * guard reading that root no longer holds.
 */
interface Guard {
  readonly source: string;
  readonly reads: ReadonlySet<string>;
}

const noReads: ReadonlySet<string> = new Set();
const errorReads: ReadonlySet<string> = new Set(["error"]);

/** `guards` but any reading an outer `name`, inside a step that binds its own. */
const rebinding = (
  guards: readonly Guard[],
  name: "error" | "item" | "current"
): readonly Guard[] => guards.filter(({ reads }) => !reads.has(name));

/**
 * The conditions that hold where the generated code evaluates each of
 * `steps`' expressions, by pointer prefix (generate.ts): a step's own `if`
 * around its call (`<if> ? await … : null`), an `if` step's condition
 * around its `then` and its negation around its `else`, a loop's `while`
 * around its steps (`if (!<while>) break;`), a catch's code and `when`
 * around its `do`, and a retry's `when` under the catch's `when`, as its
 * guard function joins them. Any other callback the code passes (a step's
 * `state`) is checked under none: narrowing may not reach a closure, and
 * a condition left out only makes the check stricter than the build. A
 * negation closes on a line of its own, so a condition that ends in a
 * line comment still parses.
 */
const guardsOf = (
  steps: readonly Step[],
  pointer: string,
  around: readonly Guard[],
  reads: CheckedWorkflow["reads"],
  guards: Map<string, readonly Guard[]>
): void => {
  for (const [index, step] of steps.entries()) {
    const at = `${pointer}/${index}`;
    guards.set(`${at}/if`, around);
    const own = sourceOf(step.if);
    const inside =
      own === undefined
        ? around
        : [...around, { source: own, reads: reads.get(`${at}/if`) ?? noReads }];
    // Every expression of the step's own, but what the cases below set.
    guards.set(at, inside);
    guards.set(`${at}/state`, []);
    if (step.type === "if") {
      const condition = sourceOf(step.condition) ?? "true";
      const conditionReads = reads.get(`${at}/condition`) ?? noReads;
      guardsOf(
        step.then,
        `${at}/then`,
        [...inside, { source: condition, reads: conditionReads }],
        reads,
        guards
      );
      guardsOf(
        step.else ?? [],
        `${at}/else`,
        [...inside, { source: `!(${condition}\n)`, reads: conditionReads }],
        reads,
        guards
      );
    } else if (step.type === "repeat") {
      const iteration = rebinding(inside, "current");
      const until = `${at}/until`;
      guards.set(`${at}/collect`, iteration);
      guards.set(until, iteration);
      // A true stopping rule breaks before the cursor advances.
      guards.set(`${at}/next`, [
        ...iteration,
        {
          source: `!(${step.until.$expr}\n)`,
          reads: reads.get(until) ?? noReads,
        },
      ]);
      guardsOf(step.do, `${at}/do`, iteration, reads, guards);
    } else if (step.type === "forEach") {
      const each = rebinding(inside, "item");
      guards.set(`${at}/while`, each);
      const holds = sourceOf(step.while);
      const iteration =
        holds === undefined
          ? each
          : [
              ...each,
              { source: holds, reads: reads.get(`${at}/while`) ?? noReads },
            ];
      guards.set(`${at}/collect`, iteration);
      guardsOf(step.do, `${at}/do`, iteration, reads, guards);
    } else if (step.type === "try") {
      guardsOf(step.try, `${at}/try`, inside, reads, guards);
      const when = sourceOf(step.catch.when);
      const whenGuard: Guard[] =
        when === undefined
          ? []
          : [
              {
                source: when,
                reads: reads.get(`${at}/catch/when`) ?? noReads,
              },
            ];
      // The retry's guard is `Boolean(<catch.when> && <retry.when>)`
      // (generate.ts, `retriesOf`): its `when` reads under the catch's
      // `when` alone, the code filter being the host's.
      guards.set(`${at}/catch/retry`, whenGuard);
      const caught: Guard[] = [
        ...rebinding(inside, "error"),
        ...(step.catch.code === undefined
          ? []
          : [
              {
                source: `error.code === ${JSON.stringify(step.catch.code)}`,
                reads: errorReads,
              },
            ]),
      ];
      guards.set(`${at}/catch/when`, caught);
      guardsOf(
        step.catch.do ?? [],
        `${at}/catch/do`,
        [...caught, ...whenGuard],
        reads,
        guards
      );
    }
  }
};

/** The guards of the expression at `pointer`: those of its longest prefix. */
const guardsAt = (
  guards: ReadonlyMap<string, readonly Guard[]>,
  pointer: string
): readonly Guard[] => {
  for (
    let prefix = pointer;
    prefix !== "";
    prefix = prefix.slice(0, prefix.lastIndexOf("/"))
  ) {
    const held = guards.get(prefix);
    if (held !== undefined) {
      return held;
    }
  }
  return [];
};

/** What a run's code knows of its run: its ID, and when it started, in ms. */
const runType = "{ readonly id: string; readonly startedAt: number }";

/** A value whose type the document doesn't declare. */
const untyped = "any";

const typeOf = (descriptor: ValueDescriptor): string =>
  valueTypeOf(descriptor, "output");

/** An object type of `fields`, each by its name as a string literal. */
const objectType = (fields: readonly (readonly [string, string])[]): string =>
  `{ ${fields.map(([name, type]) => `readonly ${JSON.stringify(name)}: ${type};`).join(" ")} }`;

/** What a prepared value reads as: what it writes out, and `any` for an expression. */
const preparedType = (value: Value): string => {
  if (value === null) {
    return "null";
  }
  if (typeof value !== "object") {
    return typeof value;
  }
  if (sourceOf(value) !== undefined) {
    return untyped;
  }
  if (isValueList(value)) {
    const items = new Set(value.map(preparedType));
    return `readonly (${items.size === 0 ? untyped : [...items].join(" | ")})[]`;
  }
  const fields: Readonly<Record<string, Value>> = value;
  return objectType(
    Object.entries(fields).map(([name, field]) => [name, preparedType(field)])
  );
};

/**
 * The type of each of the format's roots (`expressionRoots`) in
 * `checked`: a type of every one, so the compiler's check knows each root
 * the format's check lets an expression read. A state key reads its declared schema's type, or `undefined`
 * where no run kept it, or kept a value that no longer fits. A loop's
 * `item` and a step's own `output` are `any`: one scope types every
 * expression, wherever it stands.
 */
const rootTypes = (
  checked: CheckedWorkflow
): Readonly<Record<ExpressionRoot, string>> => ({
  inbox: "{ readonly [alias: string]: string | undefined }",
  state: `{ ${[...checked.state]
    .map(
      ([key, descriptor]) =>
        `readonly ${JSON.stringify(key)}?: ${typeOf(descriptor)};`
    )
    .join(" ")} }`,
  error: caughtErrorType,
  item: untyped,
  current: untyped,
  output: untyped,
});

/** One of the run's own files, as a files call answers it (the SDK's `RunFile`). */
export const runFileType =
  "{ readonly file: string; readonly name: string; readonly type: string; readonly size: number; readonly sha256: string }";

/** What each action on the run's files answers (the SDK's `FilesActions`). */
export const filesTypes: Readonly<Record<FilesAction, string>> = {
  read: `{ readonly file: ${runFileType}; readonly text: string }`,
  write: runFileType,
  list: `readonly ${runFileType}[]`,
  delete: "null",
};

// Expressions compile in isolation without importing SDK declarations.
// Print the immutable JSON types of the host's actual output schemas.
// Reject a new kind here rather than silently type it as `any`.
const brainResultType = (schema: unknown): string => {
  if (schema instanceof z.ZodObject) {
    const fields = Object.entries(schema.shape).map(
      ([name, field]) => `readonly ${name}: ${brainResultType(field)}`
    );
    return `{ ${fields.join("; ")} }`;
  }
  if (schema instanceof z.ZodArray) {
    return `ReadonlyArray<${brainResultType(schema.element)}>`;
  }
  if (schema instanceof z.ZodNullable) {
    return `${brainResultType(schema.unwrap())} | null`;
  }
  if (schema instanceof z.ZodEnum) {
    return schema.options.map((value) => JSON.stringify(value)).join(" | ");
  }
  if (
    schema instanceof z.ZodType &&
    (schema.type === "string" ||
      schema.type === "number" ||
      schema.type === "boolean")
  ) {
    return schema.type;
  }
  throw new Error("Unsupported Brain result type");
};

export const brainEntityType = brainResultType(
  brainCatalog["entities.find"].output.shape.entities.element
);
export const brainMemoryType = brainResultType(
  brainCatalog["entities.get"].output.unwrap().shape.notes.element
);

/** What each action on the Brain answers (the SDK's `BrainActions`). */
export const brainTypes: Readonly<Record<BrainAction, string>> = z
  .record(z.enum(brainActions), z.string())
  .parse(
    Object.fromEntries(
      brainActions.map((action) => [
        action,
        brainResultType(brainCatalog[action].output),
      ])
    )
  );

/** What each thing asked of a Soul answers (the SDK's `TeammateActions`). */
export const teammateTypes: Readonly<Record<TeammateAction, string>> = {
  draft: "{ readonly id: string; readonly url: string }",
};

/**
 * What `checked`'s expressions read, typed, and their sources: each step
 * with a result by its ID. A `call` step's result is `output(step)`'s, its
 * call's contract's (a connection action's, an action's or a
 * calculation's), when it has one; a `generate` step's is the answer its
 * `returns` declares.
 */
export const expressionTypeRequest = (
  checked: CheckedWorkflow,
  output: (step: Step) => ValueDescriptor | undefined
): ExpressionTypeRequest => {
  const steps = eachStep(checked.document.steps)
    .filter(({ step }) => stepHasResult(step))
    .map(({ step, pointer }) => {
      let type: string;
      if (step.type === "decide") {
        type = decisionType;
      } else if (step.type === "waitForEvent") {
        type = eventWaitType(
          typeof step.eventType === "string" ? [step.eventType] : step.eventType
        );
      } else if (step.type === "value") {
        type = preparedType(step.value);
      } else if ("collect" in step && step.collect !== undefined) {
        type = `readonly (${preparedType(step.collect)})[]`;
      } else if (step.type === "call" && "files" in step) {
        type = filesTypes[step.action];
      } else if (step.type === "call" && "brain" in step) {
        type = brainTypes[step.action];
      } else if (step.type === "call" && "teammate" in step) {
        type = teammateTypes[step.action];
      } else if (
        step.type === "call" &&
        "connection" in step &&
        step.into !== undefined
      ) {
        // A read kept as a file answers its contract's shape with the file
        // in place of its content and encoding.
        const answer = output(step);
        type =
          answer === undefined
            ? untyped
            : `Omit<${typeOf(answer)}, "content" | "encoding"> & { readonly file: ${runFileType} }`;
      } else {
        const answer =
          step.type === "generate"
            ? checked.answers.get(pointer)
            : output(step);
        type = answer === undefined ? untyped : typeOf(answer);
      }
      // A step its `if` skips is `null`, as the generated `const` is.
      return [
        step.id,
        step.if === undefined ? type : `(${type}) | null`,
      ] as const;
    });
  const guards = new Map<string, readonly Guard[]>();
  guardsOf(checked.document.steps, "/steps", [], checked.reads, guards);
  const expressions: Record<
    string,
    { source: string; guards?: readonly string[] }
  > = {};
  for (const [pointer, { source }] of checked.expressions) {
    const held = guardsAt(guards, pointer).map((guard) => guard.source);
    expressions[pointer] =
      held.length === 0 ? { source } : { source, guards: held };
  }
  return {
    scope: {
      args: typeOf(checked.contract.args),
      steps: Object.fromEntries(steps),
      params: objectType(
        [...checked.contract.params].map(([name, descriptor]) => [
          name,
          typeOf(descriptor),
        ])
      ),
      run: runType,
      roots: rootTypes(checked),
    },
    expressions,
  };
};
