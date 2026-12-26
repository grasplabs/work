import { compile } from "@earendil-works/pi-schema";
import type { Schema, Static, Validator } from "@earendil-works/pi-schema";
import { formats } from "@earendil-works/pi-schema/formats";
import { agentErrors } from "@grasp-os/shared/agent";

import type { AgentScope } from "./agent-scope.ts";

// What the chat's agent can do, one definition per capability: its name,
// what it takes and answers as JSON Schema, who may call it, and what it
// runs. Each is one pi tool (agent-tools.ts): one the chat's code may call
// is `tools.<name>(input)` in a script, with one object argument, and one
// the model may call is a tool of its own. What the model reads of them,
// pi's declarations, is rendered from these schemas, never written by hand
// beside them. Each method still parses its own input again as it did
// (its Zod schema): the schema here is what the model is told and what
// crosses the boundary.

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
 * chat's code, in a script's `tools`. Said by each capability, never
 * assumed: what code calls, it can hand on to Apps, workflows and
 * connections where no pin of the chat follows it, so only what its code
 * may read is in `tools`.
 */
export type Caller = "model" | "code";

/** One thing the chat's agent can do. */
export interface Capability<P extends Schema = Schema> {
  /**
   * Its name: `tools.<name>` in the chat's code, and the tool's name where
   * the model calls it. A JavaScript identifier, one of its kind.
   */
  name: string;
  /** What it does, as the model reads it. */
  description: string;
  /**
   * What it takes: one object, checked before it runs: plain JSON data,
   * as pi hands over a script's call and the model's alike.
   */
  parameters: P;
  /** What it answers, which pi holds it to. */
  returns: Schema;
  /** Who may call it. */
  callers: readonly Caller[];
  /**
   * `"parallel"` for a tool the model calls that only reads, independent
   * of any other call, so a round of such calls runs them together
   * (chat-agent.ts `roundTools`); left out, it is sequential.
   */
  executionMode?: "parallel";
  /**
   * That it only reads: it changes nothing in Grasp or outside it, holds
   * nothing for a person to decide, and runs nothing that could (an App's
   * function, a connection's tool). Only these are offered in Plan mode
   * (`AgentScope.plan`); left out, a capability counts as one that
   * changes something.
   */
  reads?: true;
  /** That the turn ends once it answered: the chat shows what came of it, so the model has nothing to add. */
  endsTurn?: true;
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

/** Whether a turn of `scope` may call `of`: in Plan mode, only one that reads. */
export const allowedIn = (
  of: Capability,
  scope: { plan?: true | undefined }
): boolean => scope.plan !== true || of.reads === true;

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
 * Why `args` aren't what capability `of` takes (nothing at all counts as
 * `{}`), as a short refusal naming where each problem is and what it
 * breaks, and never a value: pi's own would quote the whole input back
 * (every file of a refused `writeFile`), past what a result may hold.
 * Undefined for input it takes.
 */
const refusalOf = (of: Capability, args: unknown): string | undefined => {
  const input = args ?? {};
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
 * Runs one call of `of`, its input checked already (`checkedInput`, as
 * pi prepares a call's arguments, from the model or from a script alike).
 * What it answers, pi holds to its `returns` (agent-tools.ts
 * `structuredOutputSchema`): an answer that drifted fails the call.
 * Refused in Plan mode unless it only reads (`allowedIn`), however it
 * was reached: its turn was never offered it.
 */
export const runCapability = async (
  of: Capability,
  call: CapabilityCall,
  input: unknown,
  turn: CapabilityTurn
): Promise<unknown> => {
  if (!allowedIn(of, call.scope)) {
    throw agentErrors.create("agent.plan_mode_read_only");
  }
  return await of.run(call, input, turn);
};
