import { manifestMethod } from "@grasp-os/runtime/connector";
import type { SyncPageRequest } from "@grasp-os/shared/sync";
import { env, exports } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { nativeConnector } from "../src/bundled-connectors.ts";
import type { NativeConnector } from "../src/bundled-connectors.ts";
import { connectorIsolate } from "../src/connector-isolate.ts";
import { connections } from "../src/db/schema.ts";
import { mcpServer } from "../src/mcp.ts";
import { accessTokenFor } from "../src/tokens.ts";
import { agentFor, callAs, connectWith, outcome } from "./connect.ts";
import type { Call } from "./connect.ts";
import { api, connectionTo, egressProps } from "./connectors-harness.ts";
import { sampleHost } from "./fixtures/sample-connector.ts";

// The release's connectors run in one isolate per person, kept by the
// Worker Loader (connector-isolate.ts), with each call's egress handed in
// per call. The ways that could fail come first: every call starting an
// isolate of its own (a billed Dynamic Worker each); two people's calls
// sharing one; one person's calls of two connectors starting two; a new
// release reaching the warm isolate of the old one; a call reaching
// another call's egress or token; one person's heavy or stuck call
// holding another's; a person's heavy calls together holding more memory
// than an isolate has; data that names a plain object's own keys lost on
// the way. The isolates are counted through a stand-in for the Loader,
// which asks for an isolate's code only when it starts one, and which
// names the isolate each call reached.

/**
 * `env.LOADER`, counting the isolates it starts (it asks for an isolate's
 * code only when it starts one) and naming the isolates calls reached
 * (the names it was asked for: one name, one isolate). A person's isolate
 * may have started before: their sign-in reads their account's addresses
 * there.
 */
const countingStarts = (): {
  loader: WorkerLoader;
  started: () => number;
  reached: () => string | null;
  isolates: () => number;
} => {
  let starts = 0;
  let last: string | null = null;
  const names = new Set<string>();
  return {
    loader: {
      get: (name, getCode) => {
        last = name;
        if (name !== null) {
          names.add(name);
        }
        return env.LOADER.get(name, async () => {
          starts += 1;
          return await getCode();
        });
      },
      load: (code) => {
        starts += 1;
        last = null;
        return env.LOADER.load(code);
      },
    },
    started: () => starts,
    reached: () => last,
    isolates: () => names.size,
  };
};

/** A connection to the sample connector, its own person's. */
type Connection = Awaited<ReturnType<typeof connectionTo>>;

/** `connection`'s call of `action`, through connect with `loader`. */
const callWith = async (
  loader: WorkerLoader,
  connection: Connection,
  action: string,
  input: Call["input"]
) =>
  await callAs(
    agentFor(connection.person.userId),
    { connectionId: connection.id, action, input } satisfies Call,
    {},
    connectWith({ LOADER: loader })
  );

/** `connection`'s read of `mailbox`'s items, through connect with `loader`. */
const readWith = async (
  loader: WorkerLoader,
  connection: Connection,
  mailbox: string
) => await callWith(loader, connection, "items.list", { mailbox });

/** What the sample provider was sent for `mailbox`, by its credential. */
const credentialsFor = (mailbox: string) =>
  api.sent
    .filter(({ path }) => path.includes(encodeURIComponent(mailbox)))
    .map(({ headers }) => headers.authorization);

/** What a probe reports of its attempt. */
const attemptSchema = z.object({
  status: z.number().nullable(),
  error: z.string().nullable(),
});

/** Until the sample provider holds `count` reads (see connectors.test.ts). */
const readsHeld = async (count: number, signal: AbortSignal): Promise<void> => {
  while (api.held.length < count) {
    signal.throwIfAborted();
    // oxlint-disable-next-line no-await-in-loop -- waiting on the calls
    await scheduler.wait(5);
  }
};

/** The manifest the sample connector answers in `owner`'s isolate of `connectors`. */
const manifestFrom = async (
  loader: WorkerLoader,
  connectors: readonly NativeConnector[],
  owner: string
): Promise<unknown> => {
  const [connector] = connectors;
  if (connector === undefined) {
    throw new Error("No connector to call");
  }
  const serve = connectorIsolate(loader, connectors, {
    connector,
    owner,
    heavy: false,
    timeoutMs: 30_000,
  });
  const egress = exports.ConnectorEgress({ props: egressProps() });
  return await mcpServer(
    "https://connector.internal/mcp",
    async (request) => await serve(request, egress)
  ).send(manifestMethod, {});
};

