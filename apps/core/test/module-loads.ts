/**
 * How a module loads in core's test runtime, where every object and every
 * request share one module runner (`isolate: false`): each import loads
 * for itself, and none waits on another's (start-each-file.ts).
 *
 * Vite's runner asks Vitest about a module at every import of it, loaded
 * or not, and has every import of that module meanwhile wait on that one
 * question (`concurrentModuleNodePromises`). The question is a promise of
 * whichever object or request asked first. An object aborted while it
 * asks (a test's restart, an erasure, the reset between files) never gets
 * the answer, and every import that joined it waited for ever: two chats
 * that opened at once after an erasure held a test until its timeout,
 * with "Cannot perform I/O on behalf of a different Durable Object"
 * (December 2026). In production nothing like it exists: a release loads
 * its chunks in workerd itself.
 *
 * So a module this runner has evaluated is answered from its own cache,
 * with nothing asked (a test run changes no file), and any other is asked
 * about by each import for itself. A module still evaluating is still
 * awaited by every import of it, as a module evaluates once: the modules
 * core imports lazily are evaluated before any object runs
 * (start-each-file.ts, from `lazyImports` in lazy-imports.ts).
 *
 * The runner has no public way to do either, so this reads its internals,
 * here alone, as written against Vite 8.3.0's `ModuleRunner` (bundled by
 * vite-plus-core 0.3.3, `dist/vite/node/module-runner.js`): `cachedModule`,
 * `getModuleInformation` and `evaluatedModules`. A runner without them
 * fails every file's setup with what changed, and module-loads.test.ts
 * fails should an import ever wait on another's again.
 */
import { runnerOf } from "./background-calls.ts";

/** A module as the runner keeps it. */
interface ModuleNode {
  readonly id: string;
  readonly evaluated: boolean;
  readonly meta?: unknown;
  readonly promise?: Promise<unknown>;
}

/** What of Vite's runner this reads (see above). */
interface RunnerInternals {
  cachedModule: (url: string, importer?: string) => Promise<ModuleNode>;
  readonly getModuleInformation: (
    url: string,
    importer: string | undefined,
    cached: ModuleNode | undefined
  ) => Promise<ModuleNode>;
  readonly evaluatedModules: {
    readonly getModuleByUrl: (url: string) => ModuleNode | undefined;
    readonly idToModuleMap: Map<string, ModuleNode>;
  };
}

/** Marks a runner whose imports load for themselves, so it is changed once. */
const ownLoads = Symbol.for("grasp.own-module-loads");

/** What of {@link RunnerInternals} `runner` lacks, by name. */
const missingOf = (runner: object): string[] => {
  const evaluated: unknown = Reflect.get(runner, "evaluatedModules");
  return [
    typeof Reflect.get(runner, "cachedModule") === "function"
      ? []
      : ["cachedModule"],
    typeof Reflect.get(runner, "getModuleInformation") === "function"
      ? []
      : ["getModuleInformation"],
    typeof evaluated === "object" &&
    evaluated !== null &&
    typeof Reflect.get(evaluated, "getModuleByUrl") === "function" &&
    Reflect.get(evaluated, "idToModuleMap") instanceof Map
      ? []
      : ["evaluatedModules"],
  ].flat();
};

/** Whether `runner` has every member this reads. */
const hasInternals = (runner: object): runner is RunnerInternals =>
  missingOf(runner).length === 0;

/** `runner`'s internals, or a failure naming what is missing. */
const internalsOf = (runner: object): RunnerInternals => {
  if (hasInternals(runner)) {
    return runner;
  }
  throw new Error(
    `Vite's module runner has no ${missingOf(runner).join(", ")}: test/module-loads.ts, written against Vite 8.3.0 (vite-plus-core 0.3.3), needs updating, or one object's import waits on another's again`
  );
};

/** The test pool's module runner, as this reads it. */
const runner = (): RunnerInternals => {
  const found = runnerOf();
  if (found === undefined) {
    throw new Error("Expected the test pool's module runner");
  }
  return internalsOf(found);
};

/**
 * Has every import from here on load for itself (see above): a module
 * the runner evaluated from its cache, any other asked about by the
 * import alone. Files share a runtime: changed once.
 */
export const loadEachImportItself = (): void => {
  const internals = runner();
  if (Reflect.get(internals, ownLoads) === true) {
    return;
  }
  const { evaluatedModules, getModuleInformation } = internals;
  internals.cachedModule = async (url, importer) => {
    const known = evaluatedModules.getModuleByUrl(url);
    if (known?.evaluated === true && known.meta !== undefined) {
      return known;
    }
    return await Reflect.apply(getModuleInformation, internals, [
      url,
      importer,
      known,
    ]);
  };
  Reflect.set(internals, ownLoads, true);
};

/**
 * The modules still evaluating, by ID: each import of one waits on its
 * evaluation, so one whose evaluation never ends holds every import of
 * it after (open-sockets.ts says them for a test that timed out).
 */
export const modulesStillEvaluating = (): string[] =>
  [...runner().evaluatedModules.idToModuleMap]
    .filter(([, module]) => module.promise !== undefined && !module.evaluated)
    .map(([id]) => id);
