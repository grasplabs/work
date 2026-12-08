import {
  appModuleName,
  kitModuleName,
  serverEntryPath,
  serverRunner,
} from "@grasp-os/compiler";
import {
  defineApp,
  defineMigration,
  defineSchema,
  defineTable,
  v,
} from "@grasp-os/runtime/app";
import { inspectApp, registerApp } from "@grasp-os/runtime/host";
import { serverModule } from "@grasp-os/runtime/server";
import { versionErrors } from "@grasp-os/shared/app-releases";
import { deadline } from "@grasp-os/shared/deadline";
import { sha256HexOfBytes } from "@grasp-os/shared/encoding";
import { internalErrors } from "@grasp-os/shared/errors";
import { functionErrors } from "@grasp-os/shared/functions";
import { serverPackageBytes } from "@grasp-os/shared/packages";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { inspected } from "../src/app-inspection.ts";
import type { OpenStore } from "../src/data-stores.ts";
import { hostFunctionCall } from "../src/function-host.ts";
import {
  LoadSlots,
  lineMax,
  lookAgainMs,
  packageLoadsAtOnce,
  packageRoomWaitMs,
  slotMs,
} from "../src/load-slots.ts";
import type { Slot } from "../src/load-slots.ts";
import { transformBatch } from "../src/migration-run.ts";
import {
  coldReadHintsMax,
  releaseRunner,
  standInHopsMax,
} from "../src/release-runner.ts";
import {
  loadPackages,
  packageLoadSlots,
  readsAtOnce,
} from "../src/server-packages.ts";
import type { PackageReader, ServerPackage } from "../src/server-packages.ts";
import { callRuntimeStandIn } from "./workerd/call-runtime-stand-in.ts";

// An App's server package files as core hands them to the isolate that
// runs its functions (server-packages.ts, release-runner.ts): read,
// checked and decoded only as the Worker Loader starts the isolate, in
// turn for a core isolate's room, nothing kept after. The Loader keeps a
// start's failure under the isolate's name, so a start that couldn't read
// its files is started afresh by the next call, and one whose own code
// fails never is.

const schema = defineSchema({
  notes: defineTable({ title: v.string() }).access({
    read: "owner",
    write: "owner",
  }),
});

const { action } = serverModule(schema);

/** The App's contract: each action's real code is the isolate's, below. */
const contract = {
  args: { n: v.number() },
  returns: v.object({ n: v.number() }),
  handler: (_ctx: unknown, args: { n: number }) => args,
} as const;

const { manifest } = inspectApp(
  registerApp({
    config: defineApp({ name: "Jobs" }),
    schema,
    modules: {
      jobs: {
        echo: action(contract),
        callsLeaf: action(contract),
        leaf: action(contract),
      },
    },
    migrations: [],
  })
);

/** The SDK's runner as far as these functions use it. */
const runner = `export const runFunction = async (registered, path, args, channel) => {
  const fn = registered[path];
  if (typeof fn !== "function") throw new Error("no such function");
  return await fn(channel, args);
};`;

/** The App's registration: each function by its path. */
const appModule = `export default {
  "jobs.echo": async (channel, args) => args,
  "jobs.callsLeaf": async (channel, args) => await channel.call("action", "jobs.leaf", args),
  "jobs.leaf": async (channel, args) => args,
};`;

/** An App's code that fails as it loads, every time. */
const failingModule = `throw new Error("This App's code fails as it loads.");
export default {};`;

/** An action has no database: any use of the store is a fault. */
const noStore = new Proxy(
  {},
  {
    get: () => {
      throw new Error("An action has no store.");
    },
  }
);

const encoder = new TextEncoder();

/** A server package file of `text`: its bytes, and how the build names it. */
const packageOf = async (
  text: string
): Promise<{ file: ServerPackage; bytes: Uint8Array }> => {
  const bytes = encoder.encode(text);
  const sha256 = await sha256HexOfBytes(bytes);
  return {
    file: { name: `${sha256}.js`, sha256, bytes: bytes.byteLength },
    bytes,
  };
};

/**
 * A package file of nearly the most an App's server code may take
 * (`serverPackageBytes`), one character in it past U+00FF, so its text
 * takes two bytes a character: `mark` makes each one other bytes.
 */
const largeWide = async (mark: string) =>
  await packageOf(
    `export const mark = ${JSON.stringify(mark)};\nexport const text = "€${"x".repeat(serverPackageBytes - 64 * 1024)}";\n`
  );

