import type {
  ActionReference,
  CallArguments,
  MutationOptions,
  MutationReference,
  SubmitOptions,
} from "../client/client-core.ts";
import type {
  FunctionArgs,
  FunctionReturn,
} from "../functions/function-references.ts";
import { useClient } from "./provider.ts";

/** A mutation or action as a function: its arguments, then its options. */
type FunctionCallable<Reference, Options = SubmitOptions> = (
  ...args: CallArguments<Reference, Options>
) => Promise<FunctionReturn<Reference>>;

/**
 * The mutation `reference` names, as a stable function: each call is one
 * logical submission, resolving with the declared result once the host
 * confirms the commit. The host normally waits for the page's affected
 * live queries to catch up. Deferred subscriptions or a busy connection
 * can show the change later. Use `optimisticUpdate` to show the expected
 * result immediately (`MutationOptions`).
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
 * response can be recovered while the action's receipt is retained.
 * Reuse the same idempotency key and input when retrying a submission.
 */
export const useAction = <Reference extends ActionReference>(
  reference: Reference
): FunctionCallable<Reference> => {
  const client = useClient();
  return async (...args) => await client.action(reference, ...args);
};
