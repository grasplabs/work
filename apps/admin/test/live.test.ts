import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { adminDatabase, audit } from "../src/db/act.ts";
import { accessJwt, mockAccess } from "./access.ts";

mockAccess();

// Where staff's open pages hear what changed (src/live.ts): behind the
// Access check, only for a page of the admin's own, and told each
// change's topic as the admin writes it, nothing more.

const origin = "https://ops.grasp.test";

/** A socket upgrade of `/live`, from `from`, with Access's JWT unless `jwt` is null. */
const upgrade = async (
  from: string,
  jwt: string | null = null
): Promise<Response> => {
  const headers = new Headers({ upgrade: "websocket", origin: from });
  if (jwt !== null) {
    headers.set("cf-access-jwt-assertion", jwt);
  }
  return await exports.default.fetch(
    new Request(`${origin}/live`, { headers })
  );
};

describe("the pages' socket", () => {
  it("is refused without Access, and to a page of another site", async () => {
    const jwt = await accessJwt("staff@grasp.test");
    const withoutAccess = await upgrade(origin);
    const elsewhere = await upgrade("https://elsewhere.test", jwt);

    expect([withoutAccess.status, elsewhere.status]).toStrictEqual([403, 403]);
  });

  it("tells a page each change's topic once it is written: its organization's, or the platform's", async () => {
    const response = await upgrade(origin, await accessJwt("staff@grasp.test"));
    const socket = response.webSocket;
    if (socket === null) {
      throw new Error("No socket was opened");
    }
    socket.accept();
    /** The next topic the page is told. */
    const nextTopic = async (): Promise<string> => {
      const told = Promise.withResolvers<string>();
      socket.addEventListener(
        "message",
        (event) => {
          told.resolve(String(event.data));
        },
        { once: true }
      );
      return await told.promise;
    };
    const db = adminDatabase(env.DB);

    const ofClient = nextTopic();
    await audit(db, "system", { action: "client.note", clientId: "acme" });
    const client = await ofClient;
    const ofPlatform = nextTopic();
    await audit(db, "system", { action: "platform.note" });
    const platform = await ofPlatform;
    socket.close();

    expect({ status: response.status, client, platform }).toStrictEqual({
      status: 101,
      client: "org:acme",
      platform: "platform",
    });
  });
});
