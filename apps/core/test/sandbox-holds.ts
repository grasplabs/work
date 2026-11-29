import { env } from "cloudflare:workers";
import { expect, vi } from "vite-plus/test";

// The sandbox's inspections of App code, counted, and held where a test
// needs a seal under way (draft-seals.ts): the one step of a seal no cache
// answers. Or the package builder's first build held instead, where a
// test needs a page build under way past its read of the App's approved
// packages (packages/build.ts).

/** The sandbox's inspections of App code since it was counted, and a hold on the first. */
export interface Sandbox {
  readonly inspections: () => number;
  /** Answers once the held step (the first of its kind) reached the sandbox. */
  readonly reached: () => Promise<void>;
  /** Lets a held step go on. */
  readonly release: () => void;
}

/** The package builder's module (@grasp-os/compiler's `startPackageBuilder`). */
const packageBuilderModule = "package-builder.js";

/**
 * `entrypoint`, a package builder's, its every call first waiting for
 * `go`: a stub of anything else is called as it is.
 */
const heldEntrypoint = <T extends object>(
  entrypoint: T,
  go: () => Promise<void>
): T =>
  new Proxy(entrypoint, {
    get: (target, property): unknown => {
      const value: unknown = Reflect.get(target, property);
      // Awaited as a promise is: no method of the builder's.
      if (typeof property !== "string" || property === "then") {
        return value;
      }
      return typeof value === "function"
        ? async (...args: unknown[]): Promise<unknown> => {
            await go();
            return await Reflect.apply(value, target, args);
          }
        : value;
    },
  });

/**
 * Runs `test` with the sandbox's inspections counted, the first of the
 * step `hold` names held until `release`: the first inspection of App
 * code, or every call of the first package builder loaded. In every
 * isolate of the test's runtime, the preview object's included. Released
 * and put back however it ends. The test and the object each look at the
 * other's progress on timers of their own, never awaiting the other's
 * promise, which would carry the rest of one on in the other's context.
 */
export const withSandbox = async <T>(
  { hold }: { hold?: "inspection" | "package build" },
  test: (sandbox: Sandbox) => Promise<T>
): Promise<T> => {
  const { LOADER: loader } = env;
  const state = {
    inspections: 0,
    builders: 0,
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
    load: (code) => {
      const worker = loader.load(code);
      if (
        hold !== "package build" ||
        !Object.hasOwn(code.modules, packageBuilderModule)
      ) {
        return worker;
      }
      state.builders += 1;
      if (state.builders > 1) {
        return worker;
      }
      return new Proxy(worker, {
        get: (target, property): unknown =>
          property === "getEntrypoint"
            ? (...args: Parameters<WorkerStub["getEntrypoint"]>) =>
                heldEntrypoint(target.getEntrypoint(...args), go)
            : Reflect.get(target, property),
      });
    },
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

/** The compiler's call that builds an App's pages (pages.ts `compiledIncrementally`). */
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
 * in again (platform-sandbox.ts), as a cold build of a large App after a
 * release can be: in every isolate of the test's runtime, the preview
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
