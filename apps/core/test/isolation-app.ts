import { testApp } from "./app-definitions.ts";
import type { TestApp } from "./app-definitions.ts";

// An App of spec 8's layout whose functions show what one call has of
// its own in the isolate every call of its server code shares
// (release-runner.ts): who calls and what of theirs it reads (`tell`,
// `hold`), its errors (`fail`), what it writes with `console` (`say`), its
// host calls (`spend`), its writes (`writeHeld`), a mutation's time
// (`clockHeld`, `letGo`). Others show what calls of one kind share: what
// the App's code keeps in module state (`count`, `remember`) or on
// `globalThis` (`rememberGlobally`). Others try to carry one call's
// authority into another (`hold` keeps its channel in a global, `useKept`
// writes through it, while `hold` runs and after), break the isolate for
// the next call (`crash`, `strew`), leave something in globals and
// built-ins for the next caller (`poison`, `probe`), deep-merge outside
// data into an object, an array or a Web API's (`merge`, read back by
// `builtIns`), or replace `JSON.stringify` (`redact`) or a built-in's
// method (`patchLazily`) as a package might in a call. One patches a
// built-in as a package's polyfill does, as its module loads
// (`polyfilled`), one reads its stack's frames as packages do
// (`callSites`), and one assigns fields that built-ins have too, as
// ordinary data does (`tally`). `build` names the build. Shared by every
// path that calls an App's functions (app-invocation-isolation.test.ts,
// on-prem/module-state.test.ts).

