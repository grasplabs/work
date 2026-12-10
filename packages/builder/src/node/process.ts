/**
 * Node.js's `process`, as the package builder bundles it into an App's
 * page or server code whose package imports it (`safeNodeModules` of
 * `@grasp-os/shared/packages`): a sandboxed stand-in that tells nothing
 * of the machine (no environment, arguments, version or paths) and can't
 * stop or change it (no `exit`, `kill` or `chdir`). Its events are never
 * emitted, so listening to one does nothing.
 */

/** The time since the page or the isolate started, in nanoseconds. */
const nanoseconds = (): bigint =>
  BigInt(Math.round(performance.now() * 1_000_000));

export const title = "browser";
export const browser = true;
export const platform = "browser";
export const env: Record<string, string | undefined> = {};
export const argv: string[] = [];
export const execArgv: string[] = [];
export const version = "";
export const versions: Record<string, string> = {};

export const cwd = (): string => "/";

/** `callback` called with `args` once the code running now is done, before any timer. */
export const nextTick = <T extends unknown[]>(
  task: (...args: T) => void,
  ...args: T
): void => {
  queueMicrotask(() => {
    task(...args);
  });
};

/** The time as `[seconds, nanoseconds]`, since `since` if given; `bigint()` in nanoseconds. */
export const hrtime = Object.assign(
  (since?: readonly [number, number]): [number, number] => {
    const time =
      nanoseconds() -
      (since === undefined
        ? 0n
        : BigInt(since[0]) * 1_000_000_000n + BigInt(since[1]));
    return [Number(time / 1_000_000_000n), Number(time % 1_000_000_000n)];
  },
  { bigint: nanoseconds }
);

/** The seconds since the page or the isolate started. */
export const uptime = (): number => performance.now() / 1000;

/** A warning is said nowhere: there is no console of the machine's to say it on. */
export const emitWarning = (): void => {
  // Nowhere to say it.
};

export const listeners = (): never[] => [];
export const emit = (): boolean => false;

const sandboxed = {
  title,
  browser,
  platform,
  env,
  argv,
  execArgv,
  version,
  versions,
  cwd,
  nextTick,
  hrtime,
  uptime,
  emitWarning,
  listeners,
  emit,
};

/** Listening to an event, or no longer: none is ever emitted. */
const listening = (): typeof sandboxed => sandboxed;

export const on = listening;
export const once = listening;
export const off = listening;
export const addListener = listening;
export const removeListener = listening;
export const removeAllListeners = listening;

export default Object.assign(sandboxed, {
  on,
  once,
  off,
  addListener,
  removeListener,
  removeAllListeners,
});
