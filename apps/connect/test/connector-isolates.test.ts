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
import { callTool as call } from "./tool-calls.ts";

// A native connector runs in one isolate per connection, kept by the
// Worker Loader (connector-isolate.ts), with each call's egress handed in
// per call. The ways that could fail come first: every call of a
// connection starting an isolate of its own (a billed Dynamic Worker
// each); two connections sharing one; a changed connector build reaching
// the warm isolate of the old one; a call reaching an earlier call's
// egress, which carries that call's token; a call that broke its isolate
// breaking the connection's next one. The isolates are counted through a
// stand-in for the Loader, which asks for an isolate's code only when it
// starts one.

/** `env.LOADER`, counting the isolates it starts. */
const countingStarts = (): {
  loader: WorkerLoader;
  started: () => number;
} => {
  let starts = 0;
  return {
    loader: {
      get: (name, getCode) =>
        env.LOADER.get(name, async () => {
          starts += 1;
          return await getCode();
        }),
      load: (code) => {
        starts += 1;
        return env.LOADER.load(code);
      },
    },
    started: () => starts,
  };
};

/** A connection's call of `action`, through connect with `loader`. */
const callWith = async (
  loader: WorkerLoader,
  connection: Awaited<ReturnType<typeof connectionTo>>,
  action: string,
  input: Call["input"]
) =>
  await callAs(
    agentFor(connection.person.userId),
    { connectionId: connection.id, action, input },
    {},
    connectWith({ LOADER: loader })
  );

/** A read of `mailbox`'s items, as each connection's calls below make. */
const items = (mailbox: string) => ({ mailbox });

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

/** The manifest `connector` answers in the isolate for `connectionId`. */
const manifestFrom = async (
  loader: WorkerLoader,
  connector: NativeConnector,
  connectionId: string
): Promise<unknown> => {
  const serve = connectorIsolate(loader, connector, connectionId);
  const egress = exports.ConnectorEgress({ props: egressProps() });
  return await mcpServer(
    "https://connector.internal/mcp",
    async (request) => await serve(request, egress)
  ).send(manifestMethod, {});
};

/** What `connection`'s `probe.remember` had, as it keeps `value`. */
const remember = async (
  connection: Awaited<ReturnType<typeof connectionTo>>,
  value: string
): Promise<unknown> => {
  const { output } = await call(connection, "probe.remember", { value });
  const remembered: unknown = JSON.parse(output);
  return remembered;
};

describe("a native connector's isolate", { timeout: 60_000 }, () => {
  it("is started once for a connection's calls, and once more for another connection", async () => {
    const { loader, started } = countingStarts();
    const [anna, ben] = await Promise.all([
      connectionTo("sample"),
      connectionTo("sample"),
    ]);

    // One after the other, so the second could reach the first's isolate.
    await callWith(loader, anna, "items.list", items("anna@acme.test"));
    await callWith(loader, anna, "items.list", items("anna@acme.test"));
    const afterAnna = started();
    await callWith(loader, ben, "items.list", items("ben@acme.test"));

    const tokens = await Promise.all(
      [anna, ben].map(async ({ id }) => await accessTokenFor(env, id))
    );
    expect({
      afterAnna,
      afterBen: started(),
      anna: credentialsFor("anna@acme.test"),
      ben: credentialsFor("ben@acme.test"),
    }).toStrictEqual({
      afterAnna: 1,
      afterBen: 2,
      anna: [`Bearer ${tokens[0]}`, `Bearer ${tokens[0]}`],
      ben: [`Bearer ${tokens[1]}`],
    });
  });

  it("is started again for a connector build that changed", async () => {
    const { loader, started } = countingStarts();
    const sample = nativeConnector("sample");
    if (sample === undefined) {
      throw new Error("The tests' release has no sample connector");
    }
    const changed = { ...sample, code: `${sample.code}\n// changed\n` };
    const connectionId = `connection-${crypto.randomUUID()}`;

    const answers = [
      await manifestFrom(loader, sample, connectionId),
      await manifestFrom(loader, sample, connectionId),
    ];
    const unchanged = started();
    answers.push(await manifestFrom(loader, changed, connectionId));

    expect({
      unchanged,
      changed: started(),
      same: answers.every(
        (answer) => JSON.stringify(answer) === JSON.stringify(answers[0])
      ),
    }).toStrictEqual({ unchanged: 1, changed: 2, same: true });
  });

  it("keeps nothing of a connection's calls for another connection's", async () => {
    const [anna, ben] = await Promise.all([
      connectionTo("sample"),
      connectionTo("sample"),
    ]);
    await expect(remember(anna, "anna's data")).resolves.toStrictEqual({
      previous: null,
    });
    await expect(remember(ben, "ben's data")).resolves.toStrictEqual({
      previous: null,
    });
  });

  it("never lets a call reach an earlier call's egress, nor its token", async () => {
    const connection = await connectionTo("sample");
    const token = await accessTokenFor(env, connection.id);
    const carry = async () => {
      const { output } = await call(connection, "probe.carry", {
        url: `https://${sampleHost}/v1/probe/ok`,
      });
      return attemptSchema.parse(JSON.parse(output));
    };

    // The first leaves its async context, which held its egress; the
    // second sends its request in it.
    const first = await carry();
    const second = await carry();
    const { output: seen } = await call(connection, "probe.escape", {});

    expect({ first, sent: api.sent }).toStrictEqual({
      first: { status: null, error: "none carried" },
      sent: [],
    });
    // Refused by the runtime: the context, and the egress in it, are the
    // first call's alone.
    expect(second.status).toBeNull();
    expect(second.error).toMatch(/request/u);
    expect(seen).not.toContain(token);
  });

  it("serves a connection's next call after one broke what it could and threw", async () => {
    const connection = await connectionTo("sample");
    const token = await accessTokenFor(env, connection.id);

    const broken = await outcome(call(connection, "probe.break", {}));
    await call(connection, "items.list", items("anna@acme.test"));

    expect({
      broken,
      sent: credentialsFor("anna@acme.test"),
    }).toStrictEqual({
      broken: "connect.action_failed",
      sent: [`Bearer ${token}`],
    });
  });
});
