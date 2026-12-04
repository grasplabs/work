import { renderToolSignature } from "@earendil-works/pi-codemode/declarations";
import type { CodemodeJsonSchema } from "@earendil-works/pi-codemode/portable";
import { compile } from "@earendil-works/pi-schema";
import type { Schema, Static, Validator } from "@earendil-works/pi-schema";
import { formats } from "@earendil-works/pi-schema/formats";
import { log } from "@grasp-os/shared/log";

import { auditToolCall, requireOpenRun } from "./agent-scope.ts";
import type { AgentScope } from "./agent-scope.ts";

// What the chat's agent can do, one definition per capability: its name,
// what it takes and answers as JSON Schema, who may call it, and what it
// runs. A capability the chat's code may call is `env.<name>(input)` there,
// with one object argument; one the model may call is a tool of its own
// (agent-tools.ts), from this same definition. What the model reads of the
// ones its code calls, the declarations `readApi` hands over, is rendered
// from these schemas (`declarationsOf`), never written by hand beside them.
// Each method still parses its own input again as it did (its Zod schema):
// the schema here is what the model is told and what crosses the boundary.

/** Records that a call left the agent knowing the content at `path` whose SHA-256 is `hash`. */
export type Know = (path: string, hash: string) => void;

/** Where one call of a capability runs: the chat's object's env, and whom it acts for in which run. */
export interface CapabilityCall {
  env: Env;
  scope: AgentScope;
}

/** What a call of a capability knows of the turn it runs in. */
export interface CapabilityTurn {
  /** Throws once the turn was stopped: called before each later effect. */
  guard: () => void;
  /**
   * Records a file's content the call leaves the agent knowing, with the
   * tool call's result (agent-tools.ts `filesKnownIn`); a code run's result
   * keeps none.
   */
  know?: Know;
  /**
   * The files of App drafts the agent knew as it last read or wrote them
   * in this chat, by key, each with the SHA-256 of its content
   * (agent-tools.ts `filesKnownIn`).
   */
  known: Map<string, string>;
}

/**
 * Who may call a capability: the model, as a tool of its own, and the
 * chat's code, in `env`. Said by each capability, never assumed: what
 * code calls, it can hand on to Apps, workflows and connections where no
 * pin of the chat follows it, so only what its code may read is in `env`.
 */
export type Caller = "model" | "code";

/** One thing the chat's agent can do. */
export interface Capability<P extends Schema = Schema> {
  /**
   * Its name: `env.<name>` in the chat's code, and the tool's name where
   * the model calls it. A JavaScript identifier, one of its kind.
   */
  name: string;
  /** What it does, as the model reads it. */
  description: string;
  /** What it takes: one object of plain JSON data, checked before it runs. */
  parameters: P;
  /** What it answers, checked as it answers. */
  returns: Schema;
  /** Who may call it. */
  callers: readonly Caller[];
  /**
   * `"parallel"` for a tool the model calls that only reads, independent
   * of any other call, so a round of such calls runs them together
   * (chat-agent.ts `roundTools`); left out, it is sequential.
   */
  executionMode?: "parallel";
  run: (
    call: CapabilityCall,
    input: Static<P>,
    turn: CapabilityTurn
  ) => Promise<unknown>;
}

/**
 * A capability, its `run` typed by what its `parameters` take as it is
 * defined, kept beside capabilities of other parameters.
 */
export const defineCapability = <P extends Schema>(
  defined: Capability<P>
): Capability => defined;

/** Whether `caller` may call `of`. */
export const callableBy = (of: Capability, caller: Caller): boolean =>
  of.callers.includes(caller);

/** Most problems a refused input's message names. */
const maxProblemsNamed = 5;

const validators = new WeakMap<Schema, Validator>();

/** `schema`'s compiled check, compiled once. */
const validatorOf = (schema: Schema): Validator => {
  const known = validators.get(schema);
  if (known !== undefined) {
    return known;
  }
  const made = compile(schema, { formats });
  validators.set(schema, made);
  return made;
};

/**
 * Where `value` holds something that isn't plain JSON data (a typed array,
 * a stream, a date, a map, a function), as a JSON Pointer; undefined for
 * none. Checked before anything reads it: such a value would make the
 * text of the JSON it stands for many times its own size.
 */
const notPlainAt = (value: unknown): string | undefined => {
  const open: { at: string; value: unknown }[] = [{ at: "", value }];
  for (let next = open.pop(); next !== undefined; next = open.pop()) {
    const { at, value: held } = next;
    if (held === null || typeof held !== "object") {
      if (typeof held === "function" || typeof held === "symbol") {
        return at;
      }
      if (typeof held === "bigint") {
        return at;
      }
      continue;
    }
    const prototype: unknown = Object.getPrototypeOf(held);
    if (Array.isArray(held)) {
      if (prototype !== Array.prototype) {
        return at;
      }
      for (const [index, item] of held.entries()) {
        open.push({ at: `${at}/${index}`, value: item });
      }
      continue;
    }
    if (prototype !== Object.prototype && prototype !== null) {
      return at;
    }
    for (const [key, item] of Object.entries(held)) {
      open.push({ at: `${at}/${key}`, value: item });
    }
  }
  return undefined;
};

