import type { ValueDescriptor } from "../common/value-descriptor.ts";
import type { AnySchema } from "../common/value-schema.ts";
import type {
  BoundWorkflowDecision,
  BoundWorkflowEvent,
} from "./bound-workflows.ts";
import type {
  ConnectorAction,
  ConnectorContract,
} from "./connector-contracts.ts";
import type { FilesOperation } from "./file-link-references.ts";

/** The kinds of binding an action reaches through `ctx`. */
export type ActionBindingKind = "model" | "connectors" | "brain";

/**
 * The fixed alias of each binding an App holds at most once: what the
 * host binds it under and `ctx` names it by (`ctx.ai`, `ctx.brain`),
 * never chosen by the App.
 */
export const bindingAliases = Object.freeze({
  model: "ai",
  brain: "brain",
  files: "files",
  links: "links",
  people: "people",
} as const);

/** What a `model` binding may say. */
export interface ModelConfig {
  /**
   * The most tokens one answer may take, all its asks together: a whole
   * number, 1 to 100 000.
   */
  readonly maxOutputTokens: number;
}

/** What a connector binding may say. */
export interface ConnectorConfig<
  Contract extends ConnectorContract,
  Actions extends readonly ConnectorAction<Contract>[],
> {
  /**
   * The generated contract and its major version: one the release's
   * connectors serve, e.g. `microsoft-365.users.messages@1`, or a Composio toolkit's,
   * e.g. `composio.crm@1`.
   */
  readonly contract: Contract;
  /** The contract's actions the App needs, each once. */
  readonly actions: Actions;
}

/**
 * What an action may ask the Brain (`brain-recall.ts`): `recall`;
 * `skills.select` and `skills.read`, as `ctx.brain.skills.select` and
 * `ctx.brain.skills.read`; `entities.get` and `entities.find`, as
 * `ctx.brain.entities.get` and `ctx.brain.entities.find`; and, for an
 * App alone, `remember` and `forget`, which write in the App's own name
 * for its users.
 */
export type BrainOperation =
  | "recall"
  | "skills.select"
  | "skills.read"
  | "entities.get"
  | "entities.find"
  | "remember"
  | "forget";

/** What a `brain` binding may say. */
export interface BrainConfig<Operations extends readonly BrainOperation[]> {
  readonly operations: Operations;
}

interface DeclarationBase<Kind extends string, Alias extends string> {
  readonly "~binding": Kind;
  readonly alias: Alias;
}

/** A `model` binding: answers from the workspace's model, as `ctx.ai`. */
export interface ModelBinding extends DeclarationBase<"model", "ai"> {
  readonly maxOutputTokens: number;
}

/** A connector binding: some of a connector contract's actions. */
export interface ConnectorBinding<
  Alias extends string = string,
  Contract extends string = string,
  Actions extends readonly string[] = readonly string[],
> extends DeclarationBase<"connectors", Alias> {
  readonly contract: Contract;
  readonly actions: Actions;
}

/**
 * A `brain` binding: recall from the Brain what everyone in the
 * company may read and, when the permission an admin binds it to names
 * teams, what those teams may read, of the teams the person a call acts
 * for is in; select and read its skills, and read its entities, of only
 * what everyone in the company may read, whoever a call acts for; never
 * anyone's own; and remember and forget in the App's own name, read only
 * through its own code by the people who use it. An admin binds it to the
 * App's own permission to read the Brain, for exactly the operations
 * declared.
 */
export interface BrainBinding<
  Operations extends readonly BrainOperation[] = readonly BrainOperation[],
> extends DeclarationBase<"brain", "brain"> {
  readonly operations: Operations;
}

/**
 * A `files` binding: what the App's pages may do
 * with files, through the host. Browser-facing: no function reaches it.
 */
export interface FilesBinding<
  Operations extends readonly FilesOperation[] = readonly FilesOperation[],
> extends DeclarationBase<"files", "files"> {
  readonly operations: Operations;
}

/**
 * A `links` binding: the exact HTTPS origins the
 * App's pages may link to. It grants no network access at all.
 */