/** The release's sample connector, built anew with `note` in its code. */
const sampleBuilt = (note: string): NativeConnector => {
  const sample = nativeConnector("sample");
  if (sample === undefined) {
    throw new Error("The tests' release has no sample connector");
  }
  return { ...sample, code: `${sample.code}\n// ${note}\n` };
};

/** Makes `connection` a connection to the connector `server`. */
const serving = async (connection: Connection, server: string) => {
  await drizzle(env.DB)
    .update(connections)
    .set({ server })
    .where(eq(connections.id, connection.id));
};

/** A read of `connection`'s sample-sync file feed, through connect with `loader`. */
const syncPageWith = async (loader: WorkerLoader, connection: Connection) => {
  const request: SyncPageRequest = {
    connectionId: connection.id,
    feed: "files",
    place: "own",
    cursor: null,
  };
  return await connectWith({ LOADER: loader }).readSyncPage(request);
};

/** JSON naming the keys a plain object's prototype has, as data. */
const keysText =
  '{"valueOf":"v","constructor":"c","toString":"t","__proto__":"p"}';

/** `value`'s own keys and what each holds, in order. */
const keysOf = (value: unknown): [string, unknown][] =>
  typeof value === "object" && value !== null
    ? Object.entries(Object.getOwnPropertyDescriptors(value)).map(
        ([key, { value: held }]): [string, unknown] => [key, held]
      )
    : [];

/** What a read through connect answered, as data. */
const answerOf = (result: { output: string }): unknown =>
  z.unknown().parse(JSON.parse(result.output));

/** A page of the sample provider's file feed, as JSON text. */
const feedPage = JSON.stringify({ changes: [], next: "2", more: false });