/**
 * Why `args` aren't what capability `of` takes (nothing at all counts as
 * `{}`), as a short refusal naming where each problem is and what it
 * breaks, and never a value: pi's own would quote the whole input back
 * (every file of a refused `writeFile`), past what a result may hold.
 * Undefined for input it takes.
 */
const refusalOf = (of: Capability, args: unknown): string | undefined => {
  const input = args ?? {};
  const unplain = notPlainAt(input);
  if (unplain !== undefined) {
    return `${of.name} refused its input:\n- ${unplain === "" ? "the input" : unplain}: not JSON data (text, numbers, true or false, null, lists and objects only)`;
  }
  const validator = validatorOf(of.parameters);
  if (validator.check(input)) {
    return undefined;
  }
  const problems = validator
    .errors(input)
    .slice(0, maxProblemsNamed)
    .map(
      ({ path, message }) => `- ${path === "" ? "the input" : path}: ${message}`
    );
  return [`${of.name} refused its input:`, ...problems].join("\n");
};

/**
 * `args` as capability `of` takes them, or the refusal of what it doesn't
 * take: where the model calls it as a tool of its own, before its call
 * runs (agent-tools.ts).
 */
export const checkedInput = (of: Capability, args: unknown): unknown => {
  const refusal = refusalOf(of, args);
  if (refusal !== undefined) {
    throw new Error(refusal);
  }
  return args ?? {};
};

/**
 * What `of` answered, once it is what its `returns` declares: an answer
 * that isn't is the platform's fault, never the caller's, and reaches the
 * caller as a failure, as pi refuses a tool's structured output that
 * doesn't match its schema.
 */
const answered = (of: Capability, answer: unknown): unknown => {
  const validator = validatorOf(of.returns);
  if (validator.check(answer)) {
    return answer;
  }
  log.error("agent.capability_answer_invalid", {
    capability: of.name,
    problems: validator
      .errors(answer)
      .slice(0, maxProblemsNamed)
      .map(({ path, message }) => `${path}: ${message}`)
      .join("; "),
  });
  throw new Error(`${of.name} failed: its answer wasn't what it declares.`);
};

/**
 * Runs one call of `of`, from code, with `args`. Input it doesn't take is
 * refused as any call is: counted with its run, which must still be open
 * and not revoked (`requireOpenRun`), and recorded under the capability's
 * name (`auditToolCall`), then refused, saying where.
 */
export const runCapability = async (
  of: Capability,
  call: CapabilityCall,
  args: unknown,
  turn: CapabilityTurn
): Promise<unknown> => {
  const refusal = refusalOf(of, args);
  if (refusal !== undefined) {
    await requireOpenRun(call.env, call.scope, of.name);
    await auditToolCall(
      call.env,
      call.scope,
      { method: of.name },
      { outcome: "refused", reason: "agent.input_invalid" }
    );
    throw new Error(refusal);
  }
  return answered(of, await of.run(call, args ?? {}, turn));
};

/**
 * Runs one call of `of` the model made as a tool of its own, its input
 * checked already (`checkedInput`), its answer checked as `runCapability`
 * checks it.
 */
export const runDirect = async (
  of: Capability,
  call: CapabilityCall,
  input: unknown,
  turn: CapabilityTurn
): Promise<unknown> => answered(of, await of.run(call, input, turn));

/** A pi-schema schema as the JSON Schema it is, as the renderer reads it. */
const jsonSchemaOf = (schema: Schema): CodemodeJsonSchema => schema;

/**
 * `text` as a doc comment, each line of it a line of the comment, indented
 * by `indent`, a `*\/` in it never ending the comment.
 */
const docComment = (text: string, indent: string): string[] => [
  `${indent}/**`,
  ...text
    .replaceAll("*/", "*\\/")
    .split("\n")
    .map((line) => `${indent} * ${line}`.trimEnd()),
  `${indent} */`,
];

/**
 * The declarations of the capabilities of `capabilities` the chat's code
 * calls, with what `intro` says first, then the names of those the model
 * calls only as tools of their own: members of `env`, each with its
 * description as its doc comment, rendered from its schemas.
 */
export const declarationsOf = (
  intro: string,
  capabilities: readonly Capability[]
): string => {
  const tools = capabilities
    .filter((each) => !callableBy(each, "code"))
    .map(({ name }) => name);
  return [
    ...docComment(
      tools.length === 0
        ? intro
        : `${intro}\n\nYour tools ${tools.join(", ")} are of this API too: call them as tools, never in code.`,
      ""
    ),
    "interface Env {",
    ...capabilities.flatMap((each) =>
      callableBy(each, "code")
        ? [
            ...docComment(each.description, "  "),
            ...renderToolSignature({
              name: each.name,
              inputSchema: jsonSchemaOf(each.parameters),
              outputSchema: jsonSchemaOf(each.returns),
            })
              .split("\n")
              .map((line) => `  ${line}`),
          ]
        : []
    ),
    "}",
  ].join("\n");
};
