import type {
  ConnectorAction,
  ConnectorContract,
  ContractAction,
} from "@grasp-os/runtime/host";
import type { Json } from "@grasp-os/shared/json";

import type { SampleMailbox } from "./sample-mailbox.ts";

/** What a sample answer is made from: the made-up mailbox, and the time it is. */
export interface SampleStory extends SampleMailbox {
  readonly now: number;
}

/**
 * The sample answers of a provider's connector, by contract and action:
 * each made for the request it is asked, with the types the contract gives
 * its arguments and its answer.
 */
export type SampleAnswersOf<Provider extends string> = {
  readonly [
    Contract in ConnectorContract as Contract extends `${Provider}.${string}`
      ? Contract
      : never
  ]?: {
    readonly [Action in ConnectorAction<Contract>]?: (
      args: ContractAction<Contract, Action>["input"],
      story: SampleStory
    ) => ContractAction<Contract, Action>["output"];
  };
};

/** One sample answer, for arguments its contract took. */
export type SampleAnswer = (args: Json, story: SampleStory) => unknown;
