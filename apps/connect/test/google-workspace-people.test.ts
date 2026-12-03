import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { accessTokenFor } from "../src/tokens.ts";
import { connectAccount, ownAccount, someone } from "./connect.ts";
import { fakeGoogle } from "./google-api.ts";
import { fakeProviders } from "./oauth-provider.ts";
import { callTool as call, resultOf } from "./tool-calls.ts";
import type { Connection } from "./tool-calls.ts";

// The Google Workspace connector's isolate serves every person's calls of
// the connector (src/connector-isolate.ts): a read of one person's
// mailbox, made right after another's in the same isolate, answers with
// nothing of the first.

const providers = fakeProviders();
fakeGoogle((token) => providers.state.holders.get(token)?.email);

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

/** `connection`'s read of its own mailbox's newest two messages. */
const ownMessages = async (connection: Connection) =>
  await resultOf(
    call(connection, "gmail.users.messages.list", {
      userId: connection.person.email,
      maxResults: 2,
    })
  );

describe("the Google Workspace connector's isolate", () => {
  it("answers one person's read with nothing of the read another made before it", async () => {
    const [anna, ben] = [await connected(), await connected()];
    const annasToken = await accessTokenFor(env, anna.id);

    const annas = await ownMessages(anna);
    const bens = await ownMessages(ben);

    // The fixtures' messages are addressed to the mailbox read, under the
    // same IDs for every mailbox: what tells the reads apart is whose
    // address and token they carry.
    expect({
      anna: JSON.stringify(annas).includes(anna.person.email),
      ben: JSON.stringify(bens).includes(ben.person.email),
    }).toStrictEqual({ anna: true, ben: true });
    const answered = JSON.stringify(bens);
    for (const trace of [anna.person.email, annasToken]) {
      expect(answered).not.toContain(trace);
    }
  });
});
