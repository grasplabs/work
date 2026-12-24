import { onTestFinished, vi } from "vite-plus/test";

// What the code under test writes to the console, by whichever method: a
// test that a secret is never logged reads every line there is.

/** Whether `name` is a method of the console. */
const isConsoleMethod = (name: string): name is keyof Console =>
  /^[a-z]/u.test(name) && typeof Reflect.get(console, name) === "function";

/** `arg` as its line shows it: JSON keeps an error's own fields, but none of its words. */
const written = (arg: unknown): unknown =>
  arg instanceof Error ? [arg.stack ?? String(arg), Object.entries(arg)] : arg;

/**
 * Keeps every line written to the console in `lines`, until the answer is
 * called. By every method the console has, so a way of writing added later
 * is read too.
 */
const keepLines = (lines: unknown[]): (() => void) => {
  const spies = Object.getOwnPropertyNames(console)
    .filter(isConsoleMethod)
    .map((name) =>
      vi.spyOn(console, name).mockImplementation((...args: unknown[]) => {
        // An assertion that holds writes nothing.
        if (name !== "assert" || args[0] !== true) {
          lines.push(args.map(written));
        }
      })
    );
  return () => {
    for (const spy of spies) {
      spy.mockRestore();
    }
  };
};

/** Every console line written from now until the test ends, as it comes. */
export const consoleLines = (): readonly unknown[] => {
  const lines: unknown[] = [];
  onTestFinished(keepLines(lines));
  return lines;
};

/** Every console line written while `run` runs, and what it returned. */
export const logsOf = async <T>(
  run: () => Promise<T>
): Promise<{ value: T; lines: unknown[] }> => {
  const lines: unknown[] = [];
  const stop = keepLines(lines);
  try {
    return { value: await run(), lines };
  } finally {
    stop();
  }
};
