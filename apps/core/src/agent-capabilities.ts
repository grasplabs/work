import { renderToolSignature } from "@earendil-works/pi-codemode/declarations";
import type { CodemodeJsonSchema } from "@earendil-works/pi-codemode/portable";
import { compile } from "@earendil-works/pi-schema";
import type { Schema, Static, Validator } from "@earendil-works/pi-schema";
import { formats } from "@earendil-works/pi-schema/formats";
import { log } from "@grasp-os/shared/log";
import { rpcCopyNodeBounds } from "@grasp-os/shared/rpc-accounting";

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

/** The most values one call's input may hold: as many as one message of a session (rpc-accounting.ts). */
const maxInputNodes = rpcCopyNodeBounds.maxMessageNodes;

/** A list or an object the walk is in, and how far. */
interface Within {
  /** Its key in what holds it; none for the input itself. */
  readonly key: string | undefined;
  readonly list: readonly unknown[] | undefined;
  readonly object: object | undefined;
  readonly keys: readonly string[];
  next: number;
}

/** Why input isn't plain JSON data, and where. */
interface NotPlain {
  at: string;
  why: string;
}

const notJson =
  "not JSON data (text, numbers, true or false, null, lists and objects only)";

/**
 * Where `value` holds something that isn't plain JSON data, and why: a
 * typed array, a stream, a date, a map, a function; a list with holes; or
 * more than {@link maxInputNodes} values in all. Undefined for none. Walked
 * one value at a time, a list's length checked before it is entered, and
 * where it is told only for a refusal, so input built to be expensive (a
 * list of millions of holes, a message of a few bytes) costs no more than
 * its bound.
 */
const notPlainAt = (value: unknown): NotPlain | undefined => {
  const within: Within[] = [];
  let nodes = 0;
  const refusal = (key: string | undefined, why: string): NotPlain => ({
    at: [...within.map((each) => each.key), key]
      .filter((each): each is string => each !== undefined)
      .map((each) => `/${each}`)
      .join(""),
    why,
  });
  /** Counts `held` at `key`, and enters it when it holds more. */
  const visit = (held: unknown, key?: string): NotPlain | undefined => {
    nodes += 1;
    if (nodes > maxInputNodes) {
      return refusal(key, `more than ${maxInputNodes} values in all`);
    }
    // Undefined too, as JSON leaves out a property set to it.
    if (
      held === null ||
      held === undefined ||
      typeof held === "string" ||
      typeof held === "number" ||
      typeof held === "boolean"
    ) {
      return undefined;
    }
    if (typeof held !== "object") {
      return refusal(key, notJson);
    }
    const prototype: unknown = Object.getPrototypeOf(held);
    if (Array.isArray(held)) {
      if (prototype !== Array.prototype) {
        return refusal(key, notJson);
      }
      if (held.length > maxInputNodes - nodes) {
        return refusal(key, `more than ${maxInputNodes} values in all`);
      }
      within.push({ key, list: held, object: undefined, keys: [], next: 0 });
      return undefined;
    }
    if (prototype !== Object.prototype && prototype !== null) {
      return refusal(key, notJson);
    }
    const keys = Object.keys(held);
    if (keys.length > maxInputNodes - nodes) {
      return refusal(key, `more than ${maxInputNodes} values in all`);
    }
    within.push({ key, list: undefined, object: held, keys, next: 0 });
    return undefined;
  };
  let refused = visit(value);
  while (refused === undefined && within.length > 0) {
    const at = within.at(-1);
    if (at === undefined) {
      break;
    }
    const { list, object, keys } = at;
    if (list !== undefined) {
      if (at.next >= list.length) {
        within.pop();
        continue;
      }
      const index = at.next;
      at.next += 1;
      refused = Object.hasOwn(list, index)
        ? visit(list[index], String(index))
        : refusal(String(index), "a hole in a list, which JSON has none of");
      continue;
    }
    if (object === undefined || at.next >= keys.length) {
      within.pop();
      continue;
    }
    const key = keys[at.next] ?? "";
    at.next += 1;
    refused = visit(Reflect.get(object, key), key);
  }
  return refused;
};

