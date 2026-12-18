import type { CoreApi } from "@grasp-os/shared/rpc";
import type { RpcStub } from "capnweb";
import { newMessagePortRpcSession, RpcTarget } from "capnweb";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { CoreConnection } from "../core-connection.ts";
import { openTeammates } from "./open-teammates.ts";

// Who answers the page, asked over Cap'n Web itself: what a core without
// teammates says of them is the transport's to decide, and no stand-in's.

const identity = {
  userId: "me",
  email: "me@acme.test",
  name: "Me",
  role: "user" as const,
  teams: [],
  staff: false,
  expiresAt: "2099-01-01T00:00:00.000Z",
};

const api = (methods: Readonly<Record<string, () => unknown>>): RpcTarget => {
  class Api extends RpcTarget {}
  for (const [name, answer] of Object.entries(methods)) {
    Object.defineProperty(Api.prototype, name, { value: answer });
  }
  return new Api();
};

/** A signed-in API whose teammates, if it has any, are listed as `listed` says. */
const sessionOf = (listed?: () => unknown): RpcTarget => {
  const session = api({ whoami: () => identity });
  if (listed !== undefined) {
    Object.defineProperty(Object.getPrototypeOf(session), "teammates", {
      get: () => api({ list: listed }),
    });
  }
  return session;
};

const channels: MessageChannel[] = [];

/** The tab's own connection, to a core whose signed-in API is `session`. */
const tabOn = (session: RpcTarget): CoreConnection =>
  new CoreConnection({
    onSessionEnded: () => {
      // Nobody signs out here.
    },
    connect: (): RpcStub<CoreApi> => {
      const channel = new MessageChannel();
      channels.push(channel);
      newMessagePortRpcSession(
        channel.port1,
        api({
          authenticate: () => session,
          ping: () => "pong",
          signInOptions: () => [],
          guestSignIn: () => true,
          frontendBuild: () => null,
        })
      );
      return newMessagePortRpcSession<CoreApi>(channel.port2);
    },
    watchPage: () => {
      // The page never comes back here.
    },
    clock: { now: () => 0, visible: () => true },
  });

describe(openTeammates, () => {
  afterEach(() => {
    for (const { port1, port2 } of channels.splice(0)) {
      port1.close();
      port2.close();
    }
  });

  it("shows the preview on a core without teammates", async () => {
    const { port } = await openTeammates(tabOn(sessionOf()), identity);
    expect(port.mode).toBe("preview");
  });

  it("says a core has no teammates when it is asked for its own alone", async () => {
    const { port } = await openTeammates(tabOn(sessionOf()), identity, "live");
    await Promise.allSettled([port.list()]);
    expect(port.state()).toStrictEqual({
      status: "failed",
      why: "This Grasp has no teammates yet.",
    });
  });

  it("shows core's own teammates where it has them", async () => {
    const { port } = await openTeammates(tabOn(sessionOf(() => [])), identity);
    expect(port.mode).toBe("live");
  });

  it("never shows the preview for a core that has teammates and fails", async () => {
    const { port } = await openTeammates(
      tabOn(
        sessionOf(() => {
          throw new Error("The database is away");
        })
      ),
      identity
    );
    expect(port.mode).toBe("live");
  });
});
