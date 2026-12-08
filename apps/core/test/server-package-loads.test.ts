import {
  appModuleName,
  kitModuleName,
  serverEntryPath,
  serverRunner,
} from "@grasp-os/compiler";
import { defineApp, defineSchema, defineTable, v } from "@grasp-os/runtime/app";
import { inspectApp, registerApp } from "@grasp-os/runtime/host";
import { serverModule } from "@grasp-os/runtime/server";
import { deadline } from "@grasp-os/shared/deadline";
import { sha256HexOfBytes } from "@grasp-os/shared/encoding";
import { functionErrors } from "@grasp-os/shared/functions";
import {
  serverPackageBytes,
  serverPackageTextCost,
} from "@grasp-os/shared/packages";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { leaseMs, lookAgainMs } from "../src/byte-budget.ts";
import type { OpenStore } from "../src/data-stores.ts";
import { hostFunctionCall } from "../src/function-host.ts";
import { coldReadFailuresMax, releaseRunner } from "../src/release-runner.ts";
import {
  packageRoomWaitMs,
  packageTextBudget,
  withPackageTexts,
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

/** What a call answered, or the message a person reads of its failure. */
const said = (result: FunctionResult): unknown =>
  result.ok ? result.value : result.error.message;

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
    await othersFail(coldReadFailuresMax + 1);
    const after = said(await called(app, "jobs.echo"));

    expect({ before, after, reads: read.reads() }).toStrictEqual({
      before: { n: 1 },
      after: { n: 1 },
      reads: 1,
    });
  });

  it("starts afresh in its own next call an App whose failed start was let go of as other Apps' starts failed: that call runs, and the one after it is warm", async () => {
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
    await othersFail(coldReadFailuresMax + 1);
    const healed = said(await called(app, "jobs.echo"));
    const warm = said(await called(app, "jobs.echo"));

    expect({ failed, recovered, healed, warm, reads }).toStrictEqual({
      failed: functionErrors.create("function.sandbox_unavailable").message,
      recovered: { n: 1 },
      healed: { n: 1 },
      warm: { n: 1 },
      reads: 3,
    });
  });

  it("keeps an App's failed start while a call waits on its next one, however many other Apps' starts fail meanwhile: that call is told the App can't run right now, the next one runs", async () => {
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
    await othersFail(coldReadFailuresMax + 1);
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

  it("tells a call whose wait for room to read its package files runs to its time that the App is busy, nothing of it run", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    // Another App's start holds the most room one may as its read hangs.
    const { promise: hung, reject: fail } = Promise.withResolvers<never>();
    const { promise: reading, resolve: readStarted } =
      Promise.withResolvers<null>();
    const holder = await largeWide("holder");
    const holding = called(
      appOf("app-holding", [holder.file], async () => {
        readStarted(null);
        return await hung;
      }),
      "jobs.echo"
    );
    await reading;
    const heldFree = packageTextBudget.free;
    const waiter = await packageOf(
      `export const text = "${"y".repeat(serverPackageBytes / 2)}";\n`
    );
    const waiting = called(
      appOf("app-waiting", [waiter.file], readerOf([waiter])),
      "jobs.echo",
      { within: 30_000 }
    );
    await vi.advanceTimersByTimeAsync(packageRoomWaitMs + lookAgainMs);
    const busy = said(await waiting);
    fail(new Error("Storage timed out."));
    await holding;

    expect({ heldFree, busy, free: packageTextBudget.free }).toStrictEqual({
      heldFree:
        packageTextBudget.capacity - serverPackageTextCost * holder.file.bytes,
      busy: functionErrors.create("function.sandbox_busy").message,
      free: packageTextBudget.capacity,
    });
  });

  it("lets another App's call run once the lease of a start whose read never ends is over, though that start never gave its room back", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    // A start whose read hangs for good, as one whose request ended does:
    // it never gives its room back.
    const { promise: reading, resolve: readStarted } =
      Promise.withResolvers<null>();
    const { promise: hung, reject: endHung } = Promise.withResolvers<never>();
    const holder = await largeWide("hung");
    const holding = called(
      appOf("app-hung", [holder.file], async () => {
        readStarted(null);
        return await hung;
      }),
      "jobs.echo",
      { within: 60_000 }
    );
    await reading;
    const later = await largeWide("later");
    await vi.advanceTimersByTimeAsync(leaseMs);
    const answered = said(
      await called(
        appOf("app-later", [later.file], readerOf([later])),
        "jobs.echo",
        { within: 30_000 }
      )
    );
    // The hung read ends at last, so nothing of the test runs on after it.
    endHung(new Error("Storage timed out."));
    await holding;

    expect(answered).toStrictEqual({ n: 1 });
  });

  it("starts an isolate for a call that joined its start though the first caller gave up while the start waited for room", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    // Another App's start holds the most room one may as its read hangs.
    const { promise: hung, reject: fail } = Promise.withResolvers<never>();
    const { promise: reading, resolve: readStarted } =
      Promise.withResolvers<null>();
    const holder = await largeWide("holder of room");
    const holding = called(
      appOf("app-holding-room", [holder.file], async () => {
        readStarted(null);
        return await hung;
      }),
      "jobs.echo"
    );
    await reading;
    const joined = await largeWide("joined");
    const app = appOf("app-joined", [joined.file], readerOf([joined]));
    // The first caller gives up within two seconds; the second joins the
    // same start and waits on.
    const first = called(app, "jobs.echo", { within: 2000 });
    const second = called(app, "jobs.echo", { within: 30_000 });
    await vi.advanceTimersByTimeAsync(2500);
    const { ok: gaveUp } = await first;
    fail(new Error("Storage timed out."));
    await holding;
    await vi.advanceTimersByTimeAsync(lookAgainMs);

    expect({ gaveUp, second: said(await second) }).toStrictEqual({
      gaveUp: false,
      second: { n: 1 },
    });
  });

  it("gives back the room of a read that fails, of bytes that aren't what was sealed and of a use that fails: the whole room is free after each", async () => {
    const small = await packageOf("export const four = 4;\n");
    const outcome = async (
      read: PackageReader,
      use: () => Promise<unknown> = async () => {
        await Promise.resolve();
      }
    ): Promise<string> => {
      const room = deadline(packageRoomWaitMs);
      try {
        await withPackageTexts(read, [small.file], use, room.signal);
        return "used";
      } catch (error) {
        return error instanceof Error ? error.message : "failed";
      } finally {
        room.clear();
      }
    };
    const outcomes = [
      await outcome(async () => await Promise.reject(new Error("unread"))),
      await outcome(
        async () =>
          await Promise.resolve(encoder.encode("x".repeat(small.file.bytes)))
      ),
      await outcome(
        async () => await Promise.resolve(small.bytes),
        async () => await Promise.reject(new Error("unsent"))
      ),
    ];

    expect({
      outcomes: outcomes.map((text) => text.slice(0, 6)),
      free: packageTextBudget.free,
    }).toStrictEqual({
      outcomes: ["unread", expect.any(String), "unsent"],
      free: packageTextBudget.capacity,
    });
  });
});
