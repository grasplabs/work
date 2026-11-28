import { env } from "cloudflare:workers";
import { expect, vi } from "vite-plus/test";

// The sandbox's inspections of App code, counted, and held where a test
// needs a seal under way (draft-seals.ts): the one step of a seal no cache
// answers.

/** The sandbox's inspections of App code since it was counted, and a hold on the first. */
export interface Sandbox {
  readonly inspections: () => number;
  /** Answers once the first inspection reached the sandbox. */
  readonly reached: () => Promise<void>;
  /** Lets a held inspection go on. */
  readonly release: () => void;
}

/**
 * Runs `test` with the sandbox's inspections counted, the first held
 * until `release` when `hold`: in every isolate of the test's runtime,
 * the preview object's included. Released and put back however it ends.
 * The test and the object each look at the other's progress on timers
 * of their own, never awaiting the other's promise, which would carry
 * the rest of one on in the other's context.
 */
export const withSandbox = async <T>(
  { hold = false }: { hold?: boolean },
  test: (sandbox: Sandbox) => Promise<T>
): Promise<T> => {
  const { LOADER: loader } = env;
  const state = { inspections: 0, released: false };
  env.LOADER = {
    // Unnamed: an isolate of the sandbox's, its code read as it starts.
    get: (name, code) =>
      loader.get(
        name,
        name === null
          ? async () => {
              const worker = await code();
              if (Object.hasOwn(worker.modules, "grasp-inspect.js")) {
                state.inspections += 1;
                if (hold && state.inspections === 1) {
                  while (!state.released) {
                    // oxlint-disable-next-line no-await-in-loop -- one look after the other
                    await scheduler.wait(5);
                  }
                }
              }
              return worker;
            }
          : code
      ),
    load: (code) => loader.load(code),
  };
  try {
    return await test({
      inspections: () => state.inspections,
      reached: async () => {
        await vi.waitFor(
          () => {
            expect(state.inspections).toBeGreaterThan(0);
          },
          { timeout: 120_000 }
        );
      },
      release: () => {
        state.released = true;
      },
    });
  } finally {
    state.released = true;
    env.LOADER = loader;
  }
};