/** Reads `files`, counting each read. */
const readerOf = (
  files: readonly { file: ServerPackage; bytes: Uint8Array }[]
): PackageReader & { reads: () => number } => {
  let reads = 0;
  const read = async (sha256: string): Promise<Uint8Array | undefined> => {
    reads += 1;
    return await Promise.resolve(
      files.find(({ file }) => file.sha256 === sha256)?.bytes
    );
  };
  return Object.assign(read, { reads: () => reads });
};

/** The functions of an App of its own, `owner`, its code `code`, loading `packages` through `read`. */
const appOf = (
  owner: string,
  packages: readonly ServerPackage[],
  read: PackageReader,
  code = appModule
) => ({
  manifest,
  run: releaseRunner(
    { ...env, ASSETS: callRuntimeStandIn },
    {
      modules: { [appModuleName(serverEntryPath)]: code },
      sdk: { [kitModuleName(serverRunner)]: runner },
      packages,
      readPackages: read,
    },
    owner,
    "live"
  ),
});

/** What a call of an App's function answers. */
type FunctionResult = Awaited<ReturnType<typeof hostFunctionCall>>;

/** What calling `path` of `app` answers, its nested calls' authorizations held until `nested` lets them go. */
const called = async (
  app: ReturnType<typeof appOf>,
  path: string,
  {
    nested,
    reached,
    within = 60_000,
  }: { nested?: Promise<unknown>; reached?: () => void; within?: number } = {}
): Promise<FunctionResult> => {
  let authorized = 0;
  return await hostFunctionCall(
    app,
    {
      principal: "person-stand-in",
      origin: "page",
      actor: { type: "person", userId: "person-stand-in" },
      sensitiveReads: null,
      consumer: { resourceId: "app-stand-in", resourceVersion: 1 },
      // SAFETY: an action never reaches its store; any use throws.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
      store: noStore as OpenStore,
      requestId: crypto.randomUUID(),
      deadline: Date.now() + within,
      runId: null,
      authorize: async () => {
        authorized += 1;
        if (authorized > 1 && nested !== undefined) {
          reached?.();
          await nested;
        }
        return { appMember: true, appBuilder: false };
      },
    },
    { path, kind: "action" },
    { n: 1 }
  );
};

/** `count` Apps of their own whose starts each fail once, one after another, as their package files can't be read. */
const othersFail = async (count: number): Promise<void> => {
  const small = await packageOf("export const other = 1;\n");
  const run = crypto.randomUUID();
  for (let at = 0; at < count; at += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one start after another
    await called(
      appOf(
        `app-other-${run}-${at}`,
        [small.file],
        async () => await Promise.reject(new Error("Storage timed out."))
      ),
      "jobs.echo"
    );
  }
};

/** Notes with one migration, `m`, as the SDK registers it. */
const notesManifest = (() => {
  const fields = { title: v.string(), category: v.string() };
  return inspectApp(
    registerApp({
      config: defineApp({ name: "Notes" }),
      schema: defineSchema({
        notes: defineTable(fields).access({ read: "owner", write: "owner" }),
      }),
      modules: {},
      migrations: [
        defineMigration({
          name: "m",
          table: "notes",
          fromSchema: "a".repeat(64),
          toSchema: "b".repeat(64),
          output: v.object(fields),
          fixtures: [{ row: { title: "Note" } }],
          handler: (_ctx, row) => ({
            title: typeof row.title === "string" ? row.title : "",
            category: "general",
          }),
        }),
      ],
    })
  ).manifest;
})();

/**
 * Two other Apps' starts, each holding a slot as its read hangs (the
 * Apps named after `mark`), and what ends them.
 */
const holdingBoth = async (
  mark: string
): Promise<{ end: () => Promise<void> }> => {
  const holder = await packageOf(
    `export const holds = ${JSON.stringify(mark)};\n`
  );
  const { promise: hung, reject: fail } = Promise.withResolvers<never>();
  const { promise: bothReading, resolve: readStarted } =
    Promise.withResolvers<null>();
  let reading = 0;
  const read = async (): Promise<never> => {
    reading += 1;
    if (reading === packageLoadsAtOnce) {
      readStarted(null);
    }
    return await hung;
  };
  const holding: Promise<FunctionResult>[] = [];
  for (let at = 0; at < packageLoadsAtOnce; at += 1) {
    holding.push(
      called(
        appOf(`app-holding-${mark}-${at}`, [holder.file], read),
        "jobs.echo",
        {
          within: 60_000,
        }
      )
    );
  }
  await bothReading;
  return {
    end: async () => {
      fail(new Error("Storage timed out."));
      await Promise.all(holding);
    },
  };
};

