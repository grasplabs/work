import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import {
  adminDatabase as deployerDatabase,
  audit as deployerAudit,
} from "../../deployer/src/db/act.ts";
import { accessJwt, mockAccess } from "../../deployer/test/access.ts";
import { actIfChanged, adminDatabase } from "../src/db/act.ts";
import { orgLinks } from "../src/db/schema.ts";

mockAccess();

// Where staff's open pages hear what changed (src/live.ts): behind the
// Access check, only for a page of the admin's own, passed on through the
// admin's binding to the deployer, which holds it, and told each change's
// topic as it is written, nothing more: the deployer's writes, and the
// admin's own, which the admin tells it of through the same binding.

const origin = "https://ops.grasp.test";
const email = "staff@grasp.test";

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
    const jwt = await accessJwt(email);
    const withoutAccess = await upgrade(origin);
    const elsewhere = await upgrade("https://elsewhere.test", jwt);

    expect([withoutAccess.status, elsewhere.status]).toStrictEqual([403, 403]);
  });

  it("tells a page each change's topic once it is written, the deployer's and the admin's own: its organization's, or the platform's", async () => {
    const response = await upgrade(origin, await accessJwt(email));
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

    const ofDeployer = nextTopic();
    await deployerAudit(deployerDatabase(env.DB), "system", {
      action: "client.note",
      clientId: "acme",
    });
    const deployer = await ofDeployer;
    const ofAdmin = nextTopic();
    const db = adminDatabase(env.ADMIN_DB);
    await actIfChanged(
      db,
      { email },
      db
        .insert(orgLinks)
        .values({ clientId: "globex", stripeCustomerId: "cus_globex" }),
      { action: "client.stripe_customer", clientId: "globex" }
    );
    const admin = await ofAdmin;
    const ofPlatform = nextTopic();
    await deployerAudit(deployerDatabase(env.DB), "system", {
      action: "platform.note",
    });
    const platform = await ofPlatform;
    socket.close();

    expect({
      status: response.status,
      deployer,
      admin,
      platform,
    }).toStrictEqual({
      status: 101,
      deployer: "org:acme",
      admin: "org:globex",
      platform: "platform",
    });
  });
});
