import { manifestMethod } from "@grasp-os/runtime/connector";
import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { nativeConnector } from "../src/bundled-connectors.ts";
import type { NativeConnector } from "../src/bundled-connectors.ts";
import { connectorIsolate } from "../src/connector-isolate.ts";
import { mcpServer } from "../src/mcp.ts";
import { accessTokenFor } from "../src/tokens.ts";
import { agentFor, callAs, connectWith, outcome } from "./connect.ts";
import type { Call } from "./connect.ts";
import { api, connectionTo, egressProps } from "./connectors-harness.ts";
import { sampleHost } from "./fixtures/sample-connector.ts";

// A native connector runs in one of four isolates kept by the Worker
// Loader for every call of it, every person's (connector-isolate.ts), with
// each call's egress handed in per call. The ways that could fail come first:
// every call starting an isolate of its own (a billed Dynamic Worker
// each); a changed connector build reaching the warm isolate of the old
// one; one person's call reaching another's arguments, answer, egress or
// token; a stuck call holding the others; a call that broke the isolate
// breaking the next one. The isolates are counted through a stand-in for
// the Loader, which asks for an isolate's code only when it starts one.

/**
 * `env.LOADER`, counting the isolates it starts and naming the isolate
 * each call reached last (the name the Loader was asked for).
 */
const countingStarts = (): {
  loader: WorkerLoader;
  started: () => number;
  reached: () => string | null;
} => {
  let starts = 0;
  let last: string | null = null;
  return {
    loader: {
      get: (name, getCode) => {
        last = name;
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

/**
 * Two people whose calls reach the same isolate of the sample connector:
 * of five, at least two share one of its four (their buckets). Each makes
 * a read first, to see which.
 */
const sharingAnIsolate = async (
  counting: ReturnType<typeof countingStarts>
): Promise<[Connection, Connection]> => {
  const byIsolate = new Map<string | null, Connection>();
  for (let index = 0; index < 5; index += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other
    const connection = await connectionTo("sample");
    // oxlint-disable-next-line no-await-in-loop -- to see where it goes
    await readWith(counting.loader, connection, `first-${index}@acme.test`);
    const isolate = counting.reached();
    const earlier = byIsolate.get(isolate);
    if (earlier !== undefined) {
      return [earlier, connection];
    }
    byIsolate.set(isolate, connection);
  }
  throw new Error("Five people's calls reached five isolates");
};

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

/** The manifest `connector` answers in its isolate. */
const manifestFrom = async (
  loader: WorkerLoader,
  connector: NativeConnector
): Promise<unknown> => {
  const serve = connectorIsolate(loader, connector, "connection-1");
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

describe("a native connector's isolate", { timeout: 60_000 }, () => {
  it("is shared by different people's calls: five people's start at most four isolates, each call sent with its own token", async () => {
    const { loader, started } = countingStarts();
    const people = await Promise.all(
      Array.from({ length: 5 }, async () => await connectionTo("sample"))
    );
    const mailboxes = people.map((_, index) => `person-${index}@acme.test`);

    // One after the other, so each could reach the one before's isolate.
    for (const [index, connection] of people.entries()) {
      // oxlint-disable-next-line no-await-in-loop -- one after the other
      await readWith(loader, connection, mailboxes[index] ?? "");
    }

    const tokens = await Promise.all(
      people.map(async ({ id }) => await accessTokenFor(env, id))
    );
    // A connector's calls share its four isolates (their buckets): five
    // people's share at least one, and the Loader may have started some
    // for earlier tests.
    expect(started()).toBeLessThanOrEqual(4);
    expect(mailboxes.map((mailbox) => credentialsFor(mailbox))).toStrictEqual(
      tokens.map((token) => [`Bearer ${token}`])
    );
  });

  it("is started once for a connector build, and again once the build changed", async () => {
    const { loader, started } = countingStarts();
    const note = crypto.randomUUID();
    const built = sampleBuilt(note);
    const changed = sampleBuilt(`${note} changed`);

    const answers = [
      await manifestFrom(loader, built),
      await manifestFrom(loader, built),
    ];
    const unchanged = started();
    answers.push(await manifestFrom(loader, changed));

    expect({
      unchanged,
      changed: started(),
      same: answers.every(
        (answer) => JSON.stringify(answer) === JSON.stringify(answers[0])
      ),
    }).toStrictEqual({ unchanged: 1, changed: 2, same: true });
  });

  it("answers one person's call with nothing of another's held in its isolate at the same time", async ({
    signal,
  }) => {
    const counting = countingStarts();
    const [anna, ben] = await sharingAnIsolate(counting);
    const [annaToken, benToken] = await Promise.all(
      [anna, ben].map(async ({ id }) => await accessTokenFor(env, id))
    );

    // Anna's read waits at the provider, in the isolate, while Ben's
    // runs in it from start to end.
    api.holdingReads = 1;
    const annas = outcome(readWith(counting.loader, anna, "anna@acme.test"));
    await readsHeld(1, signal);
    const bens = await readWith(counting.loader, ben, "ben@acme.test");
    const [held] = api.held;
    if (held !== undefined) {
      held.answer = { status: 503 };
    }

    expect({
      anna: await annas,
      ben: z.unknown().parse(JSON.parse(bens.output)),
      sent: {
        anna: credentialsFor("anna@acme.test"),
        ben: credentialsFor("ben@acme.test"),
      },
    }).toStrictEqual({
      // Her own answer, a 503 to a read: a passing failure.
      anna: "connect.server_unavailable",
      ben: { items: [{ id: "ben@acme.test/item-1", subject: "Invoice" }] },
      sent: { anna: [`Bearer ${annaToken}`], ben: [`Bearer ${benToken}`] },
    });
  });

  it("never lets one person's call reach another's egress, nor its token", async () => {
    const counting = countingStarts();
    const [anna, ben] = await sharingAnIsolate(counting);
    const tokens = await Promise.all(
      [anna, ben].map(async ({ id }) => await accessTokenFor(env, id))
    );
    const probed = `https://${sampleHost}/v1/probe/ok`;
    const carry = async (connection: Connection) => {
      const { output } = await callWith(
        counting.loader,
        connection,
        "probe.carry",
        {
          url: probed,
        }
      );
      return attemptSchema.parse(JSON.parse(output));
    };

    // Anna's call leaves its async context, which held her egress, in the
    // isolate's memory; Ben's sends its request in it.
    await carry(anna);
    const bens = await carry(ben);
    const { output: seen } = await callWith(
      counting.loader,
      ben,
      "probe.escape",
      {}
    );

    // Refused by the runtime: the context, and the egress in it, are the
    // first call's alone.
    expect(bens.status).toBeNull();
    expect(bens.error).toMatch(/request/u);
    expect(
      api.sent.filter(({ path }) => path === "/v1/probe/ok")
    ).toStrictEqual([]);
    for (const token of tokens) {
      expect(seen).not.toContain(token);
    }
  });

  it("serves another person's call in its isolate after one broke what it could and threw", async () => {
    const counting = countingStarts();
    const [anna, ben] = await sharingAnIsolate(counting);
    const token = await accessTokenFor(env, ben.id);

    const broken = await outcome(
      callWith(counting.loader, anna, "probe.break", {})
    );
    await readWith(counting.loader, ben, "ben@acme.test");

    expect({
      broken,
      sent: credentialsFor("ben@acme.test"),
    }).toStrictEqual({
      broken: "connect.action_failed",
      sent: [`Bearer ${token}`],
    });
  });
});