describe("a person's connector isolate", { timeout: 60_000 }, () => {
  it("is one for each person: two people's calls reach two, each call sent with its own token", async () => {
    const counting = countingStarts();
    const [anna, ben] = await Promise.all([
      connectionTo("sample"),
      connectionTo("sample"),
    ]);

    await readWith(counting.loader, anna, "anna@acme.test");
    await readWith(counting.loader, anna, "anna@acme.test");
    const annas = {
      isolates: counting.isolates(),
      isolate: counting.reached(),
    };
    await readWith(counting.loader, ben, "ben@acme.test");

    const tokens = await Promise.all(
      [anna, ben].map(async ({ id }) => await accessTokenFor(env, id))
    );
    expect({
      afterAnna: annas.isolates,
      afterBen: counting.isolates(),
      apart: annas.isolate !== counting.reached(),
      anna: credentialsFor("anna@acme.test"),
      ben: credentialsFor("ben@acme.test"),
    }).toStrictEqual({
      afterAnna: 1,
      afterBen: 2,
      apart: true,
      anna: [`Bearer ${tokens[0]}`, `Bearer ${tokens[0]}`],
      ben: [`Bearer ${tokens[1]}`],
    });
  });

  it("serves one person's calls of two connectors in one isolate", async () => {
    const counting = countingStarts();
    const anna = await connectionTo("sample");

    await readWith(counting.loader, anna, "anna@acme.test");
    const first = counting.reached();
    await serving(anna, "sample-sync");
    const page = await syncPageWith(counting.loader, anna);

    expect({
      cursor: page.cursor,
      isolates: counting.isolates(),
      same: counting.reached() === first,
    }).toStrictEqual({ cursor: "1", isolates: 1, same: true });
  });

  it("is started again for a new release", async () => {
    const { loader, started } = countingStarts();
    const note = crypto.randomUUID();
    const owner = `person:release-${note}`;

    const answers = [
      await manifestFrom(loader, [sampleBuilt(note)], owner),
      await manifestFrom(loader, [sampleBuilt(note)], owner),
    ];
    const unchanged = started();
    answers.push(
      await manifestFrom(loader, [sampleBuilt(`${note} changed`)], owner)
    );

    expect({
      unchanged,
      changed: started(),
      same: answers.every(
        (answer) => JSON.stringify(answer) === JSON.stringify(answers[0])
      ),
    }).toStrictEqual({ unchanged: 1, changed: 2, same: true });
  });

  it("never lets a call reach another call's egress, nor any token", async () => {
    const counting = countingStarts();
    const [anna, ben] = await Promise.all([
      connectionTo("sample"),
      connectionTo("sample"),
    ]);
    const tokens = await Promise.all(
      [anna, ben].map(async ({ id }) => await accessTokenFor(env, id))
    );
    const carry = async (connection: Connection) => {
      const { output } = await callWith(
        counting.loader,
        connection,
        "probe.carry",
        { url: `https://${sampleHost}/v1/probe/ok` }
      );
      return attemptSchema.parse(JSON.parse(output));
    };

    // Anna's call leaves its async context, which held her egress, in her
    // isolate's memory. Ben's isolate never has it; Anna's next call sends
    // its request in it.
    await carry(anna);
    const bens = await carry(ben);
    const annasNext = await carry(anna);
    const { output: seen } = await callWith(
      counting.loader,
      ben,
      "probe.escape",
      {}
    );

    expect(bens).toStrictEqual({ status: null, error: "none carried" });
    // Refused by the runtime: the context, and the egress in it, are the
    // first call's alone.
    expect(annasNext.status).toBeNull();
    expect(annasNext.error).toMatch(/request/u);
    expect(api.sent).toStrictEqual([]);
    for (const token of tokens) {
      expect(seen).not.toContain(token);
    }
  });

  // A call stopped by its CPU or memory limit takes only its own isolate
  // down; Cloudflare stops it, and plain workerd enforces neither limit, so
  // what is shown here is where a person's call runs: never in another
  // person's isolate, which goes on serving meanwhile.
  it("keeps one person's heavy call, stuck in their isolate, from holding another person's call", async ({
    signal,
  }) => {
    const counting = countingStarts();
    const [anna, ben] = await Promise.all([
      connectionTo("sample-sync"),
      connectionTo("sample"),
    ]);

    api.holdingReads = 1;
    const annas = outcome(syncPageWith(counting.loader, anna));
    await readsHeld(1, signal);
    const annasIsolate = counting.reached();
    const bens = await readWith(counting.loader, ben, "ben@acme.test");
    const bensIsolate = counting.reached();
    const [held] = api.held;
    if (held !== undefined) {
      held.body = feedPage;
      held.answer = { status: 200 };
    }

    expect({
      apart: annasIsolate !== bensIsolate,
      ben: answerOf(bens),
      anna: await annas,
    }).toStrictEqual({
      apart: true,
      ben: { items: [{ id: "ben@acme.test/item-1", subject: "Invoice" }] },
      anna: "ok",
    });
  });

  it("runs a person's heavy calls one at a time, so they fit the isolate's memory together", async ({
    signal,
  }) => {
    const counting = countingStarts();
    const [anna, ben] = await Promise.all([
      connectionTo("sample-sync"),
      connectionTo("sample"),
    ]);

    // Two of Anna's sync pages at once: the first waits at the provider.
    api.holdingReads = 2;
    const first = outcome(syncPageWith(counting.loader, anna));
    await readsHeld(1, signal);
    const second = outcome(syncPageWith(counting.loader, anna));
    // Another person's call, from start to end, while the second waits:
    // one the provider doesn't hold.
    await callWith(counting.loader, ben, "probe.fetch", {
      url: `https://${sampleHost}/v1/probe/ok`,
    });
    const heldMeanwhile = api.held.length;
    const [firstRead] = api.held;
    if (firstRead === undefined) {
      throw new Error("The first page's read is held");
    }
    firstRead.body = feedPage;
    firstRead.answer = { status: 200 };
    const firstOutcome = await first;
    // Only now does the second page's read reach the provider.
    await readsHeld(2, signal);
    const [, secondRead] = api.held;
    if (secondRead !== undefined) {
      secondRead.body = feedPage;
      secondRead.answer = { status: 200 };
    }

    expect({
      heldMeanwhile,
      first: firstOutcome,
      second: await second,
    }).toStrictEqual({ heldMeanwhile: 1, first: "ok", second: "ok" });
  });

  it("passes data naming a plain object's prototype's keys through a tool's input and answer", async () => {
    const counting = countingStarts();
    const anna = await connectionTo("sample");
    const input = z.record(z.string(), z.string()).parse(JSON.parse(keysText));

    const { output } = await callAs(
      agentFor(anna.person.userId),
      {
        connectionId: anna.id,
        action: "probe.keys",
        input: { value: input },
        idempotencyKey: `keys:${crypto.randomUUID()}`,
      } satisfies Call,
      {},
      connectWith({ LOADER: counting.loader })
    );

    const echoed = z
      .object({ input: z.unknown(), answer: z.unknown() })
      .parse(JSON.parse(output));
    // `__proto__` is left out by zod's own parse of an object, as it is
    // in any Worker or in Node: not a matter of the isolate.
    const keys = [
      ["valueOf", "v"],
      ["constructor", "c"],
      ["toString", "t"],
    ];
    expect({
      input: keysOf(echoed.input),
      answer: keysOf(echoed.answer),
    }).toStrictEqual({ input: keys, answer: keys });
  });
});
