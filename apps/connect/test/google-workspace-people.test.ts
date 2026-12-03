import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { accessTokenFor } from "../src/tokens.ts";
import {
  agentFor,
  callAs,
  connectAccount,
  connectWith,
  ownAccount,
  someone,
} from "./connect.ts";
import { fakeGoogle } from "./google-api.ts";
import { fakeProviders } from "./oauth-provider.ts";
import { resultOf } from "./tool-calls.ts";
import type { Connection } from "./tool-calls.ts";

// The Google Workspace connector runs in each person's own isolate
// (src/connector-isolate.ts): a read of one person's mailbox, made right
// after another's, runs in another isolate and answers with nothing of
// the first.

const providers = fakeProviders();
fakeGoogle((token) => providers.state.holders.get(token)?.email);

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

/** Someone's Google Workspace connection, made through OAuth. */
const connected = async (): Promise<Connection> => {
  const person = someone();
  const id = await connectAccount(
    providers,
    person,
    ownAccount(person, "google")
  );
  return { id, person };
};

/** `connection`'s read of its own mailbox's newest two messages, through `loader`. */
const ownMessages = async (loader: WorkerLoader, connection: Connection) =>
  await resultOf(
    callAs(
      agentFor(connection.person.userId),
      {
        connectionId: connection.id,
        action: "gmail.users.messages.list",
        input: { userId: connection.person.email, maxResults: 2 },
      },
      {},
      connectWith({ LOADER: loader })
    )
  );

describe("the Google Workspace connector's isolate", () => {
  it("answers one person's read, in their own isolate, with nothing of the read another made before it", async () => {
    const [anna, ben] = [await connected(), await connected()];
    const annasToken = await accessTokenFor(env, anna.id);

    const naming = namingIsolates();
    const annas = await ownMessages(naming.loader, anna);
    const bens = await ownMessages(naming.loader, ben);

    // The fixtures' messages are addressed to the mailbox read, under the
    // same IDs for every mailbox: what tells the reads apart is whose
    // address and token they carry.
    expect({
      isolates: naming.isolates(),
      anna: JSON.stringify(annas).includes(anna.person.email),
      ben: JSON.stringify(bens).includes(ben.person.email),
    }).toStrictEqual({ isolates: 2, anna: true, ben: true });
    const answered = JSON.stringify(bens);
    for (const trace of [anna.person.email, annasToken]) {
      expect(answered).not.toContain(trace);
    }
  });
});
