import type {
  ActionReference,
  CallArguments,
  MutationOptions,
  MutationReference,
  SubmitOptions,
} from "../client-core.ts";
import type { FunctionArgs, FunctionReturn } from "../function-references.ts";
import { useClient } from "./provider.ts";

/** A mutation or action as a function: its arguments, then its options. */
type FunctionCallable<Reference, Options = SubmitOptions> = (
  ...args: CallArguments<Reference, Options>
) => Promise<FunctionReturn<Reference>>;

/**
 * The mutation `reference` names, as a stable function: each call is one
 * logical submission, resolving with the declared result once the host
 * confirms its commit and the queries the page shows include it. A
 * call's `optimisticUpdate` shows its expected result at once
 * (`MutationOptions`).
 */
export const useMutation = <Reference extends MutationReference>(
  reference: Reference
): FunctionCallable<Reference, MutationOptions<FunctionArgs<Reference>>> => {
  const client = useClient();
  return async (...args) => await client.mutation(reference, ...args);
};

/**
 * The action `reference` names, as a stable function: each call is one
 * logical submission, resolving with its declared result. A lost
 * response is recovered from the action's receipt, never run again.
 */
export const useAction = <Reference extends ActionReference>(
  reference: Reference
): FunctionCallable<Reference> => {
  const client = useClient();
  return async (...args) => await client.action(reference, ...args);
};