/**
 * The UTF-8 bytes the character at `at` of `text` takes in its JSON
 * text, and how many code units it is.
 */
const escapedAt = (
  text: string,
  at: number
): [bytes: number, units: number] => {
  const point = text.codePointAt(at) ?? 0;
  if (point === 0x22 || point === 0x5c) {
    return [2, 1];
  }
  if (point < 0x20) {
    // A backspace, tab, line feed, form feed or carriage return as two
    // characters; any other as six.
    return [point >= 0x08 && point <= 0x0d && point !== 0x0b ? 2 : 6, 1];
  }
  if (point < 0x80) {
    return [1, 1];
  }
  if (point < 0x8_00) {
    return [2, 1];
  }
  if (point > 0xff_ff) {
    return [4, 2];
  }
  // Half of a pair alone is written as an escape of six characters.
  return point >= 0xd8_00 && point <= 0xdf_ff ? [6, 1] : [3, 1];
};

/**
 * `value`'s JSON text, as `JSON.stringify` writes it, or undefined where it
 * would pass `maxBytes` UTF-8 bytes: measured first, one value and one
 * character at a time, stopping as soon as it passes, so the text of a
 * value that would be many times its own size is never made. For input a
 * capability checked as plain JSON data (`notPlainAt`).
 */
export const jsonTextWithin = (
  value: unknown,
  maxBytes: number
): string | undefined => {
  let bytes = 0;
  const pending: unknown[] = [value];
  while (pending.length > 0 && bytes <= maxBytes) {
    const held = pending.pop();
    if (typeof held === "string") {
      bytes += 2;
      for (let at = 0; at < held.length && bytes <= maxBytes;) {
        const [more, units] = escapedAt(held, at);
        bytes += more;
        at += units;
      }
    } else if (Array.isArray(held)) {
      bytes += 1 + Math.max(held.length, 1);
      for (const each of held) {
        pending.push(each);
      }
    } else if (typeof held === "object" && held !== null) {
      const entries = Object.entries(held).filter(
        ([, each]) => each !== undefined
      );
      bytes += 1 + Math.max(entries.length, 1);
      for (const [key, each] of entries) {
        pending.push(key, each);
        bytes += 1;
      }
    } else {
      bytes +=
        typeof held === "number" || typeof held === "boolean"
          ? String(held).length
          : 4;
    }
  }
  if (bytes > maxBytes) {
    return undefined;
  }
  // Within its bound now, so cheap to write and to measure exactly.
  const text: unknown = JSON.stringify(value);
  return typeof text === "string" &&
    new TextEncoder().encode(text).byteLength <= maxBytes
    ? text
    : undefined;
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
    return `${of.name} refused its input:\n- ${unplain.at === "" ? "the input" : unplain.at}: ${unplain.why}`;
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
 * What `of` answered, handed on as it is. One that isn't what its
 * `returns` declares is the platform's drift, logged by the capability and
 * the kinds of mismatch alone, never a path or a value of the answer (a
 * path holds the answer's keys, a file's path say), and never a failure: by
 * then the call may have written, and a caller told otherwise would ask
 * again. The tests make every answer match (capability-answers.test.ts),
 * as pi's code mode will hold each to its schema.
 */
const answered = (of: Capability, answer: unknown): unknown => {
  const validator = validatorOf(of.returns);
  if (!validator.check(answer)) {
    log.error("agent.capability_answer_invalid", {
      capability: of.name,
      mismatches: [
        ...new Set(validator.errors(answer).map(({ message }) => message)),
      ]
        .slice(0, maxProblemsNamed)
        .join("; "),
    });
  }
  return answer;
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
