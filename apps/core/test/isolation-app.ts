import { testApp } from "./app-definitions.ts";
import type { TestApp } from "./app-definitions.ts";

// An App of spec 8's layout whose functions show what one call has of
// its own in the isolate every call of its server code shares
// (release-runner.ts): who calls and what of theirs it reads (`tell`,
// `hold`), its errors (`fail`), what it writes with `console` (`say`), its
// host calls (`spend`), its writes (`writeHeld`), a mutation's time
// (`clockHeld`, `letGo`), its module state (`count`, `remember`, a pool of
// randomness: `drawPooled`, `drawPooledHeld`). Others try to carry one
// call's authority into another (`hold` keeps its channel in a global,
// `useKept` writes through it, while `hold` runs and after), break the
// isolate for the next call (`crash`, `strew`), or leave something in
// globals for the next caller (`poison`, `probe`). `build` names the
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
      "server/notes.ts": `/* oxlint-disable promise/avoid-new, no-promise-executor-return, typescript/consistent-type-definitions, unicorn/no-await-expression-member, unicorn/no-array-sort, no-await-in-loop, prefer-destructuring, promise/prefer-await-to-then, unicorn/no-useless-undefined, unicorn/error-message, promise/no-promise-in-callback -- what the isolation tests run, as they wrote it */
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
  firstDraw?: number[];
  drawHeld?: boolean;
};
const loose = (value: object) => value as Record<string, unknown>;

/** Calls so far, as module state counts them. */
let calls = 0;

/** What \`remember\` was last told, as module state keeps it. */
const remembered = new Map<string, string>();

/** Bytes drawn ahead, as a library that pools its randomness keeps them. */
let pool: number[] = [];

// Names a wrapper of the code could have used, declared at the top level
// as any module may (release-runner.ts, the compiler's server-instance.ts).
const instance = { n: 41 };
let out = "out";
const registered = "registered";
const runFunction = "runFunction";
const instantiate = "instantiate";
const take = "take";

export const build = query({
  args: {},
  returns: v.string(),
  handler: () => {
    out = [instance.n, registered, runFunction, instantiate, take].join(",");
    return out === "41,registered,runFunction,instantiate,take"
      ? ${JSON.stringify(label)}
      : out;
  },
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
 * singleton there, answering what it held before: what any code writes to
 * a global crosses calls (release-runner.ts).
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

/** A random byte from the pool, filled 32 at a time as a library fills its own. */
const pooled = (): number => {
  if (pool.length === 0) {
    pool = [...crypto.getRandomValues(new Uint8Array(32))];
  }
  return pool.shift() ?? 0;
};

/** Whether \`drawPooledHeld\` holds. */
export const drawHeld = query({
  args: {},
  returns: v.boolean(),
  handler: () => shared.drawHeld === true,
});

/** Fills the pool, as a query using the library would. */
export const drawPooled = query({
  args: {},
  returns: v.number(),
  handler: () => pooled(),
});

/**
 * Draws from the pool and holds until a "go" note appears, which the test
 * writes meanwhile, so its reads go stale and it runs again: what it drew
 * in the run before it finds in a global (\`firstDraw\`), and writes both.
 */
export const drawPooledHeld = mutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const drawn = [pooled(), pooled(), pooled(), pooled()];
    const before = shared.firstDraw;
    shared.firstDraw ??= drawn;
    // Read before saying it holds: a "go" written after makes it stale.
    await ctx.db.query("notes").take(100);
    shared.drawHeld = true;
    for (let polls = 0; polls < 40; polls += 1) {
      const seen = await ctx.db.query("notes").take(100);
      if (seen.some((note) => note.title === "go")) {
        await ctx.db.insert("mine", {
          title: JSON.stringify({ drawn, before: before ?? null }),
        });
        return null;
      }
      await wait(100);
    }
    throw new AppError("hold.not_released", "Nobody released the draw.");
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

/** Leaves what it can for the next caller: module state, globals, a changed SDK class. */
export const poison = query({
  args: {},
  returns: v.null(),
  handler: () => {
    shared.poisoned = "by the first caller";
    // Not enumerable: one that is breaks the App's own next calls, whose
    // bundled code enumerates objects' keys (release-runner.ts).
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