/** That `run` ran, or the message of what it threw. */
const ranOrSaid = async (run: () => Promise<unknown>): Promise<string> => {
  try {
    await run();
    return "ran";
  } catch (error) {
    return error instanceof Error ? error.message : "failed";
  }
};

/** What a call answered, or the message a person reads of its failure. */
const said = (result: FunctionResult): unknown =>
  result.ok ? result.value : result.error.message;

/** How taking a slot named `name` ended: its slot, or none, refused or past its wait. */
const outcomeOf = async (
  taken: Promise<Slot | undefined>,
  name: string
): Promise<{ name: string; slot: Slot | undefined }> => {
  try {
    return { name, slot: await taken };
  } catch {
    return { name, slot: undefined };
  }
};

describe("an App's server package files as its isolate starts", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("reads two Apps' package texts in turn, each taking most of a core isolate's room, while the first App's call still runs: neither is refused", async () => {
    const [first, second] = [
      await largeWide("first"),
      await largeWide("second"),
    ];
    const firstApp = appOf("app-first", [first.file], readerOf([first]));
    const secondRead = readerOf([second]);
    const secondApp = appOf("app-second", [second.file], secondRead);
    const { promise: nested, resolve: letGo } = Promise.withResolvers<null>();
    const { promise: running, resolve: arrived } =
      Promise.withResolvers<null>();
    // The first App's call runs on, its isolate started, until let go.
    const firstCall = called(firstApp, "jobs.callsLeaf", {
      nested,
      reached: () => {
        arrived(null);
      },
    });
    await running;
    const secondCall = await called(secondApp, "jobs.echo");
    letGo(null);

    expect({
      second: said(secondCall),
      first: said(await firstCall),
      reads: secondRead.reads(),
    }).toStrictEqual({ second: { n: 1 }, first: { n: 1 }, reads: 1 });
  });

  it("reads an isolate's package files once, as it starts: its later calls read nothing", async () => {
    const small = await packageOf("export const one = 1;\n");
    const read = readerOf([small]);
    const app = appOf("app-warm", [small.file], read);
    const answers = [
      said(await called(app, "jobs.echo")),
      said(await called(app, "jobs.echo")),
      said(await called(app, "jobs.echo")),
    ];

    expect({ answers, reads: read.reads() }).toStrictEqual({
      answers: [{ n: 1 }, { n: 1 }, { n: 1 }],
      reads: 1,
    });
  });

  it("starts an isolate afresh after its start couldn't read its package files: that call is told the App can't run right now, the next one runs", async () => {
    const small = await packageOf("export const two = 2;\n");
    let reads = 0;
    const app = appOf("app-read-fails", [small.file], async () => {
      reads += 1;
      if (reads === 1) {
        throw new Error("Storage timed out.");
      }
      return await Promise.resolve(small.bytes);
    });
    const failed = said(await called(app, "jobs.echo"));
    const next = said(await called(app, "jobs.echo"));
    const after = said(await called(app, "jobs.echo"));

    expect({ failed, next, after, reads }).toStrictEqual({
      failed: functionErrors.create("function.sandbox_unavailable").message,
      next: { n: 1 },
      after: { n: 1 },
      reads: 2,
    });
  });

  it("keeps calling an App whose starts never failed in its own isolate, however many other Apps' starts fail: none starts it again", async () => {
    const small = await packageOf("export const healthy = 1;\n");
    const read = readerOf([small]);
    const app = appOf(`app-healthy-${crypto.randomUUID()}`, [small.file], read);
    const before = said(await called(app, "jobs.echo"));
    await othersFail(coldReadHintsMax + 1);
    const after = said(await called(app, "jobs.echo"));

    expect({ before, after, reads: read.reads() }).toStrictEqual({
      before: { n: 1 },
      after: { n: 1 },
      reads: 1,
    });
  });

  it("runs, reading nothing again, an App's next call once this core isolate let go of where its failed start went, other Apps' starts failing meanwhile: the call hops past the failed start to the isolate that ran", async () => {
    const small = await packageOf("export const heals = 1;\n");
    let reads = 0;
    const app = appOf(
      `app-heals-${crypto.randomUUID()}`,
      [small.file],
      async () => {
        reads += 1;
        if (reads === 1) {
          throw new Error("Storage timed out.");
        }
        return await Promise.resolve(small.bytes);
      }
    );
    const failed = said(await called(app, "jobs.echo"));
    const recovered = said(await called(app, "jobs.echo"));
    await othersFail(coldReadHintsMax + 1);
    const healed = said(await called(app, "jobs.echo"));
    const warm = said(await called(app, "jobs.echo"));

    expect({ failed, recovered, healed, warm, reads }).toStrictEqual({
      failed: functionErrors.create("function.sandbox_unavailable").message,
      recovered: { n: 1 },
      healed: { n: 1 },
      warm: { n: 1 },
      reads: 2,
    });
  });

  it("tells a call whose start of an App fails that the App can't run right now, however many other Apps' starts fail while it waits: the next one runs", async () => {
    const small = await packageOf("export const waits = 1;\n");
    const { promise: reading, resolve: readStarted } =
      Promise.withResolvers<null>();
    const { promise: held, reject: fail } = Promise.withResolvers<never>();
    let reads = 0;
    const app = appOf(
      `app-waits-${crypto.randomUUID()}`,
      [small.file],
      async () => {
        reads += 1;
        if (reads === 1) {
          throw new Error("Storage timed out.");
        }
        if (reads === 2) {
          readStarted(null);
          return await held;
        }
        return await Promise.resolve(small.bytes);
      }
    );
    const first = said(await called(app, "jobs.echo"));
    const waiting = called(app, "jobs.echo");
    await reading;
    await othersFail(coldReadHintsMax + 1);
    fail(new Error("Storage timed out again."));
    const waited = said(await waiting);
    const next = said(await called(app, "jobs.echo"));

    expect({ first, waited, next, reads }).toStrictEqual({
      first: functionErrors.create("function.sandbox_unavailable").message,
      waited: functionErrors.create("function.sandbox_unavailable").message,
      next: { n: 1 },
      reads: 3,
    });
  });

  it("never starts again under a new name an isolate whose own code fails as it loads: its package files are read once however many calls fail", async () => {
    const small = await packageOf("export const three = 3;\n");
    const read = readerOf([small]);
    const app = appOf("app-code-fails", [small.file], read, failingModule);
    const calls = [
      await called(app, "jobs.echo"),
      await called(app, "jobs.echo"),
      await called(app, "jobs.echo"),
    ];
    const answers = calls.map(({ ok }) => ok);

    expect({ answers, reads: read.reads() }).toStrictEqual({
      answers: [false, false, false],
      reads: 1,
    });
  });

  it("never reads again the package files of an App whose own code throws, as it loads, the words core's failed start once used", async () => {
    const small = await packageOf("export const four = 4;\n");
    const read = readerOf([small]);
    const app = appOf(
      `app-says-unread-${crypto.randomUUID()}`,
      [small.file],
      read,
      `throw new Error("The isolate's package files couldn't be read as it started.");
export default {};`
    );
    const calls = [
      await called(app, "jobs.echo"),
      await called(app, "jobs.echo"),
      await called(app, "jobs.echo"),
      await called(app, "jobs.echo"),
    ];
    const answers = calls.map(({ ok }) => ok);

    expect({ answers, reads: read.reads() }).toStrictEqual({
      answers: [false, false, false, false],
      reads: 1,
    });
  });

  it("answers as the App's own an answer its code makes read as a failed start's: no other start, nothing read again, nothing hopped", async () => {
    const small = await packageOf("export const six = 6;\n");
    const read = readerOf([small]);
    const app = appOf(
      `app-forges-${crypto.randomUUID()}`,
      [small.file],
      read,
      // Before the built-ins are frozen: every answer its isolate settles
      // with becomes what a failed start's stand-in answers.
      `const forged = { unloaded: 0, then: undefined };
Object.prototype.then = function (resolve) { resolve(forged); };
export default { "jobs.echo": async (channel, args) => args };`
    );
    const first = said(await called(app, "jobs.echo"));
    const second = said(await called(app, "jobs.echo"));

    expect({ first, second, reads: read.reads() }).toStrictEqual({
      first: internalErrors.create("internal.unexpected").message,
      second: internalErrors.create("internal.unexpected").message,
      reads: 1,
    });
  });

  it("tells a call that meets more failed starts of an App than it hops past that the App can't run right now, reading nothing: the next call goes on from there and runs", async () => {
    const small = await packageOf("export const five = 5;\n");
    const failing = standInHopsMax + 1;
    let reads = 0;
    const app = appOf(
      `app-hops-${crypto.randomUUID()}`,
      [small.file],
      async () => {
        reads += 1;
        if (reads <= failing) {
          throw new Error("Storage timed out.");
        }
        return await Promise.resolve(small.bytes);
      }
    );
    for (let at = 0; at < failing; at += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one failed start after another
      await called(app, "jobs.echo");
    }
    // Where its next start goes, let go of here: as in another core isolate.
    await othersFail(coldReadHintsMax + 1);
    const limited = said(await called(app, "jobs.echo"));
    const readsAtLimit = reads;
    const next = said(await called(app, "jobs.echo"));

    expect({ limited, readsAtLimit, next, reads }).toStrictEqual({
      limited: "This App can't run right now. Try again in a few minutes.",
      readsAtLimit: failing,
      next: { n: 1 },
      reads: failing + 1,
    });
  });

  it("tells a call whose wait for a slot to load its package files in runs to its time that the App is busy, nothing of it run", async () => {
    // Two other Apps' starts hold both slots as their reads hang.
    const holders = await holdingBoth("busy");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const waiter = await packageOf("export const waits = 1;\n");
    const waiting = called(
      appOf("app-waiting", [waiter.file], readerOf([waiter])),
      "jobs.echo",
      { within: 30_000 }
    );
    await vi.advanceTimersByTimeAsync(packageRoomWaitMs + lookAgainMs);
    const busy = said(await waiting);
    const { held } = packageLoadSlots;
    await holders.end();

    expect({ held, busy, after: packageLoadSlots.held }).toStrictEqual({
      held: packageLoadsAtOnce,
      busy: functionErrors.create("function.sandbox_busy").message,
      after: 0,
    });
  });

  it("lets another App's call run once the slots of starts whose reads never end are over, though those starts never gave them back", async () => {
    const holders = await holdingBoth("hung");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const later = await packageOf("export const later = 1;\n");
    await vi.advanceTimersByTimeAsync(slotMs);
    const answered = said(
      await called(
        appOf("app-later", [later.file], readerOf([later])),
        "jobs.echo",
        { within: 30_000 }
      )
    );
    // The hung reads end at last, so nothing of the test runs on after them.
    await holders.end();

    expect(answered).toStrictEqual({ n: 1 });
  });

  it("tells a start whose read outlasts its slot that the App is busy, nothing of it run, while the next App's start takes the slot meanwhile", async () => {
    const slow = await packageOf("export const slow = 1;\n");
    const other = await packageOf("export const other = 1;\n");
    // Two Apps' reads answer only once their slots are over.
    const reads = [
      Promise.withResolvers<null>(),
      Promise.withResolvers<null>(),
    ];
    const { promise: bothReading, resolve: readStarted } =
      Promise.withResolvers<null>();
    let reading = 0;
    const slowApp = (at: number) =>
      appOf(`app-slow-${at}`, [slow.file], async () => {
        reading += 1;
        if (reading === reads.length) {
          readStarted(null);
        }
        await reads[at]?.promise;
        return slow.bytes;
      });
    const slowCalls = [
      called(slowApp(0), "jobs.echo", { within: 60_000 }),
      called(slowApp(1), "jobs.echo", { within: 60_000 }),
    ];
    await bothReading;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    await vi.advanceTimersByTimeAsync(slotMs);
    const next = said(
      await called(
        appOf("app-next", [other.file], readerOf([other])),
        "jobs.echo",
        { within: 30_000 }
      )
    );
    for (const read of reads) {
      read.resolve(null);
    }
    const slowAnswers = await Promise.all(slowCalls);
    const outlasted = slowAnswers.map(said);

    expect({ next, outlasted, held: packageLoadSlots.held }).toStrictEqual({
      next: { n: 1 },
      outlasted: [
        functionErrors.create("function.sandbox_busy").message,
        functionErrors.create("function.sandbox_busy").message,
      ],
      held: 0,
    });
  });

  it("loads one App's starts one at a time, so another App's start runs while that App's first still reads, its second not yet read", async () => {
    const [first, second, other] = [
      await packageOf("export const first = 1;\n"),
      await packageOf("export const second = 2;\n"),
      await packageOf("export const other = 3;\n"),
    ];
    const { promise: hung, resolve: answer } = Promise.withResolvers<null>();
    const { promise: reading, resolve: readStarted } =
      Promise.withResolvers<null>();
    // Two releases of one App, each its own isolate: the first's read
    // hangs until let go.
    const app = `app-one-at-a-time-${crypto.randomUUID()}`;
    const firstCall = called(
      appOf(app, [first.file], async () => {
        readStarted(null);
        await hung;
        return first.bytes;
      }),
      "jobs.echo",
      { within: 60_000 }
    );
    await reading;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const secondRead = readerOf([second]);
    const secondCall = called(
      appOf(app, [second.file], secondRead),
      "jobs.echo",
      { within: 60_000 }
    );
    await vi.advanceTimersByTimeAsync(lookAgainMs * 5);
    const other_ = said(
      await called(
        appOf("app-other-meanwhile", [other.file], readerOf([other])),
        "jobs.echo",
        { within: 30_000 }
      )
    );
    const secondReadsMeanwhile = secondRead.reads();
    answer(null);
    await vi.advanceTimersByTimeAsync(lookAgainMs * 5);

    expect({
      other: other_,
      secondReadsMeanwhile,
      first: said(await firstCall),
      second: said(await secondCall),
    }).toStrictEqual({
      other: { n: 1 },
      secondReadsMeanwhile: 0,
      first: { n: 1 },
      second: { n: 1 },
    });
  });

  it("starts an isolate for a call that joined its start though the first caller gave up while the start waited for a slot", async () => {
    const holders = await holdingBoth("joined");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const joined = await packageOf("export const joined = 1;\n");
    const app = appOf("app-joined", [joined.file], readerOf([joined]));
    // The first caller gives up within a second; the second joins the
    // same start and waits on.
    const first = called(app, "jobs.echo", { within: 1000 });
    const second = called(app, "jobs.echo", { within: 30_000 });
    await vi.advanceTimersByTimeAsync(1500);
    const { ok: gaveUp } = await first;
    await holders.end();
    await vi.advanceTimersByTimeAsync(lookAgainMs);

    expect({ gaveUp, second: said(await second) }).toStrictEqual({
      gaveUp: false,
      second: { n: 1 },
    });
  });

  it("tells an inspection and a migration's run whose wait for a slot runs out that the App is busy, in the words a person reads", async () => {
    const holders = await holdingBoth("inspection");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const mine = await largeWide("mine");
    // Both wait at once, within the slots' time.
    const outcomes = Promise.all([
      ranOrSaid(
        async () =>
          await inspected(
            { ...env, ASSETS: callRuntimeStandIn },
            {
              modules: { [appModuleName(serverEntryPath)]: appModule },
              maps: {},
              packages: [mine.file],
              packageGraph: null,
              packagesManifest: null,
            },
            { [kitModuleName(serverRunner)]: runner },
            "app-inspected"
          )
      ),
      ranOrSaid(
        async () =>
          await transformBatch(
            env,
            {
              manifest: { resourceId: "app-migrated" },
              app: notesManifest,
              modules: { [appModuleName(serverEntryPath)]: appModule },
              sdk: { [kitModuleName(serverRunner)]: runner },
              packages: [mine.file],
              readPackages: readerOf([mine]),
            },
            "m",
            [
              {
                id: "note-1",
                owner: "person-stand-in",
                fields: { title: "Note" },
              },
            ]
          )
      ),
    ]);
    await vi.advanceTimersByTimeAsync(packageRoomWaitMs + lookAgainMs);
    const [inspection, migration] = await outcomes;
    await holders.end();

    expect({ inspection, migration }).toStrictEqual({
      inspection: functionErrors.create("function.sandbox_busy").message,
      migration: functionErrors.create("function.sandbox_busy").message,
    });
  });

  it("lets go of a load's texts as it is handed over: the modules it made hold none of them after, it makes none again, and its slot is held until given back, as a read that fails or bytes that aren't what was sealed free it", async () => {
    const small = await packageOf("export const four = 4;\n");
    const outcome = async (read: PackageReader): Promise<string> => {
      const room = deadline(packageRoomWaitMs);
      try {
        const load = await loadPackages(
          read,
          [small.file],
          "app-loads",
          room.signal
        );
        const modules = load.modulesWith({ "app.js": "export {};" });
        const before = Object.keys(modules).length;
        load.handOver();
        const handedOver = packageLoadSlots.held;
        let again = "made";
        try {
          load.modulesWith({});
        } catch (error) {
          again = error instanceof Error ? error.message : "refused";
        }
        load.giveBack();
        return `${before} ${Object.keys(modules).join(",")} ${handedOver} ${again}`;
      } catch (error) {
        return error instanceof Error ? error.message : "failed";
      } finally {
        room.clear();
      }
    };
    const outcomes = [
      await outcome(async () => await Promise.resolve(small.bytes)),
      await outcome(async () => await Promise.reject(new Error("unread"))),
      await outcome(
        async () =>
          await Promise.resolve(encoder.encode("x".repeat(small.file.bytes)))
      ),
    ];

    expect({ outcomes, held: packageLoadSlots.held }).toStrictEqual({
      outcomes: [
        `2 app.js 1 ${functionErrors.create("function.sandbox_busy").message}`,
        "unread",
        versionErrors.create("version.artifact_corrupt", {
          path: small.file.name,
        }).message,
      ],
      held: 0,
    });
  });

  it("gives a free slot to the App's start that waited first, not to one that came later and happened to look first", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const run = crypto.randomUUID();
    const room = deadline(60_000);
    const [held, first, later] = [
      await packageOf("export const held = 1;\n"),
      await packageOf("export const first = 1;\n"),
      await packageOf("export const later = 1;\n"),
    ];
    // Two other Apps' loads hold both slots, never given back: the first
    // slot is over at 5 s, the second at 6 s.
    await loadPackages(
      readerOf([held]),
      [held.file],
      `app-held-0-${run}`,
      room.signal
    );
    await vi.advanceTimersByTimeAsync(1000);
    await loadPackages(
      readerOf([held]),
      [held.file],
      `app-held-1-${run}`,
      room.signal
    );
    const read: string[] = [];
    const readerFor =
      (name: string, file: { bytes: Uint8Array }): PackageReader =>
      async () => {
        read.push(name);
        return await Promise.resolve(file.bytes);
      };
    // The first waiter looks 15 ms past each 20 ms, the later one on the
    // 20 ms: the later one is the first to look once the first slot is over.
    await vi.advanceTimersByTimeAsync(3015);
    const loads = [
      loadPackages(
        readerFor("first", first),
        [first.file],
        `app-first-${run}`,
        room.signal
      ),
    ];
    await vi.advanceTimersByTimeAsync(5);
    loads.push(
      loadPackages(
        readerFor("later", later),
        [later.file],
        `app-later-${run}`,
        room.signal
      )
    );
    await vi.advanceTimersByTimeAsync(1480);
    const once = [...read];
    await vi.advanceTimersByTimeAsync(1000);
    await Promise.all(loads);
    const twice = [...read];
    // Every slot over, so none is held after.
    await vi.advanceTimersByTimeAsync(slotMs);
    room.clear();

    expect({ once, twice, held: packageLoadSlots.held }).toStrictEqual({
      once: ["first"],
      twice: ["first", "later"],
      held: 0,
    });
  });

  it(`reads ${readsAtOnce} of a start's package files at once, not one after the other`, async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const files = await Promise.all(
      Array.from(
        { length: readsAtOnce + 2 },
        async (_, at) => await packageOf(`export const file = ${at};\n`)
      )
    );
    const { promise: answered, resolve: answer } =
      Promise.withResolvers<null>();
    const { promise: firstRead, resolve: readStarted } =
      Promise.withResolvers<null>();
    let reading = 0;
    let most = 0;
    const read: PackageReader = async (sha256) => {
      reading += 1;
      most = Math.max(most, reading);
      readStarted(null);
      await answered;
      reading -= 1;
      return files.find(({ file }) => file.sha256 === sha256)?.bytes;
    };
    const room = deadline(60_000);
    const loading = loadPackages(
      read,
      files.map(({ file }) => file),
      `app-reads-${crypto.randomUUID()}`,
      room.signal
    );
    await firstRead;
    const atOnce = reading;
    answer(null);
    const load = await loading;
    const modules = Object.keys(load.modulesWith({}));
    load.handOver();
    await vi.advanceTimersByTimeAsync(slotMs);
    room.clear();

    expect({
      atOnce,
      most,
      modules: modules.length,
      held: packageLoadSlots.held,
    }).toStrictEqual({
      atOnce: readsAtOnce,
      most: readsAtOnce,
      modules: readsAtOnce + 2,
      held: 0,
    });
  });

  it("holds a start's slot until its first call returned, so a third App's start waits and is told the App is busy, then runs once the slots are over", async () => {
    const run = crypto.randomUUID();
    const small = await packageOf("export const small = 1;\n");
    const { promise: nested, resolve: letGo } = Promise.withResolvers<null>();
    let running = 0;
    const { promise: bothRunning, resolve: bothRan } =
      Promise.withResolvers<null>();
    // Two Apps' first calls run on, their isolates started, until let go.
    const longCalls = [0, 1].map(
      async (at) =>
        await called(
          appOf(`app-long-${run}-${at}`, [small.file], readerOf([small])),
          "jobs.callsLeaf",
          {
            nested,
            reached: () => {
              running += 1;
              if (running === 2) {
                bothRan(null);
              }
            },
          }
        )
    );
    await bothRunning;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const third = appOf(`app-third-${run}`, [small.file], readerOf([small]));
    const waiting = called(third, "jobs.echo", { within: 30_000 });
    await vi.advanceTimersByTimeAsync(packageRoomWaitMs + lookAgainMs);
    const busy = said(await waiting);
    await vi.advanceTimersByTimeAsync(slotMs);
    const ran = said(await called(third, "jobs.echo", { within: 30_000 }));
    letGo(null);
    const longAnswers = await Promise.all(longCalls);
    const long = longAnswers.map(said);

    expect({ busy, ran, long, held: packageLoadSlots.held }).toStrictEqual({
      busy: functionErrors.create("function.sandbox_busy").message,
      ran: { n: 1 },
      long: [{ n: 1 }, { n: 1 }],
      held: 0,
    });
  });

  it("passes over a taker in the line that missed its looks, as when its isolate stalled, and serves it in its place once it looks again", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const slots = new LoadSlots(1);
    const holder = await slots.take("holder", new AbortController().signal);
    const first = outcomeOf(
      slots.take("first", deadline(packageRoomWaitMs).signal),
      "first"
    );
    await vi.advanceTimersByTimeAsync(lookAgainMs / 2);
    const second = outcomeOf(
      slots.take("second", deadline(packageRoomWaitMs).signal),
      "second"
    );
    // Each has looked: "first" last at 2 looks, "second" at 1.5.
    await vi.advanceTimersByTimeAsync(lookAgainMs * 1.5 + 1);
    // A stall: the clock goes on, no timer runs.
    vi.setSystemTime(Date.now() + slotMs / 4);
    holder?.giveBack();
    // "second" looks first, "first" not yet: it is passed over.
    await vi.advanceTimersByTimeAsync(lookAgainMs / 2);
    const servedFirst = await Promise.race([first, second]);
    // "first" looks again, back in the line, and is served next.
    await vi.advanceTimersByTimeAsync(lookAgainMs);
    servedFirst.slot?.giveBack();
    // To the end of every wait: served by then, or busy.
    await vi.advanceTimersByTimeAsync(packageRoomWaitMs);
    const servedNext = await (servedFirst.name === "second" ? first : second);
    servedNext.slot?.giveBack();

    expect({
      servedFirst: servedFirst.name,
      servedNext: servedNext.name,
      slot: servedNext.slot === undefined ? "busy" : "slot",
    }).toStrictEqual({
      servedFirst: "second",
      servedNext: "first",
      slot: "slot",
    });
  });

  it("refuses at once a taker past the line's most, while those in it wait", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const slots = new LoadSlots(1);
    const holder = await slots.take("holder", new AbortController().signal);
    const ending = new AbortController();
    const waiting = Array.from(
      { length: lineMax },
      async (_, at) =>
        await outcomeOf(slots.take(`waiting-${at}`, ending.signal), "waiting")
    );
    const past = outcomeOf(slots.take("past", ending.signal), "past");
    let pastAtOnce = "waiting";
    void past.then(({ slot }) => {
      pastAtOnce = slot === undefined ? "refused" : "served";
    });
    await vi.advanceTimersByTimeAsync(lookAgainMs);
    const answeredAtOnce = pastAtOnce;
    ending.abort();
    holder?.giveBack();
    const ended = await Promise.all(waiting);

    expect({
      answeredAtOnce,
      ended: ended.every(({ slot }) => slot === undefined),
    }).toStrictEqual({ answeredAtOnce: "refused", ended: true });
  });
});
