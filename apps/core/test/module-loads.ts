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
 * So a module this runner has been answered about is answered from its own
 * cache, with nothing asked (a test run changes no file): evaluated, or
 * still evaluating, which every import of it awaits. Any other is asked
 * about by each import for itself, and an answer about a module another
 * import had one for first never resets it (`invalidate`): two imports
 * that asked at once evaluate it once. Both look a module up by the URL
 * as the import spells it: a dynamic import spelled other than the URL the
 * runner knows the module by (a relative path, an alias) is asked about,
 * and can reset the module, as before, until the runner has an answer
 * under that spelling. The modules core imports lazily are
 * evaluated before any object runs (start-each-file.ts, from
 * `lazyImports` in lazy-imports.ts).
 *
 * The runner has no public way to do any of it, so this reads its
 * internals, here alone, as written against Vite 8.3.0's `ModuleRunner`
 * (bundled by vite-plus-core 0.3.3, `dist/vite/node/module-runner.js`):
 * `cachedModule`, `getModuleInformation`, `evaluatedModules` and
 * `transport`. A runner without them fails every file's setup with what
 * changed, and module-loads.test.ts fails should an import ever wait on
 * another's again, or a module evaluate twice.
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
  readonly transport: {
    invoke: (name: string, data: unknown[]) => Promise<unknown>;
  };
}

/** Marks a runner whose imports load for themselves, so it is changed once. */
const ownLoads = Symbol.for("grasp.own-module-loads");

/** What of {@link RunnerInternals} `runner` lacks, by name. */
const missingOf = (runner: object): string[] => {
  const evaluated: unknown = Reflect.get(runner, "evaluatedModules");
  const transport: unknown = Reflect.get(runner, "transport");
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
    typeof transport === "object" &&
    transport !== null &&
    typeof Reflect.get(transport, "invoke") === "function"
      ? []
      : ["transport"],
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
    // Asked about already, by this import or another: evaluated, being
    // evaluated (the import awaits that evaluation) or about to be.
    if (known?.meta !== undefined) {
      return known;
    }
    return await Reflect.apply(getModuleInformation, internals, [
      url,
      importer,
      known,
    ]);
  };
  // Two imports that asked at once each get an answer, both saying to
  // throw away what an earlier answer made of the module: the second reset
  // the module the first had evaluated, or was evaluating, and it
  // evaluated twice. A test run changes no file, so an answer about a
  // module another import has had one for keeps what was made of it.
  const { transport } = internals;
  const { invoke } = transport;
  transport.invoke = async (name, data) => {
    const answer: unknown = await Reflect.apply(invoke, transport, [
      name,
      data,
    ]);
    const [url] = data;
    if (
      name === "fetchModule" &&
      typeof url === "string" &&
      typeof answer === "object" &&
      answer !== null &&
      Reflect.get(answer, "invalidate") === true &&
      evaluatedModules.getModuleByUrl(url)?.meta !== undefined
    ) {
      return { ...answer, invalidate: false };
    }
    return answer;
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
