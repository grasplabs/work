import { manifestMethod } from "@grasp-os/runtime/connector";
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
import {
  agentFor,
  callAs,
  connectAccount,
  connectWith,
  outcome,
  mailboxAccount,
  someone,
} from "./connect.ts";
import type { Call } from "./connect.ts";
import {
  api,
  connectionTo,
  egressProps,
  providers,
} from "./connectors-harness.ts";
import { sampleHost } from "./fixtures/sample-connector.ts";

// A native connector runs in one isolate per person, kept by the Worker
// Loader (connector-isolate.ts), with each call's egress handed in per
// call. The ways that could fail come first: every call starting an
// isolate of its own (a billed Dynamic Worker each); two people's calls
// sharing one; a changed connector build reaching the warm isolate of the
// old one; a call reaching another call's egress or token; one person's
// stuck call holding another's; a call that broke its isolate breaking the
// next one. The isolates are counted through a stand-in for the Loader,
// which asks for an isolate's code only when it starts one, and which
// names the isolate each call reached.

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
 * A connection of the organization's own the admin of `admin` made to
 * the sample connector: a shared one, which no one person owns.
 */
const sharedBy = async (admin: Connection): Promise<Connection> => {
  const shared = await connectAccount(
    providers,
    admin.person,
    mailboxAccount(),
    {
      scope: "shared",
    }
  );
  await drizzle(env.DB)
    .update(connections)
    .set({ server: "sample" })
    .where(eq(connections.id, shared));
  return { id: shared, person: admin.person };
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
  const serve = connectorIsolate(loader, connector, "person:a-test");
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
  it("is started once for a person's calls, and once more for another person's, each call sent with its own token", async () => {
    const counting = countingStarts();
    const [anna, ben] = await Promise.all([
      connectionTo("sample"),
      connectionTo("sample"),
    ]);

    // One after the other, so each could reach the one before's isolate.
    await readWith(counting.loader, anna, "anna@acme.test");
    await readWith(counting.loader, anna, "anna@acme.test");
    const annas = { started: counting.started(), isolate: counting.reached() };
    await readWith(counting.loader, ben, "ben@acme.test");

    const tokens = await Promise.all(
      [anna, ben].map(async ({ id }) => await accessTokenFor(env, id))
    );
    expect({
      afterAnna: annas.started,
      afterBen: counting.started(),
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

  it("runs a shared connection's calls in an isolate of its own, apart from the person who made it", async () => {
    const counting = countingStarts();
    const admin = await connectionTo("sample", "microsoft", someone("admin"));
    const shared = await sharedBy(admin);

    await readWith(counting.loader, admin, "admin@acme.test");
    const admins = counting.reached();
    await readWith(counting.loader, shared, "shared@acme.test");

    const tokens = await Promise.all(
      [admin, shared].map(async ({ id }) => await accessTokenFor(env, id))
    );
    expect({
      started: counting.started(),
      apart: counting.reached() !== admins,
      admin: credentialsFor("admin@acme.test"),
      shared: credentialsFor("shared@acme.test"),
    }).toStrictEqual({
      started: 2,
      apart: true,
      admin: [`Bearer ${tokens[0]}`],
      shared: [`Bearer ${tokens[1]}`],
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

  it("keeps one person's stuck call out of another person's isolate, whose call runs from start to end meanwhile", async ({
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

    // Anna's read waits at the provider, in her isolate, while Ben's runs.
    api.holdingReads = 1;
    const annas = outcome(readWith(counting.loader, anna, "anna@acme.test"));
    await readsHeld(1, signal);
    const annasIsolate = counting.reached();
    const bens = await readWith(counting.loader, ben, "ben@acme.test");
    const bensIsolate = counting.reached();
    const [held] = api.held;
    if (held !== undefined) {
      held.answer = { status: 503 };
    }

    expect({
      apart: annasIsolate !== bensIsolate,
      anna: await annas,
      ben: z.unknown().parse(JSON.parse(bens.output)),
      sent: {
        anna: credentialsFor("anna@acme.test"),
        ben: credentialsFor("ben@acme.test"),
      },
    }).toStrictEqual({
      apart: true,
      // Her own answer, a 503 to a read: a passing failure.
      anna: "connect.server_unavailable",
      ben: { items: [{ id: "ben@acme.test/item-1", subject: "Invoice" }] },
      sent: { anna: [`Bearer ${annaToken}`], ben: [`Bearer ${benToken}`] },
    });
  });

  it("never lets a call reach another call's egress, nor its token, another person's least of all", async () => {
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

  it("serves a person's next call after one broke what it could and threw", async () => {
    const counting = countingStarts();
    const anna = await connectionTo("sample");
    const token = await accessTokenFor(env, anna.id);

    const broken = await outcome(
      callWith(counting.loader, anna, "probe.break", {})
    );
    await readWith(counting.loader, anna, "anna@acme.test");

    expect({
      broken,
      started: counting.started(),
      sent: credentialsFor("anna@acme.test"),
    }).toStrictEqual({
      broken: "connect.action_failed",
      started: 1,
      sent: [`Bearer ${token}`],
    });
  });
});
