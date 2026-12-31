import type { ConnectorCatalog } from "../connector-catalog.gen.ts";

/**
 * A generated connector contract: a native connector's tools of
 * one family, such as `microsoft-365.users.messages@1`, from this release's catalog.
 */
export type ConnectorContract = Extract<keyof ConnectorCatalog, string>;

/** The actions of connector contract `Contract`, by name. */
export type ConnectorAction<Contract extends ConnectorContract> = Extract<
  keyof ConnectorCatalog[Contract],
  string
>;

/**
 * Action `Action` of contract `Contract`: its `input`, the arguments a
 * call passes, and its `output`, the answer it gets back.
 */
export type ContractAction<Contract, Action> =
  Contract extends keyof ConnectorCatalog
    ? Action extends keyof ConnectorCatalog[Contract]
      ? ConnectorCatalog[Contract][Action]
      : never
    : never;
