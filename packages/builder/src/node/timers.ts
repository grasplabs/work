/**
 * Node.js's `timers`, as the package builder bundles it into an App's
 * page or server code whose package imports it (`safeNodeModules` of
 * `@grasp-os/shared/packages`): the platform's own timers, and an
 * immediate as a timer of no delay, each handed out as Node.js's
 * `Timeout`, as packages written for Node.js call its methods (an idle
 * timer's `unref()`), where the platform's handle is a bare number.
 */

type PlatformTimer = ReturnType<typeof globalThis.setTimeout>;

const callable = <T extends unknown[]>(
  task: (...args: T) => void
): ((...args: T) => void) => {
  if (typeof task !== "function") {
    throw new TypeError('The "callback" argument must be of type function.');
  }
  return task;
};

/**
 * A timer as Node.js hands it out. Nothing here keeps an isolate alive
 * for a timer (a page's lives as long as its page, a server request ends
 * when it answers), so `ref` and `unref` change nothing and `hasRef` says
 * so: false, as Node.js's says of a timer that keeps nothing running.
 * `refresh` starts it again from now, as Node.js's does, fired or not.
 */
export class Timeout {
  #timer: PlatformTimer;
  readonly #start: () => PlatformTimer;
  readonly #clear: (timer: PlatformTimer) => void;

  constructor(
    start: () => PlatformTimer,
    clear: (timer: PlatformTimer) => void
  ) {
    this.#start = start;
    this.#clear = clear;
    this.#timer = start();
  }

  ref(): this {
    return this;
  }

  unref(): this {
    return this;
  }

  // oxlint-disable-next-line class-methods-use-this -- Node.js's method, on its timer
  hasRef(): boolean {
    return false;
  }

  refresh(): this {
    this.#clear(this.#timer);
    this.#timer = this.#start();
    return this;
  }

  close(): this {
    this.#clear(this.#timer);
    return this;
  }

  /** The platform's handle, as Node.js's `+timeout` is the timer's id. */
  [Symbol.toPrimitive](): number {
    return Number(this.#timer);
  }
}

/**
 * Clears a timer, Node.js's handle or the platform's own, the latter as
 * `platform` does (the platform's `clearTimeout` or `clearInterval`).
 */
const clearing =
  (platform: (timer: PlatformTimer | undefined) => void) =>
  (timer: Timeout | PlatformTimer | undefined): void => {
    if (timer instanceof Timeout) {
      timer.close();
    } else {
      platform(timer);
    }
  };

const clear = clearing((timer) => {
  globalThis.clearTimeout(timer);
});

export const setTimeout = <T extends unknown[]>(
  task: (...args: T) => void,
  delay?: number,
  ...args: T
): Timeout => {
  const run = callable(task);
  return new Timeout(
    () => globalThis.setTimeout(run, delay, ...args),
    (timer) => {
      globalThis.clearTimeout(timer);
    }
  );
};

export const clearTimeout = clear;

export const setInterval = <T extends unknown[]>(
  task: (...args: T) => void,
  delay?: number,
  ...args: T
): Timeout => {
  const run = callable(task);
  return new Timeout(
    () => globalThis.setInterval(run, delay, ...args),
    (timer) => {
      globalThis.clearInterval(timer);
    }
  );
};

export const clearInterval = clearing((timer) => {
  globalThis.clearInterval(timer);
});

export const setImmediate = <T extends unknown[]>(
  task: (...args: T) => void,
  ...args: T
): Timeout => setTimeout(task, 0, ...args);

export const clearImmediate = clear;

export default {
  setTimeout,
  clearTimeout,
  setInterval,
  clearInterval,
  setImmediate,
  clearImmediate,
};
