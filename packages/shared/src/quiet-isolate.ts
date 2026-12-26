/**
 * What an isolate on the on-prem sandbox host may print: nothing.
 *
 * On plain workerd, a Loader isolate's console goes to its process's
 * stdout and stderr, which the supervisor (scripts/workerd-sandbox.ts)
 * shares with the deployment's logs: whatever App code logs (a record, a
 * caller's input, another owner's data handed to it) would land there,
 * unbounded and read by whoever reads those logs. On Cloudflare the same
 * output never reaches the deployment's logs either: it is dropped. So
 * on-prem drops it too (GRA-776), for every isolate the host loads, App
 * and platform code alike: what an isolate needs to say comes back in its
 * answer, and core logs what it decides itself. What an App's server code
 * writes comes back so too: each call's first lines, recorded by the
 * isolate's call runtime in place of the silenced methods and handed back
 * with the call's answer (the runtime's call-runtime.ts, GRA-689).
 *
 * How: the isolate's main module imports `quietModule` first, from beside
 * itself under a name no module of the isolate has (an import resolves
 * against the importer's name, so no App module can stand in for it), so
 * it is evaluated before any other module of the isolate and no module
 * keeps a console method of its own. It replaces every console method with
 * one that does nothing (`node:console` prints through them, and a method
 * the App puts back can only call the silenced ones), and keeps what the
 * isolate's code leaves uncaught from anything workerd served `--verbose`
 * reports for an isolate: a timer's callback that throws (the global
 * timers, `node:timers`' default export), a promise handed to a class's
 * `this.ctx.waitUntil` that rejects, a `this.ctx.blockConcurrencyWhile`
 * callback that throws (answered as a constant error), and any other
 * unhandled rejection or error (`quietErrors`).
 *
 * What it can't stop, workerd served `--verbose` still reports, message
 * and stack: an exception thrown out of an entrypoint's call (an RPC
 * method's, a fetch's), as it hands it to the caller as the call's answer;
 * what the callback of a timer imported by name from `node:timers` throws
 * (the binding is the module's own); and what is handed to a context other
 * than a class's `this.ctx`: the one its constructor is given and keeps,
 * or a default export's handler's (the runtime passes those itself, before
 * anything of the quiet module's can wrap them). Core's and connect's own
 * Loader close the first and the last (quiet-loader.ts: the contexts it
 * hands an entrypoint and a Durable Object's constructor are quiet ones)
 * and give App code no Node.js (`isolateBase`, GRA-939). That covers what
 * App code leaks by accident: a throw, a rejection, a failure. App code
 * that sets out to print, or to reach the runtime's own context, isn't
 * stopped. Without
 * `--verbose` none of it is printed. The supervisor refuses `--verbose`
 * (scripts/workerd-sandbox.ts); core loading isolates itself under
 * `SANDBOX_IN_PROCESS=unbounded` can't tell how its process was served, so
 * there not serving it `--verbose` is the operator's rule (GRA-939).
 */

/** The quiet module's name: none an App's or the platform's module has. */
export const quietModule = "grasp-sandbox-quiet.js";

/**
 * What a quiet module's isolate is loaded with that changes what it may
 * do: `nodejsCompat`, its `node:` modules, `node:timers` among them.
 */
export interface QuietOptions {
  readonly nodejsCompat?: boolean;
}

/** The compatibility date from which workerd gives isolates `node:` modules. */
const nodejsByDefaultFrom = "2026-08-04";

/**
 * Whether an isolate loaded with `settings` has `node:` modules: asked for
 * (`nodejs_compat`), or by default from {@link nodejsByDefaultFrom} on,
 * unless turned off. `no_nodejs_compat` alone leaves `node:timers` there
 * (its `_v2` half stays on by date), so only both off count as none: a
 * module the quiet module would import that isn't there fails the load,
 * one it doesn't that is there goes unquieted.
 */
