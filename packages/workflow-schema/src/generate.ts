import type { ValueDescriptor } from "@grasp-os/runtime/app";
import { runtimeNames } from "@grasp-os/runtime/check";
import { validatorSource } from "@grasp-os/runtime/definition";
import type { Duration } from "@grasp-os/runtime/workflow";
import type { Json } from "@grasp-os/shared/json";
import { teammateIdSchema } from "@grasp-os/shared/teammates";
import { durationMs } from "@grasp-os/shared/workflow-durations";
import { z } from "zod";

import type { CheckedWorkflow } from "./check.ts";
import {
  aiAlias,
  inboxRoot,
  isSensitive,
  isValueList,
  memberPathsOf,
  pointerJoin,
  stepHasResult,
  retriesByGuard,
  retriesOf,
  takesByGuard,
  takesOf,
} from "./format.ts";
import type { Step, TryStep, Value, WaitForEventStep } from "./format.ts";
import type {
  SealedCall,
  SealedCatch,
  SealedTable,
  SealedTask,
  Template,
  TemplateOf,
} from "./sealed.ts";

// The generator: a checked workflow/1 document (check.ts) translated
// straight into TypeScript on `@grasp-os/sdk/workflow` that reads as an
// App's code does, and into the sealed table the run host holds that code
// to (core's workflows/sealed-run.ts): each task's steps, the call its
// step makes with the template its arguments must match, its catch, its
// raise, its wait. The code is what runs, is sealed and is exported; the
// table is what the host trusts.
//
// The code is the document's steps in its order, in plain JavaScript: a
// `defineWorkflow` whose handler makes each call through `ctx`, each
// result a `const` named after its step (`const invoice = await
// ctx.connections.stripe.invoices.create({ … }, { step: "invoice" })`), an
// `if` an `if`, a loop a `for`, a `try` a `try`, a raise a thrown
// `KnownError`, an end a `return`, a prepared value a `const` with no call. Every `ctx` call journals itself under the step it names, so
// no wrapper and no thunk stands around it; expressions are evaluated in
// the code as written, again on replay, which reads the same journaled
// values (workflow.ts's threat model). The line map (`spans`,
// `taskAtLine`) ties each line back to its step on the canvas.
//
// Why each call names its step (`{ step: "invoice" }`) rather than the
// line map tying a call to its step as it runs. The step is the call's
// journal key and what the host holds it to (its sealed task: its
// template, its timeout, its state, the `try` around it), so it must be
// a fact of the sealed build, the same on every replay, and something the
// host can check. A line is none of that at run time: the only way to
// learn it is a stack trace, which is V8's text, read in the isolate the
// host distrusts, over the compiled module, whose lines the compiler and
// the runtime may move; two calls can share a line; and a key derived
// from it would change the journal of every run in flight whenever a
// change upstream shifted the lines. Sequence alone (the n-th call, as a
// durable SDK without names journals) doesn't name a task either: an
// `if` and a loop decide in the isolate which call comes next, so the
// host can't tell which of two calls of one action a call is, nor which
// sealed template, timeout and catch hold it. So the step's ID, a literal
// of the sealed document, names the call, as Convex's workflow names a
// step and Temporal an activity; the line map stays what it is: the
// generated code's lines, mapped back to the canvas for diagnostics and
// the run view.
//
// Threat model, and how each is closed:
//
// - Text of the document becoming code. No string, key or ID of the
//   document is spliced into the module as written: every string is a
//   literal (`literal`: `JSON.stringify`, which escapes quotes,
//   backslashes and line breaks, then U+2028 and U+2029, which it leaves
//   raw; `${`, backticks and `*\/` are inert in it), every key a plain
//   name only where it is an identifier (`__proto__` always a computed
//   string, so it is a key, never the prototype), a quoted string
//   otherwise. The only comment is a fixed header. Expressions come as
//   code printed from their checked syntax tree
//   (`@grasp-os/runtime/check`), never as their source.
// - IDs becoming names. A step's ID is a `const` of the handler: the
//   format holds it to an identifier that is no reserved word and none of
//   the names the code binds (`reservedStepIds`), so it shadows nothing.
//   Aliases and actions are members (`ctx.connections.<alias>.<path>`),
//   a member after a dot whatever word it is.
// - Prototype access through expressions or data, and computed names:
//   refused by the expression check, and data is frozen with no prototype
//   as the runtime reads it (expression-check.ts, workflow.ts).
// - Replay determinism without enter steps: each call's journal name is
//   its step's (`{ step }`); flow and arguments are evaluated again from
//   journaled values, which is what keeps a replay on its path (a step
//   already journaled answers from the journal, its arguments unread);
//   every call past the journal is held to its template and its step's
//   next run, so a replay that diverged reaches nothing unsealed.
// - Members exposing undeclared names. The module declares exactly the
//   bindings its steps use, by alias, with exactly the actions and
//   event types they name; the SDK builds `ctx`'s members from that alone
//   (workflow.ts). The host never trusts the declaration: what it decides
//   a call by is the sealed table.
// - Code that loops or reaches past the SDK. Both loop forms charge
//   before the body, even when no step runs. A cursor that never changes
//   hits the same per-loop and run limits as a list of known items. The module imports
//   `@grasp-os/sdk/workflow`, its helpers for generated code included,
//   and nothing else (the compiler
//   refuses any other import of generated code all the same).
// - A sensitive value reaching the run's code. A sensitive parameter is
//   only ever `sensitiveParam(<name>)` in a connection call's arguments,
//   sealed there as a `param` the host fills in; the code declares only
//   the parameters that aren't sensitive.
// - The host trusting what the code says: a call the build didn't seal.
//   Everything the host decides on is in the sealed table, built here from
//   the same document, never read from the code: which steps exist, which
//   call each makes through which binding, every literal of its
//   arguments, each catch's code and retry, each raise's error, each
//   wait's length, each event wait's binding, types and timeout, and
//   the keys each task keeps in state with the template of each value: a
//   call or record of anything else is the host's to refuse.
// - The run's files and the Brain reached past what was approved. A files
//   or Brain call names its binding and its action, both sealed (an
//   action of the format's fixed lists, `filesActions`, `brainActions`),
//   and only its arguments are the isolate's: a file is named by its ID,
//   which an expression may compute, but the host looks each file up by
//   that ID *and* the run's own, so no ID of another run's file, made up
//   or carried in data, reaches one; the Brain is read under the
//   binding, as the run's person may (core's resource-reads.ts). A
//   connection's `into` and `from`, the files bindings a read keeps its
//   file in and a write attaches files from, are sealed too: the code names the same ones, and the host refuses a
//   call that names others, or names any where the action's contract
//   doesn't answer or take files.
//
// Calls of an App's functions (`ctx.apps.<alias>.<path>`, GRA-1663) add:
//
// - A workflow reaching a function it didn't declare. The member path is
//   only a name for the call: the module maps each path to the function's
//   stable ID, the isolate sends that ID, and the host holds it to the
//   sealed `grasp.app` call of the step, whose App and function IDs come
//   from the document, never from the code. The App's ID never crosses
//   into the isolate at all. The host then needs the workflow's own
//   active grant on exactly that function (core's workflows/app-calls.ts).
// - A rename racing a publish, or a rollback. Nothing that runs names a
//   function by its path: the sealed call carries its ID, which resolves
//   in the App's current release, so a rename, before, during or after a
//   publish, reaches the same function; the path, the document's hint,
//   only names the member, so a build is the document's alone, the same
//   whatever the App is called now. Saving the document names it afresh.
// - An App deleted, or a function removed, while runs wait. The call
//   resolves when it is made, so the next call fails
//   (`workflow.call_denied`, `workflow.app_function_unavailable`), which
//   no catch mistakes for the App's own answer; publication refuses a
//   function the App no longer gives.
// - A Soul the document doesn't name (`ctx.teammates.<alias>.draft`). The
//   sealed `grasp.teammate` call carries the Soul's ID, the document's: the
//   isolate names only the alias and the action, and never hears the ID.
// - A path becoming code. A path is held to an App's function path
//   (`functionPathPattern`: identifiers, so never `__proto__`), each
//   segment a member after a dot; the IDs are literals.

