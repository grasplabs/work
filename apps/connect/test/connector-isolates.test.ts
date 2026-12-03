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

// A native connector runs in one isolate kept by the Worker Loader for
// every call of it in the organization, every person's
// (connector-isolate.ts), with each call's egress handed in per call. The
// ways that could fail come first: every call starting an isolate of its
// own (a billed Dynamic Worker each); a changed connector build reaching
// the warm isolate of the old one; one person's call seeing another's
// token, data or answer, after it or at the same time; a call reaching
// another call's egress; a call that broke the isolate breaking the next
// one. The isolates are counted through a stand-in for the Loader, which
// asks for an isolate's code only when it starts one, and which names the
// isolate each call reached.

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
  const serve = connectorIsolate(loader, connector);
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

/** An answer of the sample provider to a read: one item, of `owner`'s. */
const itemsOf = (owner: string) =>
  JSON.stringify({ items: [{ id: `${owner}-secret`, subject: owner }] });

/** What a read through connect answered, as data. */
const answerOf = (result: { output: string }): unknown =>
  z.unknown().parse(JSON.parse(result.output));

describe("a native connector's isolate", { timeout: 60_000 }, () => {
  it("is one for every person's calls, each read answered with its own data and sent with its own token", async () => {
    const counting = countingStarts();
    const people = await Promise.all(
      ["anna", "ben", "cleo"].map(async () => await connectionTo("sample"))
    );
    const mailboxes = ["anna@acme.test", "ben@acme.test", "cleo@acme.test"];

    // One after the other, so each could find what the one before left.
    const answers: unknown[] = [];
    const isolates = new Set<string | null>();
    for (const [index, connection] of people.entries()) {
      // oxlint-disable-next-line no-await-in-loop -- one after the other
      const result = await readWith(
        counting.loader,
        connection,
        mailboxes[index] ?? ""
      );
      answers.push(answerOf(result));
      isolates.add(counting.reached());
    }

    const tokens = await Promise.all(
      people.map(async ({ id }) => await accessTokenFor(env, id))
    );
    // The Loader keeps the connector's isolate for every test that calls
    // it: at most one is started here.
    expect(counting.started()).toBeLessThanOrEqual(1);
    expect({
      isolates: isolates.size,
      answers,
      sent: mailboxes.map((mailbox) => credentialsFor(mailbox)),
    }).toStrictEqual({
      isolates: 1,
      answers: mailboxes.map((mailbox) => ({
        items: [{ id: `${mailbox}/item-1`, subject: "Invoice" }],
      })),
      sent: tokens.map((token) => [`Bearer ${token}`]),
    });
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

  it("answers two people's calls awaiting in it at once each with its own data, whichever answers first", async ({
    signal,
  }) => {
    const counting = countingStarts();
    const [anna, ben] = await Promise.all([
      connectionTo("sample"),
      connectionTo("sample"),
    ]);
    const [annaToken, benToken] = await Promise.all(
      [anna, ben].map(async ({ id }) => await accessTokenFor(env, id))
    );

    // Both reads wait at the provider at once, in the one isolate. Ben's,
    // which went second, is answered first, while Anna's still waits.
    api.holdingReads = 2;
    const annas = readWith(counting.loader, anna, "anna@acme.test");
    await readsHeld(1, signal);
    const annasIsolate = counting.reached();
    const bens = readWith(counting.loader, ben, "ben@acme.test");
    await readsHeld(2, signal);
    const [annasRead, bensRead] = api.held;
    if (annasRead === undefined || bensRead === undefined) {
      throw new Error("Both reads are held");
    }
    bensRead.body = itemsOf("ben");
    bensRead.answer = { status: 200 };
    const bensAnswer = answerOf(await bens);
    annasRead.body = itemsOf("anna");
    annasRead.answer = { status: 200 };
    const annasAnswer = answerOf(await annas);

    expect({
      same: counting.reached() === annasIsolate,
      anna: annasAnswer,
      ben: bensAnswer,
      sent: {
        anna: credentialsFor("anna@acme.test"),
        ben: credentialsFor("ben@acme.test"),
      },
    }).toStrictEqual({
      same: true,
      anna: { items: [{ id: "anna-secret", subject: "anna" }] },
      ben: { items: [{ id: "ben-secret", subject: "ben" }] },
      sent: { anna: [`Bearer ${annaToken}`], ben: [`Bearer ${benToken}`] },
    });
  });

  it("never lets one person's call reach another's egress, nor any token", async () => {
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

    // Anna's call leaves its async context, which held her egress, in the
    // isolate's memory; Ben's, in the same isolate, sends its request in it.
    await carry(anna);
    const annasIsolate = counting.reached();
    const bens = await carry(ben);
    const { output: seen } = await callWith(
      counting.loader,
      ben,
      "probe.escape",
      {}
    );

    expect(counting.reached()).toBe(annasIsolate);
    // Refused by the runtime: the context, and the egress in it, are the
    // first call's alone.
    expect(bens.status).toBeNull();
    expect(bens.error).toMatch(/request/u);
    expect(api.sent).toStrictEqual([]);
    for (const token of tokens) {
      expect(seen).not.toContain(token);
    }
  });

  it("serves another person's call after one broke what it could and threw", async () => {
    const counting = countingStarts();
    const [anna, ben] = await Promise.all([
      connectionTo("sample"),
      connectionTo("sample"),
    ]);
    const token = await accessTokenFor(env, ben.id);

    const broken = await outcome(
      callWith(counting.loader, anna, "probe.break", {})
    );
    const annasIsolate = counting.reached();
    await readWith(counting.loader, ben, "ben@acme.test");

    expect({
      broken,
      same: counting.reached() === annasIsolate,
      sent: credentialsFor("ben@acme.test"),
    }).toStrictEqual({
      broken: "connect.action_failed",
      same: true,
      sent: [`Bearer ${token}`],
    });
  });
});
