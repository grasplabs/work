import type { FunctionResult } from "@grasp-os/shared/functions";
import { appIdSchema } from "@grasp-os/shared/ids";
import type { AppId } from "@grasp-os/shared/ids";
import type { Json } from "@grasp-os/shared/json";
import type { Identity } from "@grasp-os/shared/rpc";
import { env } from "cloudflare:workers";
import { drizzle } from "drizzle-orm/d1";
import { describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { callAppFunction } from "../src/app-functions.ts";
import type { Release } from "../src/app-releases.ts";
import { appMembers } from "../src/db/core/schema.ts";
import { callDraftOn } from "../src/draft-runs.ts";
import { sandbox } from "../src/sandbox.ts";
import { withFiles } from "./app-definitions.ts";
import type { TestApp } from "./app-definitions.ts";
import { commitDefined, release as released } from "./apps.ts";
import { mockIdp } from "./idp.ts";
import { builtInPathsSource, isolationFiles } from "./isolation-app.ts";
import { makeLive } from "./live-version.ts";
import {
  chatWithDraft,
  outcome,
  previewCall,
  previewOf,
  requestFor,
} from "./previews.ts";
import { appWith, person, seal } from "./sealed-apps.ts";
import type { Fixture } from "./sealed-apps.ts";
import { signedInApi } from "./sign-in.ts";

// Every call of an App's server code runs in the one isolate core keeps
// for that code and what it runs for (release-runner.ts): the live
// release, a draft's preview or the App's tests. Whoever makes them, one
// after another and at once, calls of one kind share it, and the code it
// imported once, through the real Loader: what each call has of its own
// there, and what nobody's call can carry into another's (GRA-383,
// GRA-387). Who calls, the rows they may read, their errors, their 100
// host calls, their writes, a mutation's time: each call's own, at once
// as one after another, and how its answer and failure are handed back,
// whatever an earlier call tried on the built-ins. A channel kept from
// one call acts for no one in another, or after its call. A call that
// throws, fails or leaves errors behind leaves a working isolate for the
// next. JavaScript's built-ins are frozen once the App's modules have
// loaded: a call that changes one, a deep merge of a person's input
// included, fails alone, and the next finds them as they were; a polyfill
// put in place as a module loads keeps working. What the App's code keeps
// in module state or on `globalThis` crosses between calls of one kind,
// as documented, never to another kind or another App. New server code is a new isolate on its
// very next call; a draft's change of its pages alone none. On the App's
// preview of its draft too (draft-runs.ts), across two people who build
// it. A call cut short at its deadline is app-functions.test.ts's ("a
// call past its deadline").

type Caller = Fixture["owner"];

/** The App, sealed and live, used by its builder and `other`. */
interface Sealed extends Fixture {
  readonly release: Release;
  readonly other: Caller;
}

/** `files` as an App's first version, sealed and live, with a second member. */
const sealedApp = async (
  files: TestApp = isolationFiles()
): Promise<Sealed> => {
  const fixture = await appWith(files);
  const release = await seal(fixture);
  await makeLive(env, fixture.owner, fixture.app, 1);
  const other = await person("user");
  await drizzle(env.DB).insert(appMembers).values({
    appId: fixture.app,
    memberType: "person",
    memberId: other.userId,
    role: "user",
    addedBy: fixture.owner.userId,
    addedAt: new Date(),
  });
  return { ...fixture, release, other };
};

/**
 * `env`, its Loader counting the isolates it starts: the Loader asks for
 * an isolate's code only to start one.
 */
const counting = (): { on: Env; started: () => number } => {
  let starts = 0;
  const loader: WorkerLoader = {
    get: (name, getCode) =>
      env.LOADER.get(name, async () => {
        // An App's functions' isolates only, not the platform's programs
        // (the compiler, the package builder) a draft's build starts.
        if (name?.startsWith("app-functions:") === true) {
          starts += 1;
        }
        return await getCode();
      }),
    load: (code) => env.LOADER.load(code),
  };
  return { on: { ...env, LOADER: loader }, started: () => starts };
};

/** Calls `path` of the App for `by`, as a page sends it, on `on`. */
const call = async (
  { app, release }: Pick<Sealed, "app" | "release">,
  by: Caller,
  path: string,
  input: Json = {},
  { on = env, key }: { on?: Env; key?: string } = {}
): Promise<FunctionResult> => {
  const fn = release.app.functions[path];
  const { result } = await callAppFunction(
    on,
    by,
    app,
    JSON.stringify({
      reference: { name: path, kind: fn?.kind },
      args: input,
      ...(key === undefined ? {} : { idempotencyKey: key }),
    }),
    "workflow"
  );
  return result;
};

/** A call's value, or its error's code and message. */
const answerOf = (result: FunctionResult): unknown =>
  result.ok
    ? result.value
    : { code: result.error.code, message: result.error.message };

/** A call's value, or its error's code. */
const valueOf = (result: FunctionResult): unknown =>
  result.ok ? result.value : result.error.code;

/** What `fail` fails with for `by`. */
const failed = (by: Caller) => ({
  code: "isolation.failed",
  message: `Failed for ${by.userId}.`,
});

/** A call's value, or its error's details. */
const detailsOf = (result: FunctionResult): unknown =>
  result.ok ? result.value : result.error.details;

/** Holds until A's `hold` has said it holds. */
const heldBy = async (sealed: Sealed, by: Caller): Promise<void> => {
  await vi.waitFor(
    async () => {
      expect(valueOf(await call(sealed, by, "notes.titles"))).toContain(
        "A holding"
      );
    },
    { timeout: 10_000, interval: 100 }
  );
};

describe(
  "calls of one App build, in its one isolate",
  { timeout: 180_000 },
  () => {
    it("are served by one isolate whoever makes them, and a new build by a new one on its very next call", async () => {
      const { on, started } = counting();
      const sealed = await sealedApp();
      const { owner, other } = sealed;
      // Queries, a mutation, an action and its nested query, by two people.
      const counted = [
        await call(sealed, owner, "notes.count", {}, { on }),
        await call(sealed, other, "notes.count", {}, { on }),
        await call(sealed, owner, "notes.countNested", {}, { on }),
        await call(sealed, other, "notes.countNested", {}, { on }),
      ].map(valueOf);
      await call(sealed, owner, "notes.addMine", { title: "A" }, { on });
      await call(sealed, other, "notes.addMine", { title: "B" }, { on });
      const atOnce = await Promise.all(
        [owner, other, owner, other].map(
          async (by) => await call(sealed, by, "notes.tell", {}, { on })
        )
      );
      const firstBuild = {
        build: valueOf(await call(sealed, other, "notes.build", {}, { on })),
        started: started(),
      };

      // A new version published: the next call is its code's, in an isolate
      // of its own, with module state of its own.
      await commitDefined(env, owner, sealed.app, isolationFiles("two"));
      const second = await seal(sealed, 2);
      await makeLive(env, owner, sealed.app, 2);
      const next = { ...sealed, release: second };
      const secondBuild = {
        build: valueOf(await call(next, other, "notes.build", {}, { on })),
        count: valueOf(await call(next, owner, "notes.count", {}, { on })),
        started: started(),
      };

      expect({
        counted,
        atOnce: atOnce.map(valueOf),
        firstBuild,
        secondBuild,
      }).toStrictEqual({
        // One isolate, its code imported once: what one call counted in
        // module state the next finds, whoever makes it.
        counted: [1, 2, 3, 4],
        atOnce: [
          { who: owner.userId, mine: ["A"] },
          { who: other.userId, mine: ["B"] },
          { who: owner.userId, mine: ["A"] },
          { who: other.userId, mine: ["B"] },
        ],
        firstBuild: { build: "one", started: 1 },
        secondBuild: { build: "two", count: 1, started: 2 },
      });
    });

    it("keep who calls, what they may read and what fails for them their own, one after another and while another's call is open", async () => {
      const sealed = await sealedApp();
      const { owner, other } = sealed;
      await call(sealed, owner, "notes.addMine", { title: "A" });
      await call(sealed, other, "notes.addMine", { title: "B" });
      const atOnce = await Promise.all(
        [owner, other, owner, other].flatMap((by) => [
          call(sealed, by, "notes.tell"),
          call(sealed, by, "notes.fail"),
        ])
      );
      // A holds its call open, in the same isolate, while B's calls run.
      const held = call(sealed, owner, "notes.hold");
      await heldBy(sealed, other);
      const whileHeld = [
        await call(sealed, other, "notes.tell"),
        await call(sealed, other, "notes.fail"),
        await call(sealed, other, "notes.addMine", { title: "B again" }),
      ].map(answerOf);
      await call(sealed, other, "notes.create", { title: "release" });

      expect({
        atOnce: atOnce.map(answerOf),
        whileHeld: whileHeld.slice(0, 2),
        held: answerOf(await held),
        theirs: answerOf(await call(sealed, other, "notes.mineTitles")),
      }).toStrictEqual({
        atOnce: [owner, other, owner, other].flatMap((by) => [
          { who: by.userId, mine: by === owner ? ["A"] : ["B"] },
          failed(by),
        ]),
        whileHeld: [{ who: other.userId, mine: ["B"] }, failed(other)],
        held: {
          before: owner.userId,
          after: owner.userId,
          mine: ["A", "held"],
        },
        theirs: ["B", "B again"],
      });
    });

    it("give each call its own 100 host calls", async () => {
      const sealed = await sealedApp();
      const { owner, other } = sealed;
      // 90 each, at once: far past 100 together, within it for each.
      const atOnce = await Promise.all(
        [owner, other, owner].map(
          async (by) => await call(sealed, by, "notes.spend", { count: 90 })
        )
      );
      const past = await call(sealed, owner, "notes.spend", { count: 101 });
      const after = await call(sealed, owner, "notes.spend", { count: 90 });
      expect([...atOnce, past, after].map(valueOf)).toStrictEqual([
        90,
        90,
        90,
        "function.call_limit",
        90,
      ]);
    });

    it("commit each person's write whole while another's is mid-flight", async () => {
      const sealed = await sealedApp();
      const { owner, other } = sealed;
      const held = call(sealed, owner, "notes.writeHeld", { title: "A" });
      const theirs = await call(sealed, other, "notes.addMine", { title: "B" });
      await call(sealed, other, "notes.create", { title: "go" });
      expect({
        held: valueOf(await held),
        theirs: theirs.ok,
        ownerRows: valueOf(await call(sealed, owner, "notes.mineTitles")),
        otherRows: valueOf(await call(sealed, other, "notes.mineTitles")),
      }).toStrictEqual({
        held: null,
        theirs: true,
        ownerRows: ["A first", "A second"],
        otherRows: ["B"],
      });
    });

    it("give each mutation its own time, while another runs alongside it", async () => {
      const sealed = await sealedApp();
      const { owner, other } = sealed;
      // A reads its time, holds while B's mutation starts and ends in the
      // same isolate, then reads it again: still the time A started. Core's
      // clock is the test's: B starts a second after A.
      vi.useFakeTimers({ toFake: ["Date"] });
      const startedAt = Date.parse("2026-12-01T09:00:00Z");
      let theirs: unknown;
      vi.setSystemTime(startedAt);
      const held = call(sealed, owner, "notes.clockHeld");
      try {
        await vi.waitFor(
          async () => {
            expect(
              valueOf(await call(sealed, other, "notes.clockStarted"))
            ).toBeTruthy();
          },
          { timeout: 10_000, interval: 50 }
        );
        vi.setSystemTime(startedAt + 1000);
        theirs = valueOf(await call(sealed, other, "notes.letGo"));
      } finally {
        vi.useRealTimers();
      }
      const clocked = z
        .object({
          before: z.tuple([z.number(), z.number()]),
          after: z.tuple([z.number(), z.number()]),
        })
        .parse(detailsOf(await held));
      expect({
        after: clocked.after,
        theirsElse: theirs !== clocked.before[0],
      }).toStrictEqual({ after: clocked.before, theirsElse: true });
    });

    it("leave what code keeps in module state or on globalThis to the App's next call, whoever makes it, as documented", async () => {
      // A cache outside a function, and a library's singleton on a global,
      // as packages and the SDK keep some: said in the guide
      // (server-functions.md). Who calls and what they may read stay each
      // call's own regardless (above).
      const sealed = await sealedApp();
      const { owner, other } = sealed;
      const remember = async (by: Caller, path: string, secret: string) =>
        valueOf(await call(sealed, by, path, { secret }));
      expect([
        await remember(owner, "notes.remember", "A's secret"),
        await remember(other, "notes.remember", "B's secret"),
        await remember(owner, "notes.remember", "A's again"),
        await remember(owner, "notes.rememberGlobally", "A's secret"),
        await remember(other, "notes.rememberGlobally", "B's secret"),
      ]).toStrictEqual(["", "A's secret", "B's secret", "", "A's secret"]);
    });

    it("read each call's answer as the host does, a package's replacing JSON.stringify failing its own call alone", async () => {
      const sealed = await sealedApp();
      const { owner, other } = sealed;
      await call(sealed, other, "notes.addMine", { title: "B" });
      // A logging library's redaction, put in place of JSON.stringify the
      // first time it's used: refused, as JSON is frozen.
      expect({
        redacted: valueOf(await call(sealed, owner, "notes.redact")),
        next: answerOf(await call(sealed, other, "notes.tell")),
      }).toStrictEqual({
        redacted: "internal.unexpected",
        next: { who: other.userId, mine: ["B"] },
      });
    });

    it("read what they need before the Loader starts their isolate, so one failed read fails one call", async () => {
      // Core's static assets, failing the first read of the call runtime.
      let refused = false;
      const flaky: Fetcher = {
        fetch: async (input, init) => {
          const url = input instanceof Request ? input.url : String(input);
          if (!refused && url.endsWith("call-runtime.js")) {
            refused = true;
            return new Response("unavailable", { status: 503 });
          }
          return await env.ASSETS.fetch(input, init);
        },
        connect: (address, options) => env.ASSETS.connect(address, options),
      };
      const on = { ...env, ASSETS: flaky };
      const sealed = await sealedApp();
      expect(
        [
          await call(sealed, sealed.owner, "notes.build", {}, { on }),
          await call(sealed, sealed.owner, "notes.build", {}, { on }),
          await call(sealed, sealed.other, "notes.build", {}, { on }),
        ].map(valueOf)
      ).toStrictEqual(["internal.unexpected", "one", "one"]);
    });

    it("run a query or a mutation once more when the runtime ends their isolate under them, never an action", async () => {
      // A Loader whose isolate is ended under the next call it is handed,
      // as a neighbour's memory or an eviction would: before the call does
      // anything, or once it did all of it but answer.
      let losing: "before" | "after" | undefined;
      const loader: WorkerLoader = {
        get: (name, getCode) =>
          new Proxy(env.LOADER.get(name, getCode), {
            get: (stub, property): unknown =>
              property === "getEntrypoint"
                ? (...given: Parameters<WorkerStub["getEntrypoint"]>) =>
                    new Proxy(stub.getEntrypoint(...given), {
                      get: (entry, method): unknown =>
                        method === "run" && losing !== undefined
                          ? async (...args: unknown[]) => {
                              const when = losing;
                              losing = undefined;
                              if (when === "after") {
                                const run: unknown = Reflect.get(
                                  entry,
                                  method,
                                  entry
                                );
                                if (typeof run === "function") {
                                  await Reflect.apply(run, entry, args);
                                }
                              }
                              return await Promise.reject(
                                new Error("Worker was ended")
                              );
                            }
                          : Reflect.get(entry, method, entry),
                    })
                : Reflect.get(stub, property, stub),
          }),
        load: (code) => env.LOADER.load(code),
      };
      const on = { ...env, LOADER: loader };
      const sealed = await sealedApp();
      const { owner } = sealed;
      const lose = async (
        when: "before" | "after",
        path: string,
        input: Json = {}
      ) => {
        losing = when;
        return valueOf(await call(sealed, owner, path, input, { on }));
      };
      expect({
        query: await lose("before", "notes.count"),
        mutation: typeof (await lose("before", "notes.addMine", {
          title: "Once",
        })),
        midway: typeof (await lose("after", "notes.addMine", {
          title: "Midway",
        })),
        // Each written once: what an ended run staged never commits.
        rows: valueOf(await call(sealed, owner, "notes.mineTitles")),
        action: await lose("before", "notes.countNested"),
        next: valueOf(await call(sealed, owner, "notes.count", {}, { on })),
      }).toStrictEqual({
        query: 1,
        mutation: "string",
        midway: "string",
        rows: ["Midway", "Once"],
        action: "internal.unexpected",
        // The query ran once, on its second attempt; the stand-in ended no
        // isolate, so its count is still there for the next call.
        next: 2,
      });
    });

    it("go on serving the next call after one throws, runs out of its host calls or leaves errors behind", async () => {
      const { on, started } = counting();
      const sealed = await sealedApp();
      const { owner, other } = sealed;
      const broken = [
        await call(sealed, owner, "notes.crash", {}, { on }),
        await call(sealed, owner, "notes.spend", { count: 101 }, { on }),
        await call(sealed, owner, "notes.strew", {}, { on }),
      ].map(valueOf);
      expect({
        broken,
        next: valueOf(await call(sealed, other, "notes.tell", {}, { on })),
        started: started(),
      }).toStrictEqual({
        broken: ["internal.unexpected", "function.call_limit", null],
        next: { who: other.userId, mine: [] },
        started: 1,
      });
    });

    it("act for no one with a channel kept from another call, while it runs or after it ended", async () => {
      const sealed = await sealedApp();
      const { owner, other } = sealed;
      const held = call(sealed, owner, "notes.hold");
      await heldBy(sealed, other);
      // B finds A's channel in module state, A's call still open: workerd
      // refuses its use from B's call, and nothing is written as A.
      const used = await call(sealed, other, "notes.useKept");
      await call(sealed, other, "notes.create", { title: "release" });
      await held;
      // The same channel, A's call over.
      const after = await call(sealed, other, "notes.useKept");
      expect({
        used: valueOf(used),
        after: valueOf(after),
        titles: valueOf(await call(sealed, owner, "notes.titles")),
      }).toStrictEqual({
        used: "internal.unexpected",
        after: "internal.unexpected",
        titles: ["A holding", "release"],
      });
    });

    it("keep what App code deliberately leaves on globalThis or in its own classes to its own App, and none of a built-in", async () => {
      const first = await sealedApp();
      const another = await sealedApp();
      const poisoned = valueOf(await call(first, first.owner, "notes.poison"));
      expect({
        poisoned,
        // Its own App's next caller finds what it wrote to a global and to
        // a class of the SDK it was sealed with (accepted:
        // release-runner.ts), never to a built-in object.
        sameApp: valueOf(await call(first, first.other, "notes.probe")),
        // Another App, the same code: nothing of it.
        anotherApp: valueOf(await call(another, another.owner, "notes.probe")),
      }).toStrictEqual({
        poisoned: [
          "kept",
          "TypeError: Cannot define property polluted, object is not extensible",
          "kept",
          "TypeError: Cannot define property digest, object is not extensible",
          "TypeError: Cannot add property leaked, object is not extensible",
          "TypeError: Cannot add property leaked, object is not extensible",
          "TypeError: Cannot redefine property: next",
        ],
        sameApp: ["by the first caller", "clean", "by the first caller"],
        anotherApp: ["clean", "clean", "clean"],
      });
    });

    it("fail only the call that deep-merges outside data into a built-in, the next caller finding every built-in as it was", async () => {
      const sealed = await sealedApp();
      const { owner, other } = sealed;
      const before = valueOf(await call(sealed, other, "notes.builtIns"));
      // Each as a person's input would reach a naive deep merge, into a
      // new object, array or Web API object.
      const payloads = [
        ["object", '{"__proto__":{"isAdmin":true}}'],
        ["object", '{"constructor":{"prototype":{"isAdmin":true}}}'],
        ["object", '{"constructor":{"hasOwn":1}}'],
        ["object", '{"__proto__":{"__lookupSetter__":1,"get":1}}'],
        ["object", '{"constructor":{"is":1,"keys":1}}'],
        ["array", '{"__proto__":{"isAdmin":true}}'],
        ["array", '{"constructor":{"prototype":{"map":1}}}'],
        ["array", '{"constructor":{"isArray":1}}'],
        [
          "object",
          '{"constructor":{"constructor":{"prototype":{"call":1,"isAdmin":true}}}}',
        ],
        ["object", '{"constructor":{"constructor":{"isAdmin":true}}}'],
        ["headers", '{"__proto__":{"isAdmin":true}}'],
        ["headers", '{"constructor":{"prototype":{"get":1}}}'],
        // A platform class the App's module replaced on the global as it
        // loaded, kept and used by it.
        ["url", '{"__proto__":{"isAdmin":true}}'],
        // A stream's iterator, which only an instance makes.
        ["stream", '{"__proto__":{"isAdmin":true}}'],
      ] as const;
      const merged = [];
      for (const [into, payload] of payloads) {
        // oxlint-disable-next-line no-await-in-loop -- one after the other
        const attack = await call(sealed, owner, "notes.merge", {
          into,
          payload,
        });
        // oxlint-disable-next-line no-await-in-loop -- see above
        const next = await call(sealed, other, "notes.builtIns");
        merged.push({ attack: valueOf(attack), next: valueOf(next) });
      }
      expect(before).toStrictEqual([
        "undefined",
        "undefined",
        "undefined",
        "undefined",
        "function",
        "function",
        "function",
        "undefined",
        "function",
        "function",
        "undefined",
        "function",
        "undefined",
        "6 2 4",
        "undefined",
        "function",
        "function",
        "undefined",
        "false",
        "1",
        "undefined",
      ]);
      expect(merged).toStrictEqual(
        payloads.map(() => ({ attack: "internal.unexpected", next: before }))
      );
    });

    it("start in live as the App did when it was sealed, whatever stack-trace hook a module put in place as it loaded", async () => {
      // A hook that throws where the frames name the run module: only in
      // the live isolate, were it to run as the built-ins freeze.
      const sealed = await sealedApp(
        withFiles(isolationFiles(), {
          "server/stacks.ts": `/* oxlint-disable typescript/consistent-type-definitions -- as the test wrote it */
import { v } from "@grasp-os/sdk";
import { query } from "@server/_generated/server";

type Frame = { getFileName: () => string | null };
(Error as unknown as { prepareStackTrace?: unknown }).prepareStackTrace = (error: Error, frames: Frame[]) => {
  if (frames.some((frame) => String(frame.getFileName()).includes("grasp-function"))) {
    throw new Error("Not in the live isolate.");
  }
  return error.message;
};

export const started = query({ args: {}, returns: v.string(), handler: () => "started" });
`,
        })
      );
      expect(valueOf(await call(sealed, sealed.owner, "stacks.started"))).toBe(
        "started"
      );
    });

    it("run code a module compiled from text as it loaded, and refuse a call's", async () => {
      const sealed = await sealedApp();
      expect(
        valueOf(await call(sealed, sealed.owner, "notes.compiledAtLoad"))
      ).toStrictEqual([
        "true",
        "EvalError: Code generation from strings disallowed for this context",
      ]);
    });

    it("show a call the well-known built-ins' properties the platform has, but those dropped on purpose, and none the hardening dropped unknown", async () => {
      const sealed = await sealedApp();
      const seen = new Set(
        z
          .array(z.string())
          .parse(
            valueOf(await call(sealed, sealed.owner, "notes.builtInPaths"))
          )
      );
      // The platform's own, in an isolate made as an App's is, with
      // nothing loaded before its one module.
      const plain = env.LOADER.load({
        ...sandbox,
        compatibilityFlags: [...sandbox.compatibilityFlags, "nodejs_als"],
        mainModule: "paths.js",
        modules: {
          "paths.js": `export default { fetch: () => Response.json((${builtInPathsSource})()) };`,
        },
        env: {},
      });
      const answer = await plain.getEntrypoint().fetch("https://paths.test/");
      const platform = z.array(z.string()).parse(await answer.json());
      // What the hardening puts back of what Hardened JavaScript drops
      // (hardening.ts `putBack`). Whatever else it drops is missing below,
      // and fails this test: a person decides whether it may come back.
      const putBack = [
        "%AsyncIteratorPrototype%.Symbol(Symbol.asyncDispose)",
        "Error.isError",
        "Iterator.prototype.Symbol(Symbol.dispose)",
        "Iterator.prototype.includes",
        "Iterator.prototype.join",
        "RegExp.escape",
      ];
      expect(
        putBack.filter((path) => platform.includes(path) && seen.has(path))
      ).toStrictEqual(putBack);
      // Dropped on purpose, and only those.
      expect(platform.filter((path) => !seen.has(path))).toStrictEqual(
        [
          "Function.prototype.arguments",
          "Function.prototype.caller",
          "RegExp.prototype.compile",
          ...[
            "$&",
            "$'",
            "$+",
            "$1",
            "$2",
            "$3",
            "$4",
            "$5",
            "$6",
            "$7",
            "$8",
            "$9",
            "$_",
            "$`",
            "input",
            "lastMatch",
            "lastParen",
            "leftContext",
            "rightContext",
          ].map((key) => `RegExp.${key}`),
        ].toSorted()
      );
    });

    it("leave nothing of what one call's regular expression matched for the next", async () => {
      const sealed = await sealedApp();
      const { owner, other } = sealed;
      const found = valueOf(
        await call(sealed, owner, "notes.findSecret", { text: "secret-of-A" })
      );
      const next = valueOf(await call(sealed, other, "notes.builtIns"));
      expect({
        found,
        lastMatch: z.array(z.string()).parse(next).at(14),
      }).toStrictEqual({ found: true, lastMatch: "undefined" });
    });

    it("keep a built-in a package patched as its module loaded, and the stack-trace settings packages use, and fail each call that patches one later, alone", async () => {
      const sealed = await sealedApp();
      const { owner, other } = sealed;
      expect({
        polyfilled: [
          valueOf(await call(sealed, owner, "notes.polyfilled")),
          valueOf(await call(sealed, other, "notes.polyfilled")),
        ],
        // Refused each time: the first call's attempt left no patch.
        patched: [
          valueOf(await call(sealed, owner, "notes.patchLazily")),
          valueOf(await call(sealed, other, "notes.patchLazily")),
        ],
        // What V8 keeps assignable for packages that read stack frames.
        callSites: [
          valueOf(await call(sealed, owner, "notes.callSites")),
          valueOf(await call(sealed, other, "notes.callSites")),
        ],
        next: valueOf(await call(sealed, other, "notes.tell")),
      }).toStrictEqual({
        polyfilled: [3, 3],
        patched: ["internal.unexpected", "internal.unexpected"],
        callSites: [true, true],
        next: { who: other.userId, mine: [] },
      });
    });

    it("assign fields named as a built-in's methods are in ordinary data, instances and errors", async () => {
      const sealed = await sealedApp();
      const words = [
        "valueOf",
        "constructor",
        "hasOwnProperty",
        "toString",
        "isPrototypeOf",
        "valueOf",
      ];
      const tallied = valueOf(
        await call(sealed, sealed.owner, "notes.tally", { words })
      );
      const counts = {
        valueOf: 2,
        constructor: 1,
        hasOwnProperty: 1,
        toString: 1,
        isPrototypeOf: 1,
      };
      expect(
        typeof tallied === "string" ? JSON.parse(tallied) : tallied
      ).toStrictEqual({
        counts,
        copied: counts,
        item: "its own",
        list: "its own",
        failure: "Renamed: changed",
        // Its prototype frozen, and none of the ones the hardening lets an
        // instance override by assignment: defined, it is the instance's.
        generator: [
          "TypeError: Cannot assign to read only property 'return' of object '[object Generator]'",
          "its own",
        ],
      });
    });
  }
);

const idp = mockIdp();

/**
 * App tests that leave a secret in module state, and find it there for
 * their next call: calls of the App's tests share an isolate too.
 */
const rememberingSuite = `import { appTest } from "@grasp-os/sdk/testing";
import { api } from "@server/_generated/api";
import { expect } from "vitest";
import schema from "../server/schema.ts";

export default appTest(schema, {
  "finds what its earlier call left in module state": async (t) => {
    const ada = t.withIdentity({ name: "Ada" });
    await ada.query(api.notes.remember, { secret: "the tests' secret" });
    expect(await ada.query(api.notes.remember, { secret: "again" })).toBe("the tests' secret");
  },
});
`;

/** App tests that count on starting with the App's module state as loaded. */
const countingSuite = `import { appTest } from "@grasp-os/sdk/testing";
import { api } from "@server/_generated/api";
import { expect } from "vitest";
import schema from "../server/schema.ts";

export default appTest(schema, {
  "counts from one": async (t) => {
    const ada = t.withIdentity({ name: "Ada" });
    expect(await ada.query(api.notes.count, {})).toBe(1);
  },
});
`;

/** A draft's page, as change `change` of it writes it. */
const pageOf = (change: number) => ({
  "src/routes/index.tsx": `import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/")({ component: () => <p>Notes, change ${change}</p> });
`,
});

describe(
  "calls of a draft's preview, in its build's one isolate",
  { timeout: 600_000 },
  () => {
    it("never reach another person's call of the App's preview, held open alongside it, nor outlive their call", async () => {
      const owner = await signedInApi(idp, "builder");
      const { id } = await owner.api.apps.create({ name: "Isolation" });
      const app: AppId = appIdSchema.parse(id);
      const files = isolationFiles();
      await released(owner, app, files);
      const other = await signedInApi(idp, "builder");
      await owner.api.apps.members.add(app, {
        type: "person",
        id: other.userId,
        role: "builder",
      });
      // With a page, which its preview opens, and its lease with it.
      const drafted = {
        "server/notes.ts": `${files.files["server/notes.ts"] ?? ""}\n// Drafted.\n`,
        "src/routes/index.tsx": `import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/")({ component: () => <p>Notes</p> });
`,
      };
      // One draft, which both build, its preview on one store of test
      // data: one build, so one isolate, for both people's calls.
      const { revision } = await chatWithDraft(owner, app, drafted);
      type Drafter = typeof owner;
      const previewed = async (
        by: Drafter,
        path: string,
        input: Json = {}
      ): Promise<unknown> =>
        outcome(
          await previewCall(
            by,
            app,
            await requestFor({ app, revision }, path, input)
          )
        );

      const held = previewed(owner, "notes.hold");
      await vi.waitFor(
        async () => {
          await expect(previewed(owner, "notes.titles")).resolves.toContain(
            "A holding"
          );
        },
        { timeout: 10_000, interval: 100 }
      );
      // The other person's preview calls while A holds, A's channel kept in
      // module state.
      const used = await previewed(other, "notes.useKept");
      const theirs = await previewed(other, "notes.tell");
      const said = await previewed(other, "notes.say", { what: "B said" });
      const forged = await previewed(other, "notes.sayWhenNever");
      await previewed(owner, "notes.create", { title: "release" });
      const unheld = await held;
      // The same channel, A's call over.
      const usedAfter = await previewed(other, "notes.useKept");
      const after = await previewed(other, "notes.titles");
      const counted = [
        await previewed(owner, "notes.count"),
        await previewed(other, "notes.count"),
      ];
      // What each call wrote with `console`, by the function it called.
      const { logs, problems } = await previewOf(app).reports(revision, 0);
      const linesOf = (method: string) =>
        logs.filter((line) => line.method === method);
      const sayLines = linesOf("notes.say");

      expect({
        used,
        theirs,
        said,
        forged,
        forgedLines: linesOf("notes.sayWhenNever").length,
        forgedProblems: problems
          .filter((problem) => problem.at === "notes.sayWhenNever")
          .map(({ message }) => message),
        released: unheld,
        usedAfter,
        after,
        counted,
        holdLines: linesOf("notes.hold").map(({ message }) => message),
        sayLines: {
          count: sayLines.length,
          first: sayLines[0] && [sayLines[0].level, sayLines[0].message],
          long: sayLines[1]?.message.length,
          unprintable: sayLines[2]?.message,
          last: sayLines.at(-1)?.message,
        },
      }).toStrictEqual({
        used: "internal.unexpected",
        // The test data they share: A's note, held, and nothing of A's
        // channel or rows.
        theirs: { who: other.userId, mine: [] },
        released: { before: owner.userId, after: owner.userId, mine: ["held"] },
        usedAfter: "internal.unexpected",
        // Nothing written through A's channel.
        after: ["A holding", "release"],
        // One isolate for the build, whoever calls: its module state one.
        counted: [1, 2],
        // Each call's own lines, though B's ran while A's call was open.
        holdLines: ["A before", "A after"],
        sayLines: {
          count: 20,
          first: ["warn", `B said ${other.userId}`],
          long: 2000,
          unprintable: "[unprintable]",
          last: "B said 16",
        },
        said: null,
        // Refused, as the built-ins are frozen: its preview says why.
        forged: "internal.unexpected",
        forgedLines: 0,
        forgedProblems: [
          "TypeError: Cannot assign to read only property 'push' of 'root.%ArrayPrototype%.push'",
        ],
      });
    });

    it("share module state among calls of one kind alone: the live App's, its tests' and its preview's apart, though the code is the same", async () => {
      const owner = await signedInApi(idp, "builder");
      const { id } = await owner.api.apps.create({ name: "Isolation" });
      const app = appIdSchema.parse(id);
      // Its tests run as it is made live, and pass: they find what their
      // own earlier call left.
      await released(
        owner,
        app,
        withFiles(isolationFiles(), {
          "tests/notes.test.ts": rememberingSuite,
        })
      );
      const other = await signedInApi(idp, "builder");
      await owner.api.apps.members.add(app, {
        type: "person",
        id: other.userId,
        role: "builder",
      });
      type Builder = typeof owner;
      const live = async (by: Builder, secret: string): Promise<unknown> => {
        const { result } = await callAppFunction(
          env,
          { userId: by.userId, role: "builder", teams: [], staff: false },
          app,
          JSON.stringify({
            reference: { name: "notes.remember", kind: "query" },
            args: { secret },
          }),
          "workflow"
        );
        return valueOf(result);
      };
      // A draft of its pages alone: the same server code as the release.
      const { revision } = await chatWithDraft(owner, app, pageOf(0));
      const previewed = async (by: Builder, secret: string): Promise<unknown> =>
        outcome(
          await previewCall(
            by,
            app,
            await requestFor({ app, revision }, "notes.remember", { secret })
          )
        );
      expect([
        await live(owner, "A's secret"),
        await live(other, "B's secret"),
        await previewed(owner, "the preview's secret"),
        await previewed(other, "the preview's again"),
        await live(owner, "A's again"),
      ]).toStrictEqual([
        "",
        "A's secret",
        "",
        "the preview's secret",
        "B's secret",
      ]);
    });

    it("run each publish's App tests in an isolate of their own, finding nothing an earlier run left", async () => {
      const owner = await signedInApi(idp, "builder");
      const { id } = await owner.api.apps.create({ name: "Isolation" });
      const app = appIdSchema.parse(id);
      const files = withFiles(isolationFiles(), {
        "tests/count.test.ts": countingSuite,
      });
      await released(owner, app, files);
      // Its pages alone changed: the same server code, its tests run again
      // as it is made live, and pass again.
      await expect(
        released(owner, app, withFiles(files, pageOf(1)))
      ).resolves.toBe(2);
    });

    it("load one isolate for any number of changes to a draft's pages alone, and another once its server code changes", async () => {
      const { on, started } = counting();
      const owner = await signedInApi(idp, "builder");
      const { id } = await owner.api.apps.create({ name: "Isolation" });
      const app = appIdSchema.parse(id);
      await released(owner, app, isolationFiles());
      const by: Pick<Identity, "userId" | "role" | "teams" | "staff"> = {
        userId: owner.userId,
        role: "builder",
        teams: [],
        staff: false,
      };
      // The preview's call and the agent's own, of the build shown now.
      const built = async (origin: "page" | "agent"): Promise<unknown> => {
        let answer: unknown = "page.build_slow";
        await vi.waitFor(
          async () => {
            answer = outcome(
              await callDraftOn(
                on,
                by,
                app,
                JSON.stringify({
                  reference: { name: "notes.build", kind: "query" },
                  args: {},
                }),
                { deadline: Date.now() + 30_000, origin }
              )
            );
            expect(answer).not.toBe("page.build_slow");
          },
          { timeout: 30_000, interval: 100 }
        );
        return answer;
      };
      const { revision, write } = await chatWithDraft(owner, app, pageOf(0));
      let at = revision;
      const answers = [await built("page"), await built("agent")];
      for (let change = 1; change <= 50; change += 1) {
        // oxlint-disable-next-line no-await-in-loop -- one change after the other
        at = await write(pageOf(change), at);
        // oxlint-disable-next-line no-await-in-loop -- see above
        answers.push(await built("page"));
      }
      const pagesOnly = started();
      await write(
        {
          "server/notes.ts":
            isolationFiles("two").files["server/notes.ts"] ?? "",
        },
        at
      );
      const changed = await built("page");
      expect({
        answers: [...new Set(answers)],
        pagesOnly,
        changed,
        started: started(),
      }).toStrictEqual({
        answers: ["one"],
        pagesOnly: 1,
        changed: "two",
        started: 2,
      });
    });
  }
);