/** The SDK the generated module imports. */
const generatedImport = "@grasp-os/sdk/workflow";
const loopImport = "loopItems as $loopItems";

/**
 * The generator, as a build names what made it. A build seals the SDK its
 * code was generated for, which the run host's engine must fit, so a new
 * version here is a new contract between them: core loads only builds of
 * this one, and an older build is refused, to publish again
 * (`version.outdated`), never half run.
 */
export const generatorVersion = "grasp-workflow-ts/10";

/** A task as its generator writes it: the loops around it are added. */
type Unscoped<Task> = Task extends unknown ? Omit<Task, "scope"> : never;

/** The lines a task's code takes in the module, from 1, both ends included. */
export interface TaskSpan {
  readonly taskId: string;
  readonly pointer: string;
  readonly from: number;
  readonly to: number;
}

/** What a document generates: the module, and the table it is held to. */
export interface Generation {
  readonly source: string;
  readonly tasks: readonly SealedTask[];
  readonly spans: readonly TaskSpan[];
  /** Whether it returns a result, recorded in `workflow:output`. */
  readonly workflow: SealedTable["workflow"];
  /** The parameters its code reads: those that aren't sensitive. */
  readonly params: readonly string[];
}

/**
 * The innermost task whose code holds `line` of the module, if any: where
 * a diagnostic of the generated code is, in the document's terms.
 */
export const taskAtLine = (
  spans: readonly TaskSpan[],
  line: number
): TaskSpan | undefined => {
  let inner: TaskSpan | undefined;
  for (const span of spans) {
    const holds = span.from <= line && line <= span.to;
    if (
      holds &&
      (inner === undefined || span.to - span.from < inner.to - inner.from)
    ) {
      inner = span;
    }
  }
  return inner;
};

/**
 * `value` as a literal: `JSON.stringify`, with U+2028 and U+2029 escaped
 * too. It leaves them as they are, and TypeScript and V8 end a line at
 * each, so one raw would shift every later line of the module from the
 * line map (`#line`, `TaskSpan`).
 */
const literal = (value: unknown): string =>
  JSON.stringify(value)
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");

/** `duration`'s milliseconds: the check held it to a time span. */
const msOf = (duration: Duration): number => {
  const ms = durationMs(duration);
  if (ms === undefined) {
    throw new Error(`Not a duration: ${duration}`);
  }
  return ms;
};

/**
 * An expression's code without the parentheses around it, for where it
 * stands as a whole expression (an argument, a value, a condition): the
 * check's code is one parenthesized expression, which needs them only as
 * an operand.
 */
const bare = (code: string): string => code.slice(1, -1);

/**
 * `text` at `depth`, each of its lines (a declaration or an object the
 * printer spread over several) two spaces further in a level. No line
 * break inside a string reaches here, U+2028 and U+2029 included: every
 * string is a literal, escaped (`literal`), and a template's text carries
 * its breaks as escapes too (`@grasp-os/runtime`'s printer).
 */
const indented = (text: string, depth: number): string =>
  text
    .split("\n")
    .map((line) => `${"  ".repeat(depth)}${line}`)
    .join("\n");

/** An ASCII identifier name: what may follow a dot or stand as a key. */
const plainName = /^[A-Za-z_$][\w$]*$/u;

/** `key` as an object literal's key: plain where it can be, never `__proto__`. */
const keyOf = (key: string): string => {
  if (key === "__proto__") {
    return `[${literal(key)}]`;
  }
  return plainName.test(key) ? key : literal(key);
};

/** `.name` where it is a name, `["name"]` otherwise. */
const memberOf = (name: string): string =>
  plainName.test(name) ? `.${name}` : `[${literal(name)}]`;

/** An object literal of `entries`, each `[key, code]`, on one line. */
const objectCode = (entries: readonly (readonly [string, string])[]): string =>
  entries.length === 0
    ? "{}"
    : `{ ${entries.map(([key, code]) => `${keyOf(key)}: ${code}`).join(", ")} }`;

