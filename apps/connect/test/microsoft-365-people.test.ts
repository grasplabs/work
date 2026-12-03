import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { accessTokenFor } from "../src/tokens.ts";
import { agentFor, callAs, connectWith } from "./connect.ts";
import { messageId } from "./fixtures/graph.ts";
import { connectedOwn } from "./microsoft-365-harness.ts";
import { resultOf } from "./tool-calls.ts";

// The Microsoft 365 connector runs in each person's own isolate
// (src/connector-isolate.ts): a read of one person's mailbox, made right
// after another's, runs in another isolate and answers with nothing of
// the first.

/**
 * `env.LOADER`, naming the isolates calls reach (the names it is asked
 * for: one name, one isolate).
 */
const namingIsolates = () => {
  const names = new Set<string>();
  const loader: WorkerLoader = {
    get: (name, getCode) => {
      if (name !== null) {
        names.add(name);
      }
      return env.LOADER.get(name, getCode);
    },
    load: (code) => env.LOADER.load(code),
  };
  return { loader, isolates: () => names.size };
};

/** The read of `own`'s messages, through `connection` and `loader`. */
const ownMessages = async (
  loader: WorkerLoader,
  { connection, own }: Awaited<ReturnType<typeof connectedOwn>>
) =>
  await resultOf(
    callAs(
      agentFor(connection.person.userId),
      {
        connectionId: connection.id,
        action: "users.messages.list",
        input: { mailbox: own },
      },
      {},
      connectWith({ LOADER: loader })
    )
  );

describe("the Microsoft 365 connector's isolate", () => {
  it("answers one person's read, in their own isolate, with nothing of the read another made before it", async () => {
    const [anna, ben] = [await connectedOwn(), await connectedOwn()];
    const annasToken = await accessTokenFor(env, anna.connection.id);

    const naming = namingIsolates();
    const annas = await ownMessages(naming.loader, anna);
    const bens = await ownMessages(naming.loader, ben);

    expect({
      isolates: naming.isolates(),
      anna: annas.provenance.slice(0, 1),
      ben: bens.provenance.slice(0, 1),
    }).toStrictEqual({
      isolates: 2,
      anna: [messageId(anna.own, 1)],
      ben: [messageId(ben.own, 1)],
    });
    const answered = JSON.stringify(bens);
    for (const trace of [anna.own, annasToken, ...annas.provenance]) {
      expect(answered).not.toContain(trace);
    }
  });
});