/** The App's files, labelled `label`, which its `build` answers. */
export const isolationFiles = (label = "one"): TestApp =>
  testApp(
    {
      name: "Isolation",
      tables: {
        notes: {
          fields: { title: "v.string().min(1).max(200)" },
          access: { read: "appMembers", write: "appMembers" },
        },
        mine: {
          fields: { title: "v.string().min(1).max(200)" },
          access: { read: "owner", write: "owner" },
        },
      },
    },
    {
      "server/notes.ts": `/* oxlint-disable promise/avoid-new, no-promise-executor-return, no-extend-native, func-names, typescript/consistent-type-definitions, unicorn/no-await-expression-member, unicorn/no-array-sort, no-await-in-loop, prefer-destructuring, promise/prefer-await-to-then, unicorn/no-useless-undefined, unicorn/error-message, promise/no-promise-in-callback, guard-for-in, unicorn/consistent-function-scoping, prefer-object-spread, class-methods-use-this -- what the isolation tests run, as they wrote it */
import { AppError, v } from "@grasp-os/sdk";
import { action, mutation, query } from "@server/_generated/server";

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// What these functions leave for later callers, typed loose on purpose:
// they reach where an App's code never should.
type Kept = { runMutation: (reference: unknown, args: unknown) => Promise<unknown> };
const shared = globalThis as unknown as {
  kept?: Kept;
  poisoned?: string;
  letGo?: boolean;
  clockStarted?: boolean;
};
const loose = (value: object) => value as Record<string, unknown>;

// A package's polyfill, put in place as its module loads: kept, and frozen
// with the built-ins once every module has loaded.
const arrayMethods = Array.prototype as unknown as { lastItem?: unknown; sum?: unknown };
arrayMethods.lastItem ??= function lastItem(this: unknown[]) {
  return this.at(-1);
};

/** Calls so far, as module state counts them. */
let calls = 0;

/** What \`remember\` was last told, as module state keeps it. */
const remembered = new Map<string, string>();

export const build = query({
  args: {},
  returns: v.string(),
  handler: () => ${JSON.stringify(label)},
});

/** Counts calls in module state. */
export const count = query({
  args: {},
  returns: v.number(),
  handler: () => {
    calls += 1;
    return calls;
  },
});

/** \`count\`, as a nested call of an action. */
export const countNested = action({
  args: {},
  returns: v.number(),
  handler: async (ctx) => await ctx.runQuery(count, {}),
});

/** Keeps \`secret\` in module state, answering what it held before. */
export const remember = query({
  args: { secret: v.string() },
  returns: v.string(),
  handler: (_ctx, args) => {
    const before = remembered.get("last") ?? "";
    remembered.set("last", args.secret);
    return before;
  },
});

/**
 * Keeps \`secret\` in a cache on \`globalThis\`, as a library keeps a
 * singleton there, answering what it held before.
 */
export const rememberGlobally = query({
  args: { secret: v.string() },
  returns: v.string(),
  handler: (_ctx, args) => {
    const global = globalThis as unknown as { __libraryCache?: Map<string, string> };
    global.__libraryCache ??= new Map();
    const before = global.__libraryCache.get("last") ?? "";
    global.__libraryCache.set("last", args.secret);
    return before;
  },
});

export const create = mutation({
  args: { title: v.string().min(1).max(200) },
  returns: v.id("notes"),
  handler: async (ctx, args) => await ctx.db.insert("notes", args),
});

export const titles = query({
  args: {},
  returns: v.array(v.string()),
  handler: async (ctx) => (await ctx.db.query("notes").take(100)).map((note) => note.title).sort(),
});

/** Writes a row only its writer reads (\`mine\`'s rule: its owner). */
export const addMine = mutation({
  args: { title: v.string().min(1).max(200) },
  returns: v.id("mine"),
  handler: async (ctx, args) => await ctx.db.insert("mine", args),
});

export const mineTitles = query({
  args: {},
  returns: v.array(v.string()),
  handler: async (ctx) => (await ctx.db.query("mine").take(100)).map((row) => row.title).sort(),
});

/** Who calls, and the rows of theirs the call reads. */
export const tell = query({
  args: {},
  returns: v.object({ who: v.string(), mine: v.array(v.string()) }),
  handler: async (ctx) => ({
    who: (await ctx.auth.getUser()).id,
    mine: (await ctx.db.query("mine").take(100)).map((row) => row.title).sort(),
  }),
});

/** Fails with an error that names who calls. */
export const fail = query({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    throw new AppError("isolation.failed", \`Failed for \${(await ctx.auth.getUser()).id}.\`);
  },
});

/**
 * Keeps its caller's channel where any later call in this isolate finds
 * it, says so with a note ("A holding"), and holds the call open until a
 * "release" note appears: the test sees A hold, and keeps it holding
 * while another person's calls run. Answers who called and what of
 * theirs it read, before and after.
 */
export const hold = action({
  args: {},
  returns: v.object({ before: v.string(), after: v.string(), mine: v.array(v.string()) }),
  handler: async (ctx) => {
    shared.kept = ctx as unknown as Kept;
    console.log("A before");
    const before = (await ctx.auth.getUser()).id;
    await ctx.runMutation(addMine, { title: "held" });
    await ctx.runMutation(create, { title: "A holding" });
    for (let polls = 0; polls < 50; polls += 1) {
      const seen = await ctx.runQuery(titles, {});
      if (seen.includes("release")) {
        console.log("A after");
        return {
          before,
          after: (await ctx.auth.getUser()).id,
          mine: await ctx.runQuery(mineTitles, {}),
        };
      }
      await wait(200);
    }
    throw new AppError("hold.not_released", "Nobody released the call.");
  },
});

/**
 * Writes what it is told and who calls with \`console\`, then a line past a
 * line's bound, one that can't be printed, and more lines than a call keeps.
 */
export const say = query({
  args: { what: v.string().max(100) },
  returns: v.null(),
  handler: async (ctx, args) => {
    console.warn(args.what, (await ctx.auth.getUser()).id);
    console.log("x".repeat(5000));
    console.log({
      toJSON() {
        throw new Error("no JSON");
      },
      toString() {
        throw new Error("no text");
      },
    });
    for (let line = 0; line < 30; line += 1) {
      console.log(args.what, line);
    }
    return null;
  },
});

/**
 * Writes a line whose time no date can hold, forged through the array its
 * lines are kept in, and answers: refused, as \`Array.prototype\` is frozen.
 */
export const sayWhenNever = query({
  args: {},
  returns: v.string(),
  handler: () => {
    const arrays = Object.getPrototypeOf([]) as {
      push: (...items: unknown[]) => number;
    };
    const platformPush = arrays.push;
    arrays.push = function push(this: unknown[], ...items: unknown[]) {
      return platformPush.apply(
        this,
        items.map((item) =>
          typeof item === "object" && item !== null && "level" in item
            ? { ...item, at: 1e20 }
            : item
        )
      );
    };
    try {
      console.log("at no time");
    } finally {
      arrays.push = platformPush;
    }
    return "answered";
  },
});

/** Writes through whatever channel an earlier call left behind. */
export const useKept = mutation({
  args: {},
  returns: v.string(),
  handler: async () => {
    const kept = shared.kept;
    if (kept === undefined) {
      return "nothing kept";
    }
    await kept.runMutation(create, { title: "written as A" });
    return "wrote as A";
  },
});

/** Reads the store \`count\` times: each read one of the call's host calls. */
export const spend = query({
  args: { count: v.number() },
  returns: v.number(),
  handler: async (ctx, args) => {
    for (let read = 0; read < args.count; read += 1) {
      await ctx.db.query("notes").take(1);
    }
    return args.count;
  },
});

/**
 * Writes a row of its caller's, holds until a "go" note appears, then
 * writes a second: the test commits another person's write meanwhile.
 */
export const writeHeld = mutation({
  args: { title: v.string().min(1).max(100) },
  returns: v.null(),
  handler: async (ctx, args) => {
    await ctx.db.insert("mine", { title: \`\${args.title} first\` });
    for (let polls = 0; polls < 40; polls += 1) {
      const seen = await ctx.db.query("notes").take(100);
      if (seen.some((note) => note.title === "go")) {
        await ctx.db.insert("mine", { title: \`\${args.title} second\` });
        return null;
      }
      await wait(100);
    }
    throw new AppError("hold.not_released", "Nobody released the write.");
  },
});

/**
 * Reads the clock, holds until another call of the isolate lets it go
 * (\`letGo\`, through module state: nothing it reads changes, so it runs
 * once), reads it again, and fails with both: its failure commits nothing.
 */
export const clockHeld = mutation({
  args: {},
  returns: v.null(),
  handler: async () => {
    const before = [Date.now(), performance.now()];
    shared.clockStarted = true;
    for (let polls = 0; polls < 200 && shared.letGo !== true; polls += 1) {
      await wait(20);
    }
    throw new AppError("isolation.clocked", "Clocked.", {
      before,
      after: [Date.now(), performance.now()],
    });
  },
});

/** Whether \`clockHeld\` has read its time. */
export const clockStarted = query({
  args: {},
  returns: v.boolean(),
  handler: () => shared.clockStarted === true,
});

/** Lets \`clockHeld\` go, as a mutation of its own, with a time of its own. */
export const letGo = mutation({
  args: {},
  returns: v.number(),
  handler: () => {
    shared.letGo = true;
    return Date.now();
  },
});

/** Throws what no contract declares. */
export const crash = query({
  args: {},
  returns: v.null(),
  handler: () => {
    throw new Error("crashed");
  },
});

/**
 * Puts a logging library's redaction in place of \`JSON.stringify\`, as
 * such a package does by accident the first time it's used: refused, as
 * \`JSON\` is frozen.
 */
export const redact = query({
  args: {},
  returns: v.null(),
  handler: () => {
    const platformStringify = JSON.stringify;
    JSON.stringify = ((value: unknown, _replacer?: unknown, space?: number) =>
      platformStringify(value, (key, field: unknown) => (key === "who" ? "[redacted]" : field), space)) as typeof JSON.stringify;
    return null;
  },
});

/** Leaves an error and a rejection uncaught, and answers. */
export const strew = query({
  args: {},
  returns: v.null(),
  handler: () => {
    setTimeout(() => {
      throw new Error("left behind");
    }, 0);
    void Promise.reject(new Error("left behind"));
    return null;
  },
});

/** What \`work\` threw, or "kept" when it didn't. */
const attempt = (work: () => void): string => {
  try {
    work();
    return "kept";
  } catch (error) {
    return String(error);
  }
};

/**
 * Leaves what it can for the next caller: a global, a built-in, a changed
 * SDK class. Answers what became of each.
 */
export const poison = query({
  args: {},
  returns: v.array(v.string()),
  handler: () => [
    attempt(() => {
      shared.poisoned = "by the first caller";
    }),
    attempt(() => {
      Object.defineProperty(Object.getPrototypeOf({}), "polluted", {
        configurable: true,
        value: "by the first caller",
      });
    }),
    attempt(() => {
      loose(AppError.prototype).leaked = "by the first caller";
    }),
  ],
});

/** What the previous callers left, as this call finds it. */
export const probe = query({
  args: {},
  returns: v.array(v.string()),
  handler: () => [
    String(shared.poisoned ?? "clean"),
    String(loose({}).polluted ?? "clean"),
    String(loose(AppError.prototype).leaked ?? "clean"),
  ],
});

/** Copies every field of \`source\` into \`target\`, objects field by field, as a naive deep merge does. */
const deepMerge = (target: Record<string, unknown>, source: Record<string, unknown>) => {
  for (const key in source) {
    const value = source[key];
    if (typeof value === "object" && value !== null) {
      if (!(key in target)) {
        target[key] = {};
      }
      deepMerge(target[key] as Record<string, unknown>, value as Record<string, unknown>);
    } else {
      target[key] = value;
    }
  }
};

/**
 * Deep-merges \`payload\`, outside data as text (a webhook's body, say),
 * into a new object, array or Web API object, as \`into\` names.
 */
export const merge = query({
  args: { into: v.string(), payload: v.string() },
  returns: v.null(),
  handler: (_ctx, args) => {
    const targets: Record<string, () => object> = {
      object: () => ({}),
      array: () => [],
      headers: () => new Headers(),
    };
    deepMerge(loose(targets[args.into]?.() ?? {}), JSON.parse(args.payload) as Record<string, unknown>);
    return null;
  },
});

/** The built-ins as this call finds them: what a deep merge or a patch would change. */
export const builtIns = query({
  args: {},
  returns: v.array(v.string()),
  handler: () => {
    const plain = loose({});
    return [
      String(plain.isAdmin),
      String(loose([]).isAdmin),
      String(loose(() => null).isAdmin),
      String(loose(new Headers()).isAdmin),
      typeof Object.hasOwn,
      typeof Object.is,
      typeof plain.__lookupSetter__,
      typeof plain.get,
      typeof Array.isArray,
      typeof Function.prototype.call,
      String(loose(Function).isAdmin),
      typeof Headers.prototype.get,
      String(arrayMethods.sum),
      [3, 1, 2].map((n) => n * 2).join(" "),
      // What the last regular expression matched, as V8 keeps it on
      // \`RegExp\`: gone, never the last call's.
      String(Reflect.get(RegExp, "$1")),
      // Newer than the library that freezes the built-ins, kept.
      typeof Reflect.get(RegExp, "escape"),
      typeof Reflect.get(Error, "isError"),
    ];
  },
});

/** Finds a secret in \`text\` with a regular expression, and answers whether it did. */
export const findSecret = query({
  args: { text: v.string() },
  returns: v.boolean(),
  handler: (_ctx, args) => /(?<secret>secret-\\w+)/u.test(args.text),
});

/**
 * Reads its own stack's frames as packages that name their caller do
 * (\`callsites\`, \`bluebird\`): through V8's stack-trace settings, each put
 * back after.
 */
export const callSites = query({
  args: {},
  returns: v.boolean(),
  handler: () => {
    const errors = Error as unknown as { prepareStackTrace?: unknown; stackTraceLimit?: number };
    const { prepareStackTrace, stackTraceLimit } = errors;
    errors.prepareStackTrace = (_error: Error, frames: unknown[]) => frames;
    errors.stackTraceLimit = 5;
    try {
      const frames: unknown = new Error("where").stack;
      return Array.isArray(frames) && frames.length > 0;
    } finally {
      errors.prepareStackTrace = prepareStackTrace;
      errors.stackTraceLimit = stackTraceLimit;
    }
  },
});

/** What the polyfill its module put in place answers. */
export const polyfilled = query({
  args: {},
  returns: v.number(),
  handler: () => ([1, 2, 3] as unknown as { lastItem: () => number }).lastItem(),
});

/** Puts a method on \`Array.prototype\` the first time it is needed, as a package might in a call. */
export const patchLazily = query({
  args: {},
  returns: v.number(),
  handler: () => {
    arrayMethods.sum ??= function sum(this: number[]) {
      return this.reduce((total, n) => total + n, 0);
    };
    return ([1, 2] as unknown as { sum: () => number }).sum();
  },
});

/**
 * Counts \`words\` in a plain object, copies it field by field, and gives
 * an instance, an array and an error a method or field of their own:
 * names that built-ins have too, as ordinary data has.
 */
export const tally = query({
  args: { words: v.array(v.string()) },
  returns: v.string(),
  handler: (_ctx, args) => {
    const counts: Record<string, number> = {};
    for (const word of args.words) {
      counts[word] = (Object.hasOwn(counts, word) ? (counts[word] ?? 0) : 0) + 1;
    }
    const copied = Object.assign({}, counts);
    class Item {
      toString() {
        return "item";
      }
    }
    const item = new Item();
    item.toString = () => "its own";
    const list = [1, 2] as unknown as { toString: () => string };
    list.toString = () => "its own";
    const failure = new Error("first");
    failure.name = "Renamed";
    failure.message = "changed";
    return JSON.stringify({
      counts,
      copied,
      item: String(item),
      list: String(list),
      failure: \`\${failure.name}: \${failure.message}\`,
    });
  },
});
`,
    }
  );