/** A step, with where it is. */
type Placed<S extends Step = Step> = S & { readonly pointer: string };

/** `templates`' literals, if every one is a literal. */
const literalsOf = <Leaf extends object>(
  templates: readonly TemplateOf<Leaf>[]
): Json[] | undefined => {
  const literals: Json[] = [];
  for (const template of templates) {
    if (!("literal" in template)) {
      return undefined;
    }
    literals.push(template.literal);
  }
  return literals;
};

/** What a loop's items' code reads its item by. */
const loopItem = "item";

/** The roots of `ctx` the handler binds, as its expressions read them. */
const contextRoots = ["params", "run", "state", inboxRoot] as const;

/**
 * The `try` around the code being generated that retries, if any: what a
 * call in its list passes as `retry`, `true` or the name of its `when`'s
 * function, which the try declares where it is written (`retriesOf`);
 * and the guards of the tries between it and the call whose catch takes
 * a failure by its `when` (`takesOf`), each declared where its try is.
 * The innermost catch that takes a failure has it before any retry
 * further out, so the call retries only when none of them takes it.
 */
interface Retrying {
  readonly retry: string;
  readonly unless: readonly string[];
}

/** What a call passes as `retry` under `retrying`. */
const retryCode = ({ retry, unless }: Retrying): string => {
  if (unless.length === 0) {
    return retry;
  }
  const holds = [
    ...unless.map((takes) => `!${takes}(error)`),
    ...(retry === "true" ? [] : [`${retry}(error)`]),
  ];
  return `(error: CaughtError) => ${holds.join(" && ")}`;
};

/** A call's options: its step, its retry, and what it keeps. */
const callOptions = (
  step: Step,
  retrying: Retrying | undefined,
  state: readonly (readonly [string, string])[]
): string => {
  const options: (readonly [string, string])[] = [["step", literal(step.id)]];
  // Where a connection's read keeps its file and where a write's
  // attachments come from, as the build seals them: the code names the
  // same, and the host refuses a call that names others.
  if (step.type === "call" && "connection" in step) {
    if (step.into !== undefined) {
      options.push(["into", literal(step.into)]);
    }
    if (step.from !== undefined) {
      options.push(["from", literal(step.from)]);
    }
  }
  if (retrying !== undefined) {
    options.push(["retry", retryCode(retrying)]);
  }
  if (state.length > 0) {
    options.push(["state", `(output) => (${objectCode(state)})`]);
  }
  return objectCode(options);
};

const listed = (items: Iterable<string>): string =>
  `[${[...items].map(literal).join(", ")}]`;

class Generator {
  readonly #workflow: CheckedWorkflow;
  readonly #lines: string[] = [];
  readonly #tasks: SealedTask[] = [];
  /** The slots given out: each value an expression computes has its own. */
  #slots = 0;
  readonly #spans: TaskSpan[] = [];
  readonly #imports = new Set(["defineWorkflow", "v"]);
  readonly #generatedImports = new Set<string>();
  /** The loops around the code being generated, outermost first. */
  #loops: readonly string[] = [];
  /** What the module's bindings declare, as its steps use them. */
  readonly #connectors = new Map<string, Map<string, string>>();
  /** Each connection's operations' member paths (`memberPathsOf`). */
  readonly #memberPaths: ReadonlyMap<string, ReadonlyMap<string, string>>;
  readonly #decisions = new Set<string>();
  readonly #events = new Map<string, Set<string>>();
  /** The actions each files and brain binding's steps take. */
  readonly #files = new Map<string, Set<string>>();
  readonly #brain = new Map<string, Set<string>>();
  /** What each Soul's steps ask of it. */
  readonly #teammates = new Map<string, Set<string>>();
  /** Each App's functions its steps call, member path to function ID. */
  readonly #apps = new Map<string, Map<string, string>>();
  #ai = false;

  constructor(workflow: CheckedWorkflow) {
    this.#workflow = workflow;
    this.#memberPaths = memberPathsOf(workflow.document);
  }

