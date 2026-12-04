import type { JsonValue } from "../common/value-descriptor.ts";
import type { ConnectorCatalog } from "./connector-catalog.gen.ts";

/**
 * A Composio connection's generated contract, `composio.<toolkit>@1`: the
 * tools its admin allowed, each an action named by its tool, such as
 * `CRM_LIST_CONTACTS`. Composio changes its toolkits without a release
 * of Grasp, so they aren't in the release's catalog and their calls aren't
 * typed (`ComposioCall`): the host checks each one, both ways, against the
 * contract the binding pinned when an admin approved it.
 */
export type ComposioContract = `composio.${string}@1`;

/**
 * A generated connector contract: a native connector's tools of
 * one family, such as `microsoft-365.users.messages@1`, from this release's catalog;
 * or a Composio toolkit's (`ComposioContract`).
 */
export type ConnectorContract =
  | Extract<keyof ConnectorCatalog, string>
  | ComposioContract;

/**
 * The actions of connector contract `Contract`, by name: any name for a
 * Composio contract, whose tools only its binding knows.
 */
export type ConnectorAction<Contract extends ConnectorContract> =
  Contract extends keyof ConnectorCatalog
    ? Extract<keyof ConnectorCatalog[Contract], string>
    : string;

/**
 * A Composio action's arguments and answer: any JSON object in, any JSON
 * value back, both checked by the host against the pinned contract. A tool
 * that declares no output schema answers its text, as a string.
 */
export interface ComposioCall {
  readonly input: Readonly<Record<string, JsonValue>>;
  readonly output: JsonValue;
}

/**
 * Action `Action` of contract `Contract`: its `input`, the arguments a
 * call passes, and its `output`, the answer it gets back.
 */
export type ContractAction<Contract, Action> =
  Contract extends keyof ConnectorCatalog
    ? Action extends keyof ConnectorCatalog[Contract]
      ? ConnectorCatalog[Contract][Action]
      : never
    : Contract extends ComposioContract
      ? ComposioCall
      : never;
