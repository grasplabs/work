import { renderToolSignature } from "@earendil-works/pi-codemode/declarations";
import type { CodemodeJsonSchema } from "@earendil-works/pi-codemode/portable";
import { compile } from "@earendil-works/pi-schema";
import type { Schema, Static, Validator } from "@earendil-works/pi-schema";
import { formats } from "@earendil-works/pi-schema/formats";

import type { AgentScope } from "./agent-scope.ts";

// What the chat's agent can do, one definition per capability: its name,
// what it takes and answers as JSON Schema, and what it runs. Each is
// called from the chat's code as `env.<name>(input)`, with one object
// argument, and the ones the agent does most are also offered to the model
// as tools of their own (`direct`, agent-tools.ts), from this same
// definition. What the model reads of them, the declarations `readApi`
// hands over, is rendered from these schemas (`declarationsOf`), never
// written by hand beside them.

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
   * The files of App drafts the agent read or wrote in this chat, by key,
   * each with the SHA-256 of its content as it last knew it
   * (agent-tools.ts `filesKnownIn`).
   */
  known: Map<string, string>;
}

/** One thing the chat's agent can do. */
export interface Capability<P extends Schema = Schema> {
  /**
   * Its name: `env.<name>` in the chat's code, and the tool's name where
   * it is offered to the model. A JavaScript identifier, one of its kind.
   */
  name: string;
  /** What it does, as the model reads it. */
  description: string;
  /** What it takes: one object, checked before it runs. */
  parameters: P;
  /** What it answers, as the model reads it. */
  returns: Schema;
  /** Also offered to the model as a tool of its own (agent-tools.ts). */
  direct?: true;
  /**
   * `"parallel"` for a direct tool that only reads, independent of any
   * other call, so a round of such calls runs them together (chat-agent.ts
   * `roundTools`); left out, it is sequential.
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

/** Most problems a refused input's message names. */
const maxProblemsNamed = 5;

const validators = new WeakMap<Capability, Validator>();

/** The capability's compiled check of its input, compiled once. */
const validatorOf = (of: Capability): Validator => {
  const known = validators.get(of);
  if (known !== undefined) {
    return known;
  }
  const made = compile(of.parameters, { formats });
  validators.set(of, made);
  return made;
};

/**
 * `args` as capability `of` takes them (nothing at all as `{}`), or a
 * short refusal naming where each problem is and what it breaks, and
 * never a value: pi's own would quote the whole input back (every file of
 * a refused `writeFile`), past what a result may hold.
 */
export const checkedInput = (of: Capability, args: unknown): unknown => {
  const input = args ?? {};
  const validator = validatorOf(of);
  if (validator.check(input)) {
    return input;
  }
  const problems = validator
    .errors(input)
    .slice(0, maxProblemsNamed)
    .map(
      ({ path, message }) => `- ${path === "" ? "the input" : path}: ${message}`
    );
  throw new Error([`${of.name} refused its input:`, ...problems].join("\n"));
};

/** Runs one call of `of` with `args`, checked first. */
export const runCapability = async (
  of: Capability,
  call: CapabilityCall,
  args: unknown,
  turn: CapabilityTurn
): Promise<unknown> => await of.run(call, checkedInput(of, args), turn);

/** A pi-schema schema as the JSON Schema it is, as the renderer reads it. */
const jsonSchemaOf = (schema: Schema): CodemodeJsonSchema => schema;

/** `text` as a doc comment, each line of it a line of the comment, indented by `indent`. */
const docComment = (text: string, indent: string): string[] => [
  `${indent}/**`,
  ...text.split("\n").map((line) => `${indent} * ${line}`.trimEnd()),
  `${indent} */`,
];

/**
 * The declaration of `capabilities`, as the chat's code calls them, with
 * what `intro` says first: members of `env`, each with its description as
 * its doc comment, rendered from its schemas.
 */
export const declarationsOf = (
  intro: string,
  capabilities: readonly Capability[]
): string =>
  [
    ...docComment(intro, ""),
    "interface Env {",
    ...capabilities.flatMap((each) => [
      ...docComment(each.description, "  "),
      ...renderToolSignature({
        name: each.name,
        inputSchema: jsonSchemaOf(each.parameters),
        outputSchema: jsonSchemaOf(each.returns),
      })
        .split("\n")
        .map((line) => `  ${line}`),
    ]),
    "}",
  ].join("\n");