export const hasNodeModules = (settings: {
  readonly compatibilityDate: string;
  readonly compatibilityFlags?: readonly string[];
}): boolean => {
  const flags = settings.compatibilityFlags ?? [];
  if (
    flags.includes("no_nodejs_compat") &&
    flags.includes("no_nodejs_compat_v2")
  ) {
    return false;
  }
  return (
    // Only the flags that turn them on: `nodejs_compat_populate_process_env`
    // and its like tune them, and give none by themselves.
    flags.includes("nodejs_compat") ||
    flags.includes("nodejs_compat_v2") ||
    settings.compatibilityDate >= nodejsByDefaultFrom
  );
};

/** The timer functions whose callbacks a quiet module catches. */
const timerNames = '["setTimeout", "setInterval", "setImmediate"]';

/**
 * Source that makes a context quiet (`quietContext`): what the code hands
 * its `waitUntil` never rejects unseen, and what its
 * `blockConcurrencyWhile` callback throws becomes a constant. For a module
 * that kept `apply`, `get`, `bind`, `resolve`, `then`, `Proxy` and
 * `recordOf` as the isolate loaded.
 */
export const quietContextSource = `const swallowed = () => undefined;
// What a \`blockConcurrencyWhile\` callback's throw becomes: the object
// still breaks, but workerd logs this, never the code's own message.
const blockedError = new Error("A blockConcurrencyWhile callback threw.");
const blocked = () => {
  throw blockedError;
};
// Its value crosses back boxed: a record with no prototype has no \`then\`
// for the runtime to read as it settles the callback's promise.
const unboxed = (box) => box.value;
const blockedWhile = (block, target) => (callback) =>
  apply(then, apply(block, target, [
    async () => {
      try {
        return recordOf(["value", await apply(callback, undefined, [])]);
      } catch {
        return blocked();
      }
    },
  ]), [unboxed]);
const quietContext = (ctx) => {
  if (ctx === null || typeof ctx !== "object") {
    return ctx;
  }
  return new Proxy(ctx, recordOf([
    "get",
    (target, property) => {
      const value = get(target, property, target);
      if (property === "waitUntil" && typeof value === "function") {
        return (promise) => apply(value, target, [apply(then, resolve(promise), [undefined, swallowed])]);
      }
      if (property === "blockConcurrencyWhile" && typeof value === "function") {
        return blockedWhile(value, target);
      }
      return typeof value === "function" ? apply(bind, value, [target]) : value;
    },
  ]));
};
`;

/**
 * What both quiet modules do besides the console, so workerd served
 * `--verbose` reports nothing of what the isolate's code leaves uncaught
 * (see GRA-939 for what it still can):
 *
 * - A timer's callback that throws is caught where it runs: the global
 *   timers, and `node:timers`' default export where the isolate has it.
 * - A promise handed to `this.ctx.waitUntil` of a `WorkerEntrypoint` or a
 *   Durable Object that rejects is caught as it is handed over, and a
 *   `this.ctx.blockConcurrencyWhile` callback's throw becomes a constant
 *   error (the object still breaks; workerd logs the constant): the
 *   context's every other property is the runtime's own. Not the context
 *   its constructor is given, which the runtime passes itself
 *   (quiet-loader.ts makes that one quiet).
 * - An unhandled rejection or error has its default prevented.
 *
 * Its imports are the runtime's own modules, which no App's module can
 * stand in for.
 */
