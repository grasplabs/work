/**
 * Node.js's `timers`, as the package builder bundles it into an App's
 * page or server code whose package imports it (`safeNodeModules` of
 * `@grasp-os/shared/packages`): the platform's own timers, and an
 * immediate as a timer of no delay.
 */

const callable = <T extends unknown[]>(
  task: (...args: T) => void
): ((...args: T) => void) => {
  if (typeof task !== "function") {
    throw new TypeError('The "callback" argument must be of type function.');
  }
  return task;
};

export const setTimeout = <T extends unknown[]>(
  task: (...args: T) => void,
  delay?: number,
  ...args: T
): ReturnType<typeof globalThis.setTimeout> =>
  globalThis.setTimeout(callable(task), delay, ...args);

export const clearTimeout = (
  timer: ReturnType<typeof globalThis.setTimeout> | undefined
): void => {
  globalThis.clearTimeout(timer);
};

export const setInterval = <T extends unknown[]>(
  task: (...args: T) => void,
  delay?: number,
  ...args: T
): ReturnType<typeof globalThis.setInterval> =>
  globalThis.setInterval(callable(task), delay, ...args);

export const clearInterval = (
  timer: ReturnType<typeof globalThis.setInterval> | undefined
): void => {
  globalThis.clearInterval(timer);
};

export const setImmediate = <T extends unknown[]>(
  task: (...args: T) => void,
  ...args: T
): ReturnType<typeof globalThis.setTimeout> =>
  globalThis.setTimeout(callable(task), 0, ...args);

export const clearImmediate = clearTimeout;

export default {
  setTimeout,
  clearTimeout,
  setInterval,
  clearInterval,
  setImmediate,
  clearImmediate,
};
