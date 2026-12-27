import type {
  BrainInput,
  BrainMembersOf,
  BrainOutput,
} from "../../common/brain-types.ts";
import type { MemberName } from "../../common/member-names.ts";
import type { ValueSchema } from "../../common/value-descriptor.ts";
import type { AnySchema } from "../../common/value-schema.ts";
import type { Infer } from "../../common/value-types.ts";
import type {
  BrainOperation,
  BrainBinding,
  ConnectorBinding,
} from "./binding-types.ts";
import type { ContractAction } from "./connector-contracts.ts";

/** What `ctx.ai` is. */
export interface AiClient {
  /**
   * One answer to `prompt`, within the binding's token bound and the
   * App's budget: text, or a value of `output` when given, which the
   * model is told the shape of and the host checks the answer against.
   */
  readonly generate: <
    Output extends AnySchema | undefined = undefined,
  >(request: {
    readonly prompt: string;
    readonly instructions?: string;
    readonly output?: Output;
  }) => Promise<
    Output extends ValueSchema<unknown, unknown> ? Infer<Output> : string
  >;
}

/**
 * What `ctx.connections.<alias>` is: each declared action as a member of
 * its own (`MemberName`), taking that action's arguments and answering
 * its answer, as the contract's catalog entry types them
 * (`ConnectorCatalog`). Connect checks both
 * against the contract the binding serves. An action the binding
 * doesn't declare isn't a member.
 */
export type ConnectionClient<
  Contract extends string,
  Actions extends readonly string[],
> = {
  readonly [Action in Actions[number] as MemberName<Action>]: (
    args: ContractAction<Contract, Action>["input"]
  ) => Promise<ContractAction<Contract, Action>["output"]>;
};

/** Each of the Brain's operations, as a member of `ctx.brain` calls it. */
type BrainCalls = {
  readonly [Name in BrainOperation]: (
    request: BrainInput<Name>
  ) => Promise<BrainOutput<Name>>;
};

/** What `ctx.brain` is, by its operations: `entities.get` as `ctx.brain.entities.get`. */
export type BrainClient<Operations extends readonly BrainOperation[]> =
  BrainMembersOf<BrainCalls, Operations[number]>;

/** What `ctx.connections.<alias>` is for `Binding`. */
export type ConnectionClientOf<Binding> =
  Binding extends ConnectorBinding<string, infer Contract, infer Actions>
    ? ConnectionClient<Contract, Actions>
    : never;

/** What `ctx.brain` is for `Binding`. */
export type BrainClientOf<Binding> =
  Binding extends BrainBinding<infer Operations>
    ? BrainClient<Operations>
    : never;
