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
// the next call (`crash`, `strew`), or leave something in globals for
// the next caller (`poison`, `probe`). Others plant a value on a
// prototype through a careless merge of a person's text (`saveSettings`,
// `amIAdmin`), replace `JSON.stringify` as a package might (`redact`), or
// use what packages add to prototypes (`prototypes`). `build` names the
// build. Shared by every path that calls an App's functions
// (app-invocation-isolation.test.ts, on-prem/module-state.test.ts).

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
      "server/notes.ts": `/* oxlint-disable promise/avoid-new, no-promise-executor-return, no-extend-native, func-names, typescript/consistent-type-definitions, unicorn/no-await-expression-member, unicorn/no-array-sort, no-await-in-loop, prefer-destructuring, promise/prefer-await-to-then, unicorn/no-useless-undefined, unicorn/error-message, promise/no-promise-in-callback -- what the isolation tests run, as they wrote it */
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

// As packages do as they load: a polyfill's method, and a marker.
Object.defineProperty(Array.prototype, "lastOf", {
  configurable: true,
  writable: true,
  value(this: unknown[]) {
    return this.at(-1);
  },
});
Object.defineProperty(Array.prototype, "loadedBy", {
  configurable: true,
  writable: true,
  value: "a package, as it loaded",
});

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
 * lines are kept in, and answers.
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
 * such a package does by accident the first time it's used: every later
 * call of its isolate that stringifies masks who called.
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

/** Merges \`a\` into \`b\`, deep, as a careless helper does: through any key. */
const mergeDeep = (into: Record<string, unknown>, from: Record<string, unknown>): Record<string, unknown> => {
  for (const key of Object.keys(from)) {
    const value = from[key];
    const held = into[key];
    if (typeof value === "object" && value !== null && (typeof held === "object" || typeof held === "function") && held !== null) {
      mergeDeep(held as Record<string, unknown>, value as Record<string, unknown>);
    } else if (typeof value === "object" && value !== null) {
      into[key] = mergeDeep({}, value as Record<string, unknown>);
    } else {
      into[key] = value;
    }
  }
  return into;
};

/** Merges settings a person sent, as text, into defaults: carelessly. */
export const saveSettings = query({
  args: { text: v.string().max(1000) },
  returns: v.null(),
  handler: (_ctx, args) => {
    mergeDeep({ theme: "light" }, JSON.parse(args.text) as Record<string, unknown>);
    return null;
  },
});

/** Whether a plain object says its caller is an admin. */
export const amIAdmin = query({
  args: {},
  returns: v.boolean(),
  handler: () => (loose({}).isAdmin as unknown) === true,
});

/**
 * Uses what packages add to the prototypes: a method a polyfill adds as
 * its module loads (\`lastOf\`), a marker another leaves there as it loads
 * (\`loadedBy\`), and a method one adds the first time it's used, here
 * (\`totalOf\`).
 */
export const prototypes = query({
  args: {},
  returns: v.array(v.union(v.number(), v.string())),
  handler: () => {
    const arrays = Array.prototype as unknown as Record<string, unknown>;
    arrays.totalOf ??= function (this: number[]) {
      return this.reduce((sum, item) => sum + item, 0);
    };
    const used = [1, 2, 3] as unknown as Record<string, () => number> & { loadedBy?: string };
    return [used.lastOf(), used.totalOf(), String(used.loadedBy)];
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

/** Leaves what it can for the next caller: globals, a built-in, a changed SDK class. */
export const poison = query({
  args: {},
  returns: v.null(),
  handler: () => {
    shared.poisoned = "by the first caller";
    // Not enumerable: one that is breaks the App's own next calls, as the
    // SDK enumerates objects' keys.
    Object.defineProperty(Object.getPrototypeOf({}), "polluted", {
      configurable: true,
      value: "by the first caller",
    });
    loose(AppError.prototype).leaked = "by the first caller";
    return null;
  },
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
`,
    }
  );