  #line(depth: number, text: string): void {
    this.#lines.push(...indented(text, depth).split("\n"));
  }

  /** The code of the expression at `pointer`, its helpers imported. */
  #expression(pointer: string): string {
    const expression = this.#workflow.expressions.get(pointer);
    if (expression === undefined) {
      throw new Error(`No checked expression at ${pointer}`);
    }
    for (const name of expression.uses) {
      this.#generatedImports.add(`${name} as ${runtimeNames[name]}`);
    }
    return expression.code;
  }

  /** A new slot, for a value an expression computes. */
  #slot(): { slot: number } {
    const slot = this.#slots;
    this.#slots += 1;
    return { slot };
  }

  /**
   * `value`'s code and the template the host holds its value to: with
   * `param`, a connection call's arguments, where a sensitive parameter
   * stands as `param` makes its place.
   */
  #value<Leaf extends object = never>(
    value: Value | undefined,
    pointer: string,
    param?: (name: string) => Leaf,
    around: number | "cursor" = 0
  ): { code: string; template: TemplateOf<Leaf> } {
    if (value === undefined) {
      return { code: "{}", template: { literal: {} } };
    }
    const placeholder = this.#workflow.placeholders.get(pointer);
    if (placeholder !== undefined) {
      if (param === undefined) {
        throw new Error(`No sensitive parameter may stand at ${pointer}`);
      }
      this.#imports.add("sensitiveParam");
      return {
        code: `sensitiveParam(${literal(placeholder)})`,
        template: param(placeholder),
      };
    }
    if (this.#workflow.expressions.has(pointer)) {
      const code = this.#expression(pointer);
      // A cursor is checked as one value after all slots are filled.
      if (around === "cursor") {
        return { code, template: this.#slot() };
      }
      this.#generatedImports.add("expressionValue as $expressionValue");
      return {
        code:
          around > 0
            ? `$expressionValue(${code}, ${around})`
            : `$expressionValue${code}`,
        template: this.#slot(),
      };
    }
    if (value === null || typeof value !== "object") {
      return { code: literal(value), template: { literal: value } };
    }
    const inner = around === "cursor" || around === 0 ? around : around + 1;
    if (isValueList(value)) {
      const items = value.map((item: Value, index) =>
        this.#value(item, pointerJoin(pointer, index), param, inner)
      );
      const literals = literalsOf(items.map(({ template }) => template));
      return {
        code: `[${items.map(({ code }) => code).join(", ")}]`,
        template:
          literals === undefined
            ? { array: items.map(({ template }) => template) }
            : { literal: literals },
      };
    }
    const fields: Readonly<Record<string, Value>> = value;
    const entries = Object.entries(fields).map(
      ([key, item]) =>
        [
          key,
          this.#value(item, pointerJoin(pointer, key), param, inner),
        ] as const
    );
    const literals = literalsOf(entries.map(([, { template }]) => template));
    return {
      code: objectCode(entries.map(([key, { code }]) => [key, code] as const)),
      template:
        literals === undefined
          ? {
              object: entries.map(
                ([key, { template }]) => [key, template] as const
              ),
            }
          : {
              literal: Object.fromEntries(
                entries.map(([key], index) => [key, literals[index] ?? null])
              ),
            },
    };
  }

  /** The descriptor of state key `key`'s declared schema. */
  #descriptorOf(key: string): ValueDescriptor {
    const descriptor = this.#workflow.state.get(key);
    if (descriptor === undefined) {
      throw new Error(`No checked state key ${key}`);
    }
    return descriptor;
  }

  #task(task: Unscoped<SealedTask>): void {
    this.#tasks.push({ ...task, scope: [...this.#loops] });
  }

  /** A step's `if`, if it has one: its condition's code. */
  #guard(step: Placed): string | undefined {
    return step.if === undefined
      ? undefined
      : this.#expression(`${step.pointer}/if`);
  }

  /**
   * A call: with a result, `const <id> = await <call>;`, or with an `if`,
   * `const <id> = <if> ? await <call> : null;`, a skipped step's result
   * `null`; with none, `await <call>;`, inside `if (<if>) { … }`.
   */
  #emitCall(step: Placed, depth: number, call: string): void {
    const guard = this.#guard(step);
    if (stepHasResult(step)) {
      this.#line(
        depth,
        guard === undefined
          ? `const ${step.id} = await ${call};`
          : `const ${step.id} = ${guard} ? await ${call} : null;`
      );
      return;
    }
    if (guard === undefined) {
      this.#line(depth, `await ${call};`);
      return;
    }
    this.#line(depth, `if (${guard}) {`);
    this.#line(depth + 1, `await ${call};`);
    this.#line(depth, "}");
  }

  /** A call step's state: its sealed entries, and each value's code. */
  #state(step: Placed<Extract<Step, { type: "call" | "generate" }>>): {
    sealed: Extract<SealedTask, { kind: "call" }>["state"];
    code: (readonly [string, string])[];
  } {
    const state = Object.entries(step.state ?? {}).map(
      ([key, value]) =>
        [
          key,
          // A value made from the task's result, which the isolate computes.
          this.#value(value, `${step.pointer}/state/${key}`),
        ] as const
    );
    return {
      sealed:
        state.length === 0
          ? undefined
          : Object.fromEntries(
              state.map(([key, { template }]) => [
                key,
                { template, value: z.json().parse(this.#descriptorOf(key)) },
              ])
            ),
      code: state.map(([key, { code }]) => [key, code] as const),
    };
  }

  #call(
    step: Placed<Extract<Step, { type: "call" }>>,
    retrying: Retrying | undefined,
    depth: number
  ): void {
    const pointer = `${step.pointer}/args`;
    const state = this.#state(step);
    let args: string;
    let call: SealedCall;
    let member: string;
    if ("connection" in step) {
      // The one call whose arguments may pass a sensitive parameter.
      const { code, template } = this.#value(step.args, pointer, (name) => ({
        param: name,
      }));
      args = code;
      call = {
        name: "grasp.connector",
        binding: step.connection,
        operation: step.action,
        arguments: template,
        ...(step.into === undefined ? {} : { into: step.into }),
        ...(step.from === undefined ? {} : { from: step.from }),
      };
      // The member path as an App's member reads (`memberPathsOf`:
      // `read-attachment` is `readAttachment`), mapped in the declaration
      // to the operation the host gets.
      const path = (
        this.#memberPaths.get(step.connection)?.get(step.action) ?? step.action
      ).split(".");
      const actions =
        this.#connectors.get(step.connection) ?? new Map<string, string>();
      actions.set(path.join("."), step.action);
      this.#connectors.set(step.connection, actions);
      member = `ctx.connections${memberOf(step.connection)}${path
        .map((segment) => memberOf(segment))
        .join("")}`;
    } else if ("app" in step) {
      const declared = this.#workflow.document.bindings?.apps?.[step.app];
      if (declared === undefined) {
        throw new Error(`No App binding ${step.app}`);
      }
      const { code, template } = this.#value(step.args, pointer);
      args = code;
      call = {
        name: "grasp.app",
        binding: step.app,
        app: declared.app,
        function: step.function,
        arguments: template,
      };
      const path = declared.functions[step.function] ?? "";
      const functions = this.#apps.get(step.app) ?? new Map<string, string>();
      functions.set(path, step.function);
      this.#apps.set(step.app, functions);
      member = `ctx.apps${memberOf(step.app)}${path
        .split(".")
        .map((segment) => memberOf(segment))
        .join("")}`;
    } else if ("teammate" in step) {
      const declared =
        this.#workflow.document.bindings?.teammates?.[step.teammate];
      if (declared === undefined) {
        throw new Error(`No Soul binding ${step.teammate}`);
      }
      const { code, template } = this.#value(step.args, pointer);
      args = code;
      call = {
        name: "grasp.teammate",
        binding: step.teammate,
        teammate: teammateIdSchema.parse(declared.teammate),
        operation: step.action,
        arguments: template,
      };
      const asked = this.#teammates.get(step.teammate) ?? new Set<string>();
      asked.add(step.action);
      this.#teammates.set(step.teammate, asked);
      member = `ctx.teammates${memberOf(step.teammate)}${memberOf(step.action)}`;
    } else {
      const { code, template } = this.#value(step.args, pointer);
      args = code;
      ({ call, member } = this.#resourceCall(step, template));
    }
    this.#task({
      id: step.id,
      kind: "call",
      pointer: step.pointer,
      steps: ["task"],
      call,
      ...(step.timeout === undefined ? {} : { timeoutMs: msOf(step.timeout) }),
      ...(state.sealed === undefined ? {} : { state: state.sealed }),
    });
    this.#emitCall(
      step,
      depth,
      `${member}(${args}, ${callOptions(step, retrying, state.code)})`
    );
  }

  /**
   * A call on the run's files or the Brain, `ctx.files.<alias>.<action>`
   * or `ctx.brain.<alias>.<action>` (`.skills.select`): an action
   * of the format's own fixed list, sealed as its call, and declared.
   */
  #resourceCall(
    step: Exclude<
      Extract<Step, { type: "call" }>,
      { connection: string } | { app: string } | { teammate: string }
    >,
    args: Template
  ): { call: SealedCall; member: string } {
    const [kind, alias, actions] =
      "files" in step
        ? (["files", step.files, this.#files] as const)
        : (["brain", step.brain, this.#brain] as const);
    const declared = actions.get(alias) ?? new Set<string>();
    declared.add(step.action);
    actions.set(alias, declared);
    return {
      call:
        "files" in step
          ? {
              name: "grasp.files",
              binding: alias,
              operation: step.action,
              arguments: args,
            }
          : {
              name: "grasp.brain",
              binding: alias,
              operation: step.action,
              arguments: args,
            },
      // A Brain action's path, `skills.select`, is a member of a member.
      member: `ctx.${kind}${memberOf(alias)}${step.action
        .split(".")
        .map(memberOf)
        .join("")}`,
    };
  }

  #generate(
    step: Placed<Extract<Step, { type: "generate" }>>,
    retrying: Retrying | undefined,
    depth: number
  ): void {
    const instructions = this.#value(
      step.instructions,
      `${step.pointer}/instructions`
    );
    const input = this.#value(step.input, `${step.pointer}/input`);
    const answer = this.#workflow.answers.get(step.pointer);
    if (answer === undefined) {
      throw new Error(`No checked answer schema at ${step.pointer}`);
    }
    const state = this.#state(step);
    this.#ai = true;
    this.#task({
      id: step.id,
      kind: "call",
      pointer: step.pointer,
      steps: ["task"],
      call: {
        name: "grasp.model",
        binding: aiAlias,
        instructions: instructions.template,
        input: input.template,
        // The descriptor as the JSON it is sealed as.
        outputSchema: z.json().parse(answer),
      },
      ...(step.timeout === undefined ? {} : { timeoutMs: msOf(step.timeout) }),
      ...(state.sealed === undefined ? {} : { state: state.sealed }),
    });
    const request = objectCode([
      ["instructions", instructions.code],
      ["input", input.code],
    ]);
    this.#emitCall(
      step,
      depth,
      `ctx.ai.generate(${request}, ${callOptions(step, retrying, state.code)})`
    );
  }

  /**
   * A decision: the SDK records whom it asks, what and on what in its
   * `enter` step, which the host matches against the sealed templates and
   * asks; its `task` step opens it and waits for the answer,
   * `{ timedOut: true }` once its timeout passed. Its timeout is sealed
   * (with none, the host waits until the run's own deadline); the one the
   * code passes is the SDK's, never the host's.
   */
  #decide(
    step: Placed<Extract<Step, { type: "decide" }>>,
    depth: number
  ): void {
    const recipients = this.#value(
      step.recipients,
      `${step.pointer}/recipients`
    );
    const prompt = this.#value(step.prompt, `${step.pointer}/prompt`);
    const input = this.#value(step.input, `${step.pointer}/input`);
    this.#decisions.add(step.decision);
    this.#task({
      id: step.id,
      kind: "call",
      pointer: step.pointer,
      steps: ["enter", "task"],
      call: {
        name: "grasp.decision",
        binding: step.decision,
        recipients: recipients.template,
        prompt: prompt.template,
        input: input.template,
        ...(step.timeout === undefined
          ? {}
          : { timeoutMs: msOf(step.timeout) }),
      },
    });
    const request = objectCode([
      ["recipients", recipients.code],
      ["prompt", prompt.code],
      ["input", input.code],
      ...(step.timeout === undefined
        ? []
        : [["timeout", literal(step.timeout)] as const]),
    ]);
    this.#emitCall(
      step,
      depth,
      `ctx.decisions${memberOf(step.decision)}.ask(${request}, { step: ${literal(step.id)} })`
    );
  }

  /**
   * An event wait: a task of its own (`listen`) whose task step waits for
   * the first event of its sealed binding and types sent to the run,
   * its timeout sealed beside them. The host decides what it takes and
   * until when from the table alone, and answers `{ timedOut: true }` past
   * its timeout; the request the code passes is for its reader. With a
   * `match`, the SDK records the value it matches in its `enter` step
   * (`{ key }`), which the host holds to the sealed template and matches
   * events by.
   */
  #waitForEvent(step: Placed<WaitForEventStep>, depth: number): void {
    const { events, eventType, match } = step;
    const types = typeof eventType === "string" ? [eventType] : [...eventType];
    const equals =
      match === undefined
        ? undefined
        : this.#value(match.equals, `${step.pointer}/match/equals`);
    const declared = this.#events.get(events) ?? new Set();
    for (const type of types) {
      declared.add(type);
    }
    this.#events.set(events, declared);
    this.#task({
      id: step.id,
      kind: "listen",
      pointer: step.pointer,
      steps: equals === undefined ? ["task"] : ["enter", "task"],
      listen: {
        binding: events,
        filters: types.map((each) => ({ type: each })),
        ...(match === undefined || equals === undefined
          ? {}
          : { match: { field: match.field, equals: equals.template } }),
      },
      timeoutMs: msOf(step.timeout),
    });
    const request = objectCode([
      ["type", literal(eventType)],
      ...(match === undefined || equals === undefined
        ? []
        : [
            [
              "match",
              objectCode([
                ["field", literal(match.field)],
                ["equals", equals.code],
              ]),
            ] as const,
          ]),
      ["timeout", literal(step.timeout)],
    ]);
    this.#emitCall(
      step,
      depth,
      `ctx.events${memberOf(events)}.waitFor(${request}, { step: ${literal(step.id)} })`
    );
  }

  #wait(step: Placed<Extract<Step, { type: "wait" }>>, depth: number): void {
    if ("for" in step) {
      this.#task({
        id: step.id,
        kind: "wait",
        pointer: step.pointer,
        steps: ["task"],
        milliseconds: msOf(step.for),
      });
      this.#emitCall(
        step,
        depth,
        `ctx.sleep(${literal(step.for)}, { step: ${literal(step.id)} })`
      );
      return;
    }
    const code = this.#expression(`${step.pointer}/until`);
    this.#task({
      id: step.id,
      kind: "call",
      pointer: step.pointer,
      steps: ["enter", "task"],
      call: { name: "grasp.sleepUntil", timestamp: this.#slot() },
    });
    this.#emitCall(
      step,
      depth,
      `ctx.sleepUntil(${bare(code)}, { step: ${literal(step.id)} })`
    );
  }

  /** `then` inside `if (<if>) { … }` when `step` has an `if`. */
  #guarded(step: Placed, depth: number, then: (depth: number) => void): void {
    const guard = this.#guard(step);
    if (guard === undefined) {
      then(depth);
      return;
    }
    this.#line(depth, `if (${guard}) {`);
    then(depth + 1);
    this.#line(depth, "}");
  }

  /** An `if` step: no task of its own, its flow the code's. */
  #if(
    step: Placed<Extract<Step, { type: "if" }>>,
    retrying: Retrying | undefined,
    depth: number
  ): void {
    this.#guarded(step, depth, (inner) => {
      const code = this.#expression(`${step.pointer}/condition`);
      this.#line(inner, `if (${bare(code)}) {`);
      this.#list(step.then, `${step.pointer}/then`, retrying, inner + 1);
      if (step.else !== undefined) {
        this.#line(inner, "} else {");
        this.#list(step.else, `${step.pointer}/else`, retrying, inner + 1);
      }
      this.#line(inner, "}");
    });
  }

  /** All slots share one depth and entry budget, including the cursor's own containers. */
  #cursor(value: Value, pointer: string): string {
    this.#generatedImports.add("expressionValue as $expressionValue");
    const { code } = this.#value(value, pointer, undefined, "cursor");
    return `$expressionValue(${code})`;
  }

  #openLoop(
    step: Placed<Extract<Step, { type: "forEach" | "repeat" }>>,
    depth: number
  ): void {
    if (step.type === "repeat") {
      // Read the outer current before the for binding shadows it.
      const initial = this.#cursor(
        step.initial ?? null,
        `${step.pointer}/initial`
      );
      const name = `$$${step.id}`;
      this.#line(depth, `const ${name}_init = ${initial};`);
      this.#line(
        depth,
        `for (let current: any = ${name}_init, ${name}_turn = 0; ; ) {`
      );
      this.#line(depth + 1, `itemsOf.repeat(${name}_turn++);`);
      return;
    }
    const items = this.#expression(`${step.pointer}/items`);
    const holds =
      step.while === undefined
        ? undefined
        : this.#expression(`${step.pointer}/while`);
    const list = `itemsOf(${bare(items)})`;
    if (this.#loops.length === 0) {
      this.#line(depth, `for (const ${loopItem} of ${list}) {`);
    } else {
      // Inside another loop, its items read the outer `item`, which the
      // `for` binding would shadow (and hold uninitialized) as they are
      // evaluated: they are taken first, under a name no step, root or
      // import has (`$$<id>`: a step's ID starts with a letter, and an
      // import such as `$own` has one `$`).
      this.#line(depth, `const $$${step.id} = ${list};`);
      this.#line(depth, `for (const ${loopItem} of $$${step.id}) {`);
    }
    if (holds !== undefined) {
      this.#line(depth + 1, `if (!${holds}) break;`);
    }
  }

  #loop(
    step: Placed<Extract<Step, { type: "forEach" | "repeat" }>>,
    retrying: Retrying | undefined,
    depth: number
  ): void {
    // Keep the array type so map and reduce contextually type callbacks.
    // Neither "$" nor "_" can occur in a step ID or a try's guard name.
    const collected = `$$${step.id}_out`;
    if (step.collect !== undefined && step.if !== undefined) {
      // A literal false guard would otherwise narrow the list to null
      // and make a later optional map or reduce fail to compile.
      this.#line(depth, `let ${step.id} = null as readonly any[] | null;`);
    }
    this.#guarded(step, depth, (inner) => {
      if (step.collect !== undefined) {
        this.#line(inner, `const ${collected}: any[] = [];`);
      }
      const around = this.#loops;
      this.#task({
        id: step.id,
        kind: step.type === "repeat" ? "repeat" : "for",
        pointer: step.pointer,
        steps: [],
      });
      this.#generatedImports.add(loopImport);
      this.#openLoop(step, inner);
      this.#loops = [...around, step.id];
      this.#list(step.do, `${step.pointer}/do`, retrying, inner + 1);
      this.#loops = around;
      if (step.collect !== undefined) {
        const { code } = this.#value(
          step.collect,
          `${step.pointer}/collect`,
          undefined,
          1
        );
        this.#line(inner + 1, `${collected}.push(${code});`);
      }
      if (step.type === "repeat") {
        const until = this.#expression(`${step.pointer}/until`);
        this.#line(inner + 1, `if (${bare(until)}) break;`);
        if (step.next !== undefined) {
          const next = this.#cursor(step.next, `${step.pointer}/next`);
          this.#line(inner + 1, `current = ${next};`);
        }
      }
      this.#line(inner, "}");
      if (step.collect !== undefined) {
        const annotation = step.type === "repeat" ? ": readonly any[]" : "";
        const target =
          step.if === undefined ? `const ${step.id}${annotation}` : step.id;
        this.#line(inner, `${target} = Object.freeze(${collected});`);
      }
    });
  }

  /** A try's catch, as sealed: its code, its `when`'s slot, its retry. */
  #sealedCatch(step: Placed<TryStep>): {
    sealed: SealedCatch;
    when: string | undefined;
  } {
    const { code, retry } = step.catch;
    const when =
      step.catch.when === undefined
        ? undefined
        : this.#expression(`${step.pointer}/catch/when`);
    return {
      sealed: {
        ...(code === undefined ? {} : { code }),
        ...(when === undefined ? {} : { when: this.#slot().slot }),
        ...(retry === undefined
          ? {}
          : {
              retry: {
                attempts: retry.attempts,
                delayMs: msOf(retry.delay),
                backoff: retry.backoff,
              },
            }),
      },
      when,
    };
  }

  /**
   * A try: a JavaScript `try`, whose `catch` reads the failure as `error`
   * (`caughtError`: frozen data) and throws it on unless its code and
   * `when` hold. A call in its list that its retry covers passes `retry`
   * (`#callOptions`), which the host holds to the sealed policy.
   */
  #try(
    step: Placed<TryStep>,
    retrying: Retrying | undefined,
    depth: number
  ): void {
    const { sealed, when } = this.#sealedCatch(step);
    this.#task({
      id: step.id,
      kind: "try",
      pointer: step.pointer,
      steps: [],
      catch: sealed,
    });
    // The check allows one retrying try around a step: this one, if it
    // retries, or the one around it. Its `when` is a function written where
    // the try is, so it reads that place's `item`, whatever loop a call in
    // its list stands in.
    const { retry } = step.catch;
    const retryWhen =
      retry?.when === undefined
        ? undefined
        : this.#expression(`${step.pointer}/catch/retry/when`);
    // A retry runs only for a failure its catch would take: the catch's
    // `when` with the retry's own, so a failure the catch then throws on
    // is never tried again first. Its code filter is the host's to hold.
    const retryHolds = [
      ...(when === undefined ? [] : [when]),
      ...(retryWhen === undefined ? [] : [retryWhen]),
    ];
    const guard = retriesByGuard(step);
    const takes = takesByGuard(step, retrying !== undefined);
    const conditions = [
      ...(step.catch.code === undefined
        ? []
        : [`error.code === ${literal(step.catch.code)}`]),
      ...(when === undefined ? [] : [when]),
    ];
    let inner = retrying;
    if (retry !== undefined) {
      inner = { retry: guard ? retriesOf(step.id) : "true", unless: [] };
    } else if (retrying !== undefined && takes) {
      inner = { ...retrying, unless: [...retrying.unless, takesOf(step.id)] };
    }
    this.#guarded(step, depth, (at) => {
      if (guard) {
        this.#imports.add("type CaughtError");
        this.#line(
          at,
          `const ${retriesOf(step.id)} = (error: CaughtError) => Boolean(${retryHolds.length === 1 ? bare(retryHolds[0] ?? "") : retryHolds.join(" && ")});`
        );
      }
      if (takes) {
        // Whether this catch takes a failure: its code and its `when`, as
        // its `catch` below decides, read where the try is written.
        this.#imports.add("type CaughtError");
        this.#line(
          at,
          `const ${takesOf(step.id)} = (error: CaughtError) => Boolean(${conditions.join(" && ")});`
        );
      }
      this.#line(at, "try {");
      this.#list(step.try, `${step.pointer}/try`, inner, at + 1);
      // `caughtError` throws on what no catch may take, so even a catch of
      // everything ends the run with it.
      this.#generatedImports.add("caughtError");
      this.#line(at, "} catch (thrown) {");
      if (conditions.length === 0 && step.catch.do === undefined) {
        this.#line(at + 1, "caughtError(thrown);");
        this.#line(at, "}");
        return;
      }
      this.#line(at + 1, "const error = caughtError(thrown);");
      if (conditions.length > 0) {
        this.#line(at + 1, `if (!(${conditions.join(" && ")})) throw thrown;`);
      }
      if (step.catch.do !== undefined) {
        this.#list(step.catch.do, `${step.pointer}/catch/do`, retrying, at + 1);
      }
      this.#line(at, "}");
    });
  }

  #raise(step: Placed<Extract<Step, { type: "raise" }>>, depth: number): void {
    this.#task({
      id: step.id,
      kind: "raise",
      pointer: step.pointer,
      steps: [],
      error: {
        code: step.error.code,
        message: step.error.message,
        ...(step.error.details === undefined
          ? {}
          : { details: z.json().parse(step.error.details) }),
      },
    });
    this.#imports.add("KnownError");
    const { code, message, details } = step.error;
    const parts = [code, message, ...(details === undefined ? [] : [details])];
    this.#guarded(step, depth, (at) => {
      this.#line(at, `throw new KnownError(${parts.map(literal).join(", ")});`);
    });
  }

  /**
   * An early end: the handler's own `return`, which no `try` or loop
   * around it holds back, once `ctx.end` journaled that the run ended here.
   */
  #end(step: Placed<Extract<Step, { type: "end" }>>, depth: number): void {
    this.#task({
      id: step.id,
      kind: "end",
      pointer: step.pointer,
      steps: ["task"],
    });
    const code =
      step.result === undefined
        ? "null"
        : this.#value(step.result, `${step.pointer}/result`).code;
    this.#guarded(step, depth, (at) => {
      this.#line(
        at,
        `return await ctx.end(${code}, { step: ${literal(step.id)} });`
      );
    });
  }

  /**
   * A prepared value: a `const` of its code, with no task, as nothing of it
   * is the host's to hold. Its type is `any`, as every value generated code
   * reads (`Read`): expression-scope.ts types what reads it.
   */
  #prepare(
    step: Placed<Extract<Step, { type: "value" }>>,
    depth: number
  ): void {
    const guard = this.#guard(step);
    const { code } = this.#value(step.value, `${step.pointer}/value`);
    this.#line(
      depth,
      `const ${step.id}: any = ${guard === undefined ? code : `${guard} ? ${code} : null`};`
    );
  }

  #step(
    step: Step,
    pointer: string,
    retrying: Retrying | undefined,
    depth: number
  ): void {
    const from = this.#lines.length + 1;
    switch (step.type) {
      case "call": {
        this.#call({ ...step, pointer }, retrying, depth);
        break;
      }
      case "generate": {
        this.#generate({ ...step, pointer }, retrying, depth);
        break;
      }
      case "decide": {
        this.#decide({ ...step, pointer }, depth);
        break;
      }
      case "forEach":
      case "repeat": {
        this.#loop({ ...step, pointer }, retrying, depth);
        break;
      }
      case "wait": {
        this.#wait({ ...step, pointer }, depth);
        break;
      }
      case "waitForEvent": {
        this.#waitForEvent({ ...step, pointer }, depth);
        break;
      }
      case "if": {
        this.#if({ ...step, pointer }, retrying, depth);
        break;
      }
      case "try": {
        this.#try({ ...step, pointer }, retrying, depth);
        break;
      }
      case "raise": {
        this.#raise({ ...step, pointer }, depth);
        break;
      }
      case "end": {
        this.#end({ ...step, pointer }, depth);
        break;
      }
      case "value": {
        this.#prepare({ ...step, pointer }, depth);
        break;
      }
      default: {
        step satisfies never;
      }
    }
    this.#spans.push({
      taskId: step.id,
      pointer,
      from,
      to: this.#lines.length,
    });
  }

  #list(
    steps: readonly Step[],
    pointer: string,
    retrying: Retrying | undefined,
    depth: number
  ): void {
    for (const [index, step] of steps.entries()) {
      this.#step(step, `${pointer}/${index}`, retrying, depth);
    }
  }

  /** The module's `bindings`: what its steps use, as `ctx` names it. */
  #bindingsCode(): string | undefined {
    const kinds: (readonly [string, string])[] = [];
    if (this.#ai) {
      kinds.push(["model", "true"]);
    }
    if (this.#connectors.size > 0) {
      kinds.push([
        "connectors",
        objectCode(
          [...this.#connectors].map(([alias, actions]) => [
            alias,
            objectCode(
              [...actions].map(([path, operation]) => [
                path,
                literal(operation),
              ])
            ),
          ])
        ),
      ]);
    }
    if (this.#apps.size > 0) {
      kinds.push([
        "apps",
        objectCode(
          [...this.#apps].map(([alias, functions]) => [
            alias,
            objectCode([...functions].map(([path, id]) => [path, literal(id)])),
          ])
        ),
      ]);
    }
    if (this.#decisions.size > 0) {
      kinds.push(["decisions", listed(this.#decisions)]);
    }
    if (this.#events.size > 0) {
      kinds.push([
        "events",
        objectCode(
          [...this.#events].map(([alias, types]) => [alias, listed(types)])
        ),
      ]);
    }
    for (const [kind, held] of [
      ["files", this.#files],
      ["brain", this.#brain],
      ["teammates", this.#teammates],
    ] as const) {
      if (held.size > 0) {
        kinds.push([
          kind,
          objectCode(
            [...held].map(([alias, actions]) => [alias, listed(actions)])
          ),
        ]);
      }
    }
    return kinds.length === 0 ? undefined : objectCode(kinds);
  }

  generate(): Generation {
    const { document, contract } = this.#workflow;
    const params = Object.entries(document.params ?? {}).flatMap(
      ([name, param]) => {
        const type = contract.params.get(name);
        return !isSensitive(param) && type !== undefined
          ? [
              [
                name,
                `{ label: ${literal(param.label)}, type: ${validatorSource(type)} }`,
              ] as const,
            ]
          : [];
      }
    );
    this.#list(document.steps, "/steps", undefined, 2);
    if (document.result === undefined) {
      this.#line(2, "return null;");
    } else {
      const { code } = this.#value(document.result, "/result");
      this.#line(2, `return ${code};`);
    }
    const roots = contextRoots.filter((root) => this.#workflow.roots.has(root));
    const bindings = this.#bindingsCode();
    const state = [...this.#workflow.state.keys()].map(
      (key) => [key, validatorSource(this.#descriptorOf(key))] as const
    );
    // A declaration in `v` may take lines of its own: each counts.
    const prelude = [
      "// Generated from a workflow/1 document on every save: not edited by hand.",
      `import { ${[...this.#imports, ...this.#generatedImports].toSorted().join(", ")} } from ${literal(generatedImport)};`,
      "",
      "export default defineWorkflow({",
      indented(`args: ${validatorSource(contract.args)},`, 1),
      ...(document.returns === undefined
        ? []
        : [indented(`returns: ${validatorSource(contract.returns)},`, 1)]),
      ...(params.length === 0
        ? []
        : [indented(`params: ${objectCode(params)},`, 1)]),
      ...(state.length === 0
        ? []
        : [indented(`state: ${objectCode(state)},`, 1)]),
      ...(bindings === undefined ? [] : [`  bindings: ${bindings},`]),
      "  handler: async (ctx, args) => {",
      ...(this.#generatedImports.has(loopImport)
        ? ["    const itemsOf = $loopItems();"]
        : []),
      ...(roots.length === 0
        ? []
        : [`    const { ${roots.join(", ")} } = ctx;`]),
    ]
      .join("\n")
      .split("\n");
    const offset = prelude.length;
    return {
      source: [...prelude, ...this.#lines, "  },", "});", ""].join("\n"),
      tasks: this.#tasks,
      spans: this.#spans.map((span) => ({
        ...span,
        from: span.from + offset,
        to: span.to + offset,
      })),
      workflow: { output: document.returns !== undefined },
      params: params.map(([name]) => name),
    };
  }
}

/**
 * Generates `checked` as a workflow's module and the table it is held to.
 * Deterministic: the same document makes the same module.
 */
export const generateWorkflow = (checked: CheckedWorkflow): Generation =>
  new Generator(checked).generate();
