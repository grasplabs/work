import { env } from "cloudflare:workers";
import { expect, vi } from "vite-plus/test";

// The sandbox's inspections of App code, counted, and held where a test
// needs a seal under way (apps/drafts/seals.ts): the one step of a seal no
// cache answers.

/** The sandbox's inspections of App code since it was counted, and a hold on the first. */
export interface Sandbox {
  readonly inspections: () => number;
  /** Answers once the held step (the first of its kind) reached the sandbox. */
  readonly reached: () => Promise<void>;
  /** Lets a held step go on. */
  readonly release: () => void;
}

/**
 * Runs `test` with the sandbox's inspections counted, the first of the
 * step `hold` names held until `release`: the first inspection of App
 * code. In every isolate of the test's runtime, the preview object's
 * included. Released
 * and put back however it ends. The test and the object each look at the
 * other's progress on timers of their own, never awaiting the other's
 * promise, which would carry the rest of one on in the other's context.
 */
export const withSandbox = async <T>(
  { hold }: { hold?: "inspection" },
  test: (sandbox: Sandbox) => Promise<T>
): Promise<T> => {
  const { LOADER: loader } = env;
  const state = {
    inspections: 0,
    reached: false,
    released: false,
  };
  const go = async (): Promise<void> => {
    state.reached = true;
    while (!state.released) {
      // oxlint-disable-next-line no-await-in-loop -- one look after the other
      await scheduler.wait(5);
    }
  };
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
                if (hold === "inspection" && state.inspections === 1) {
                  await go();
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
            expect(state.reached).toBe(true);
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

/**
 * The compiler's call that builds a draft's pages (apps/versions/builds.ts
 * `compiledPreview`).
 */
const pageCompile = "buildIncrementally";

/**
 * `worker`, a Loader's, whose entrypoints' page compiles stop as the
 * runtime stops an isolate past its CPU time: the rest called as it is.
 */
const compilesStopped = (worker: WorkerStub): WorkerStub =>
  new Proxy(worker, {
    get: (target, property): unknown =>
      property === "getEntrypoint"
        ? (...args: Parameters<WorkerStub["getEntrypoint"]>) =>
            new Proxy(target.getEntrypoint(...args), {
              get: (entrypoint, method): unknown =>
                method === pageCompile
                  ? async (): Promise<never> => {
                      await Promise.resolve();
                      throw new Error("Worker exceeded CPU time limit.");
                    }
                  : Reflect.get(entrypoint, method),
            })
        : Reflect.get(target, property),
  });

/**
 * Runs `test` with every compile of an App's pages stopped at the
 * compiler's CPU time, in the warm isolate and the fresh one it is tried
 * in again (sandbox/platform-sandbox.ts), as a cold build of a large App after
 * a release can be: in every isolate of the test's runtime, the preview
 * object's included. Put back however it ends.
 */
export const withPageCompilesStopped = async <T>(
  test: () => Promise<T>
): Promise<T> => {
  const { LOADER: loader } = env;
  env.LOADER = {
    get: (name, code) => compilesStopped(loader.get(name, code)),
    load: (code) => compilesStopped(loader.load(code)),
  };
  try {
    return await test();
  } finally {
    env.LOADER = loader;
  }
};