const quietErrors = (
  options: QuietOptions
): { imports: string; source: string } => ({
  imports: `import { DurableObject as QuietObject, WorkerEntrypoint as QuietEntrypoint } from "cloudflare:workers";
${options.nodejsCompat === true ? 'import quietNodeTimers from "node:timers";\n' : ""}`,
  // Everything it uses is kept as it loads, before any of the isolate's
  // own code can replace one, and every record it hands the runtime (a
  // descriptor, a Proxy's handler) has no prototype: nothing the code puts
  // on \`Object.prototype\` or a built-in later is read by it (GRA-939).
  source: `const apply = Reflect.apply;
const get = Reflect.get;
const define = Reflect.defineProperty;
const create = Object.create;
const bind = Function.prototype.bind;
const resolve = Promise.resolve.bind(Promise);
const then = Promise.prototype.then;
const { Proxy } = globalThis;
const quietPrevent = Event.prototype.preventDefault;
const quietListen = globalThis.addEventListener;
const recordOf = (entries) => {
  const record = create(null);
  for (let index = 0; index < entries.length; index += 2) {
    record[entries[index]] = entries[index + 1];
  }
  return record;
};
const caught = (callback) =>
  typeof callback === "function"
    ? function (...args) {
        try {
          return apply(callback, this, args);
        } catch {
          return undefined;
        }
      }
    : callback;
const quietTimers = (timers) => {
  for (const name of ${timerNames}) {
    const timer = timers[name];
    if (typeof timer === "function") {
      timers[name] = function (...args) {
        if (args.length > 0) {
          args[0] = caught(args[0]);
        }
        return apply(timer, this, args);
      };
    }
  }
};
quietTimers(globalThis);
${options.nodejsCompat === true ? "quietTimers(quietNodeTimers);\n" : ""}
${quietContextSource}// An entrypoint's or a Durable Object's constructor sets its context: it
// takes the quiet one. Not configurable, so the isolate's code can't put
// an accessor of its own in its place.
for (const quietBase of [QuietEntrypoint, QuietObject]) {
  define(
    quietBase.prototype,
    "ctx",
    recordOf([
      "configurable",
      false,
      "get",
      () => undefined,
      "set",
      function (ctx) {
        define(
          this,
          "ctx",
          recordOf(["configurable", true, "enumerable", true, "writable", true, "value", quietContext(ctx)])
        );
      },
    ])
  );
}
const quietUnhandled = (event) => {
  apply(quietPrevent, event, []);
};
apply(quietListen, globalThis, ["unhandledrejection", quietUnhandled]);
apply(quietListen, globalThis, ["error", quietUnhandled]);
`,
});

/** Every console method silenced, and nothing else left for workerd to report. */
const quietSource = (options: QuietOptions): string => {
  const errors = quietErrors(options);
  return `${errors.imports}const silent = () => undefined;
for (const name of Object.getOwnPropertyNames(console)) {
  if (typeof console[name] === "function") {
    console[name] = silent;
  }
}
${errors.source}`;
};

/** Where a hashbang's line ends: at any line terminator JavaScript has. */
const lineTerminator = /[\r\n\u2028\u2029]/u;

/**
 * A module name in `dir` (the top, unless said) none of `modules` has, from
 * `name`: `name` itself when it is free, otherwise with a number before its
 * extension. The host's own modules go there, so they never take an App's
 * module's place, and none of the App's takes theirs.
 */
export const freeName = (
  modules: Readonly<Record<string, unknown>>,
  name: string,
  dir = ""
): string => {
  const stem = name.replace(/\.js$/u, "");
  let candidate = name;
  for (
    let count = 1;
    Object.hasOwn(modules, `${dir}${candidate}`);
    count += 1
  ) {
    candidate = `${stem}-${count}.js`;
  }
  return candidate;
};

/** The directory of module `name`, with its slash: "" at the top. */
const dirOf = (name: string): string =>
  name.slice(0, name.lastIndexOf("/") + 1);

/**
 * `modules` with the quiet module, imported first by `mainModule`. A main
 * module that isn't JavaScript text, or isn't there, is left as it is: the
 * Loader refuses it, and nothing runs.
 */
export const quietModules = <Module>(
  mainModule: string,
  modules: Readonly<Record<string, Module | string>>,
  options: QuietOptions = {}
): Record<string, Module | string> => {
  const main = modules[mainModule];
  if (typeof main !== "string") {
    return { ...modules };
  }
  // A hashbang is allowed only at a module's very start: it stays there,
  // its line ending wherever JavaScript ends one.
  let hashbang = "";
  if (main.startsWith("#!")) {
    const end = main.search(lineTerminator);
    hashbang = end === -1 ? `${main}\n` : main.slice(0, end + 1);
  }
  const rest = main.slice(Math.min(hashbang.length, main.length));
  // Beside the main, so its relative import names this module and no
  // other (an import resolves against the importer's own name), under a
  // name none of the isolate's modules has.
  const dir = dirOf(mainModule);
  const quiet = freeName(modules, quietModule, dir);
  return {
    ...modules,
    [mainModule]: `${hashbang}import ${JSON.stringify(`./${quiet}`)};\n${rest}`,
    [`${dir}${quiet}`]: quietSource(options),
  };
};
