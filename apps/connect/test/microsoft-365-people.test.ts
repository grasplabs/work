import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { accessTokenFor } from "../src/tokens.ts";
import { messageId } from "./fixtures/graph.ts";
import { connectedOwn } from "./microsoft-365-harness.ts";
import { callTool as call, resultOf } from "./tool-calls.ts";

// The Microsoft 365 connector's isolate serves every person's calls of the
// connector (src/connector-isolate.ts): a read of one person's mailbox,
// made right after another's in the same isolate, answers with nothing of
// the first.

/** The read of `own`'s messages, through `connection`. */
const ownMessages = async ({
  connection,
  own,
}: Awaited<ReturnType<typeof connectedOwn>>) =>
  await resultOf(call(connection, "users.messages.list", { mailbox: own }));

describe("the Microsoft 365 connector's isolate", () => {
  it("answers one person's read with nothing of the read another made before it", async () => {
    const [anna, ben] = [await connectedOwn(), await connectedOwn()];
    const annasToken = await accessTokenFor(env, anna.connection.id);

    const annas = await ownMessages(anna);
    const bens = await ownMessages(ben);

    expect({
      anna: annas.provenance.slice(0, 1),
      ben: bens.provenance.slice(0, 1),
    }).toStrictEqual({
      anna: [messageId(anna.own, 1)],
      ben: [messageId(ben.own, 1)],
    });
    const answered = JSON.stringify(bens);
    for (const trace of [anna.own, annasToken, ...annas.provenance]) {
      expect(answered).not.toContain(trace);
    }
  });
});
