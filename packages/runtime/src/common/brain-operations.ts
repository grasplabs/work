// The SDK and workflow/1 need these names without loading the Brain or
// Zod into App code. The host resolves the schema names in brain-catalog.ts.
// Callers describe the SDK surface, never the reader or permission. Core
// decides those again on each call, including reads with no declaration.
const read = {
  callers: ["app", "workflow", "chatCode"],
  effect: "read",
  access: "default",
} as const;

const appWrite = {
  callers: ["app"],
  effect: "write",
  access: "explicit",
} as const;

// Source kinds and match labels that may cross the code boundary.
export const brainProducers = [
  "upload",
  "chat",
  "channel",
  "run",
  "kickoff",
  "roster",
  "record",
  "connected",
] as const;
export const brainFoundValues = [
  "exact",
  "words",
  "stop words",
  "meaning",
] as const;

export const defineBrainCatalog = <
  Inputs extends Record<string, unknown>,
  Outputs extends Record<string, unknown>,
>(
  schemas: <Input extends keyof Inputs, Output extends keyof Outputs>(
    input: Input,
    output: Output
  ) => { readonly input: Inputs[Input]; readonly output: Outputs[Output] }
) =>
  ({
    recall: {
      ...read,
      description:
        "Find passages for question within budget.tokens, optionally asOf. Returns items with citations, notFound and truncated.",
      ...schemas("recall", "pack"),
      inputIssue:
        "arguments: Give a question of at most 2,000 characters, a budget of 1 to 32,000 tokens, and an ISO 8601 date-time with its offset as asOf if any.",
      outputIssue:
        "output: Answer a pack: items (each its source, version, position, text, whole and found), notFound and truncated.",
    },
    "skills.select": {
      ...read,
      description:
        "Pass { task } to get { skills } in order of relevance. Each skill has scope, name, version and description.",
      ...schemas("task", "selection"),
      inputIssue: "arguments: Give a task of at most 2,000 characters.",
      outputIssue:
        "output: Answer skills: each its scope, name, version and description.",
    },
    "skills.read": {
      ...read,
      description:
        "Pass { skill: { scope, name, version } } from a selection to get that exact version’s full text.",
      ...schemas("skill", "skillText"),
      inputIssue:
        "arguments: Give a skill as a selection gave it: its scope, name and version.",
      outputIssue: "output: Answer a skill: its scope, name, version and text.",
    },
    "entities.get": {
      ...read,
      description:
        "Pass an entity ID as entity, optionally asOf and after. Returns its card with attributes, relations, notes and next, or null if unavailable.",
      ...schemas("entity", "card"),
      inputIssue:
        "arguments: Give the entity's id, and asOf (an ISO 8601 date-time with its offset) and after (a page's next) if any.",
      outputIssue:
        "output: Answer a card (its entity, attributes, relations, notes and next), or null.",
    },
    "entities.find": {
      ...read,
      description:
        "Find entities by kind, whole name or identifier: { type: 'email' or 'ref', value }. Pass the previous next cursor as after. Returns entities and next.",
      ...schemas("find", "entities"),
      inputIssue:
        "arguments: Give a kind, a name or an identifier, and after (a page's next) if any.",
      outputIssue:
        "output: Answer entities (each its id, kind and name) and next.",
    },
    remember: {
      ...appWrite,
      description:
        "Pass { about, statement } to save a fact for this App’s users. Give about the entity’s kind and id or its names and identifiers. Include attribute and value for a structured fact. Returns memory and entity IDs.",
      ...schemas("fact", "remembered"),
      inputIssue:
        "arguments: Give the entity and a statement of at most 1,000 characters.",
      outputIssue: "output: Answer the memory and entity IDs.",
    },
    forget: {
      ...appWrite,
      description:
        "Give a memory ID as memory to forget one of the App’s own memories. Returns whether it is forgotten.",
      ...schemas("memory", "forgotten"),
      inputIssue: "arguments: Give the memory ID.",
      outputIssue: "output: Answer whether the memory is forgotten.",
    },
  }) as const;

type SchemaNames = Record<string, string>;
export const brainDefinitions = defineBrainCatalog<SchemaNames, SchemaNames>(
  (input, output) => ({ input, output })
);

type Definitions = typeof brainDefinitions;
/** The SDK's `BrainOperation` (brain-types.ts), from the names alone. */
export type BrainOperation = keyof Definitions;
type OperationsMatching<Rule> = {
  [Name in BrainOperation]: Definitions[Name] extends Rule ? Name : never;
}[BrainOperation];
export type BrainRead = OperationsMatching<{ effect: "read" }>;
export type BrainWrite = OperationsMatching<{ effect: "write" }>;
type ForCaller<Caller extends string> = {
  [Name in BrainOperation]: Caller extends Definitions[Name]["callers"][number]
    ? Name
    : never;
}[BrainOperation];

export type WorkflowBrainAction = ForCaller<"workflow">;
type DefaultAppRead = ForCaller<"app"> &
  OperationsMatching<{ effect: "read"; access: "default" }>;

export const isBrainOperation = (name: unknown): name is BrainOperation =>
  typeof name === "string" && Object.hasOwn(brainDefinitions, name);

export const isBrainRead = (name: string): name is BrainRead =>
  isBrainOperation(name) && brainDefinitions[name].effect === "read";

export const isBrainWrite = (name: string): name is BrainWrite =>
  isBrainOperation(name) && brainDefinitions[name].effect === "write";

export const isWorkflowBrainAction = (
  name: string
): name is WorkflowBrainAction =>
  isBrainOperation(name) &&
  brainDefinitions[name].callers.some((caller) => caller === "workflow");

const brainOperations = Object.freeze(
  Object.keys(brainDefinitions).filter(isBrainOperation)
);
export const appBrainOperations = Object.freeze(
  brainOperations.filter((name): name is ForCaller<"app"> =>
    brainDefinitions[name].callers.some((caller) => caller === "app")
  )
);
export const brainReads = Object.freeze(
  appBrainOperations.filter(
    (name): name is DefaultAppRead =>
      isBrainRead(name) && brainDefinitions[name].access === "default"
  )
);
export const workflowBrainActions = Object.freeze(
  brainOperations.filter(isWorkflowBrainAction)
);
