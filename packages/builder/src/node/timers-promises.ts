/**
 * Node.js's `timers/promises`, as the package builder bundles it into an
 * App's page or server code whose package imports it (`safeNodeModules`
 * of `@grasp-os/shared/packages`): a timer as a promise of `value`,
 * rejected with the signal's reason once it is aborted.
 */

/** What an aborted timer rejects with, as Node.js's: an `AbortError` caused by the signal's reason. */
const abortError = (signal: AbortSignal): Error =>
  Object.assign(
    new Error("The operation was aborted", { cause: signal.reason }),
    { name: "AbortError", code: "ABORT_ERR" }
  );

export const setTimeout = async <T = void>(
  delay?: number,
  value?: T,
  options: { signal?: AbortSignal } = {}
): Promise<T> => {
  const { signal } = options;
  if (signal?.aborted === true) {
    throw abortError(signal);
  }
  // oxlint-disable-next-line promise/avoid-new -- a timer is a callback
  return await new Promise<T>((resolve, reject) => {
    // Once settled, no longer listening to the signal.
    const settled = new AbortController();
    const timer = globalThis.setTimeout(() => {
      settled.abort();
      // SAFETY: Node.js's own: `value` is the promise's, none for `void`.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
      resolve(value as T);
    }, delay);
    signal?.addEventListener(
      "abort",
      () => {
        globalThis.clearTimeout(timer);
        reject(abortError(signal));
      },
      { once: true, signal: settled.signal }
    );
  });
};

export const setImmediate = async <T = void>(
  value?: T,
  options: { signal?: AbortSignal } = {}
): Promise<T> => await setTimeout(0, value, options);

export default { setTimeout, setImmediate };