export interface LinksBinding<
  Origins extends readonly string[] = readonly string[],
> extends DeclarationBase<"links", "links"> {
  readonly origins: Origins;
}

/** A binding the App's pages use, never its functions. */
export type BrowserBinding = FilesBinding | LinksBinding;

/**
 * The organization's people (`ctx.people`, `usePeople`): what a config's
 * `bindings.people: true` declares, as a manifest holds it.
 */
export type PeopleBinding = DeclarationBase<"people", "people">;

/** The one `people` binding, as a manifest holds it. */
export const peopleDeclaration: PeopleBinding = Object.freeze({
  "~binding": "people",
  alias: bindingAliases.people,
});

/**
 * A workflow binding: an independent workflow the App
 * starts, by an alias of its own (`ctx.workflows.<alias>.start`): an
 * action starts it right away, and a mutation stages its start for after
 * it commits. Like
 * every binding it grants nothing: the
 * host starts the version the App's builders bound under the alias,
 * through the App's own `start` permission on that workflow, acting for
 * the person the call acts for, and checks both again as each start is
 * admitted. It never reaches the workflow engine.
 *
 * It is the contract the App relies on, as the App declares it: the args
 * a start takes and what a completed run returns, and the events its
 * pages and mutations send, the listen tasks waiting on them and the
 * decisions people answer. Its references (`workflows.<alias>` in
 * `@server/_generated/api`) are typed from it, and the host resolves what
 * they name in it; binding a version whose events, decisions or listens
 * differ is refused until the App declares them (bound-workflows.ts).
 */
export interface WorkflowBinding<
  Alias extends string = string,
  Args = unknown,
  Returns = unknown,
> extends DeclarationBase<"workflows", Alias> {
  /**
   * The descriptor of the args the App starts it with: what the host
   * checks a start's args against before they go anywhere.
   */
  readonly args: ValueDescriptor;
  /** The descriptor of what a completed run returns. */
  readonly returns: ValueDescriptor;
  /** The events the App sends a run, by their alias in the workflow. */
  readonly events: Readonly<Record<string, BoundWorkflowEvent>>;
  /**
   * The workflow's listen tasks, by path, with the aliases of the events
   * each listens for, in name order.
   */
  readonly listens: Readonly<Record<string, readonly string[]>>;
  /** The decisions people answer, by their alias in the workflow. */
  readonly decisions: Readonly<Record<string, BoundWorkflowDecision>>;
  /** The args as a caller passes them, for types only: never set. */
  readonly "~args"?: Args;
  /** What a completed run returns, for types only: never set. */
  readonly "~returns"?: Returns;
}

/** One event a workflow binding declares. */
export interface WorkflowEventConfig {
  /** The CloudEvents type the workflow's event binding admits. */
  readonly type: string;
  /** The event's data. */
  readonly data: AnySchema;
}

/** One decision a workflow binding declares. */
export interface WorkflowDecisionConfig {
  /** The value a response carries. */
  readonly value: AnySchema;
  /** The context a person reviews before answering. */
  readonly context: AnySchema;
}

/** What a workflow binding says. */
export interface WorkflowConfig<
  Args extends AnySchema,
  Returns extends AnySchema,
> {
  /** The args the App starts it with. */
  readonly args: Args;
  /** What a completed run returns. */
  readonly returns: Returns;
  /** The events the App sends a run, by alias; none when left out. */
  readonly events?: Readonly<Record<string, WorkflowEventConfig>>;
  /** The listen tasks, by path, with the events each listens for. */
  readonly listens?: Readonly<Record<string, readonly string[]>>;
  /** The decisions people answer, by alias; none when left out. */
  readonly decisions?: Readonly<Record<string, WorkflowDecisionConfig>>;
}

/** Any binding an action reaches through `ctx`. */
export type AnyBinding = ModelBinding | ConnectorBinding | BrainBinding;

/** Any binding an App declares, as its manifest holds it by alias. */
export type AppBinding =
  | AnyBinding
  | BrowserBinding
  | WorkflowBinding
  | PeopleBinding;
