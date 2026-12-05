import {
  deriveRouterSecret,
  routerClientIpHeader,
  routerSecretHeader,
} from "@grasp-os/shared/router";
import { env, exports } from "cloudflare:workers";
import { afterEach, beforeAll, describe, expect, it, vi } from "vite-plus/test";

import worker from "../src/index.ts";
import {
  fakeNamespace,
  mapHost,
  routerKeyAdmin,
  testRouterKey,
} from "./fixtures.ts";

const acme = {
  clientId: "acme",
  script: "grasp-core-acme",
  generation: 3,
};

const secretOf = async (clientId: string, generation: number) =>
  await deriveRouterSecret(testRouterKey, clientId, generation);

/** `url`'s status from a router whose STAGE is `stage`, misconfigured as it may be. */
const statusWithStage = async (url: string, stage: string): Promise<number> => {
  // A value STAGE's type rules out: the misconfiguration under test.
  const misconfigured: Env = { ...env };
  Reflect.set(misconfigured, "STAGE", stage);
  const response = await worker.fetch(new Request(url), misconfigured);
  return response.status;
};

const statusOf = async (url: string): Promise<number> => {
  const response = await exports.default.fetch(url);
  return response.status;
};

/** What the router answered at `url`, as far as a frame sent there goes. */
const answered = async (url: string) => {
  const response = await exports.default.fetch(url);
  await response.body?.cancel();
  return {
    status: response.status,
    policy: response.headers.get("content-security-policy"),
    sniffs: response.headers.get("x-content-type-options") !== "nosniff",
    resource: response.headers.get("cross-origin-resource-policy"),
    referrer: response.headers.get("referrer-policy"),
  };
};

/** An inert answer of `status`, as the router makes one up at an App's address. */
const inert = (status: number) => ({
  status,
  policy: "sandbox; default-src 'none'; frame-ancestors 'none'",
  sniffs: false,
  resource: "same-origin",
  referrer: "no-referrer",
});

// The route cache lives for the isolate, across tests: each test uses
// hostnames of its own.
describe("router", () => {
  const cores = fakeNamespace([acme.script]);
  let routerKeyId = "";

  beforeAll(async () => {
    const admin = await routerKeyAdmin();
    routerKeyId = await admin.create(testRouterKey);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("forwards a client's hostname to its core, with the client's router secret", async () => {
    await mapHost("acme.grasp.test", acme);

    const response = await exports.default.fetch(
      "https://acme.grasp.test/api/things?page=2",
      {
        method: "POST",
        headers: { "content-type": "application/json", cookie: "a=b" },
        body: '{"name":"x"}',
      }
    );

    // What the core stand-in says reached it.
    await expect(response.json()).resolves.toMatchObject({
      url: "https://acme.grasp.test/api/things?page=2",
    });
    expect(cores.received).toMatchObject([
      {
        script: "grasp-core-acme",
        url: "https://acme.grasp.test/api/things?page=2",
        method: "POST",
        body: '{"name":"x"}',
      },
    ]);
    const headers = cores.received[0]?.headers;
    expect(headers?.get("cookie")).toBe("a=b");
    expect(headers?.get(routerSecretHeader)).toBe(await secretOf("acme", 3));
  });

  it("never routes a host of the other stage, even one its map holds", async () => {
    // This router is production's (wrangler.jsonc's top level): staging's
    // clients are below its domain, and stay staging's router's.
    await mapHost("acme.staging.joingrasp.app", acme);
    await mapHost("acme.joingrasp.app", acme);

    expect({
      staging: await statusOf("https://acme.staging.joingrasp.app/"),
      production: await statusOf("https://acme.joingrasp.app/"),
    }).toStrictEqual({ staging: 404, production: 200 });
    expect(cores.received).toHaveLength(1);
  });

  it("forwards an App's address, its draft's and its card picture's, to its client's core, as the App's own address", async () => {
    await mapHost("orchard.joingrasp.app", { ...acme, clientId: "orchard" });
    const key = "abcdefghijklmnop";

    const published = await exports.default.fetch(
      `https://${key}-orchard.graspusercontent.com/_app/x.js`
    );
    const draft = await exports.default.fetch(
      `https://draft-${key}-orchard.graspusercontent.com/_grasp/open?code=c`
    );
    const picture = await exports.default.fetch(
      `https://picture-${key}-orchard.graspusercontent.com/_grasp/open?code=c`
    );

    expect({
      published: published.status,
      draft: draft.status,
      picture: picture.status,
      reached: cores.received.map(({ script, url, headers }) => ({
        script,
        url,
        secret: headers.get(routerSecretHeader),
      })),
    }).toStrictEqual({
      published: 200,
      draft: 200,
      picture: 200,
      reached: [
        {
          script: "grasp-core-acme",
          url: `https://${key}-orchard.graspusercontent.com/_app/x.js`,
          secret: await secretOf("orchard", 3),
        },
        {
          script: "grasp-core-acme",
          url: `https://draft-${key}-orchard.graspusercontent.com/_grasp/open?code=c`,
          secret: await secretOf("orchard", 3),
        },
        {
          script: "grasp-core-acme",
          url: `https://picture-${key}-orchard.graspusercontent.com/_grasp/open?code=c`,
          secret: await secretOf("orchard", 3),
        },
      ],
    });
  });

  it("routes no address under the Apps' domain that isn't an App's of a client it has, nor one of the other stage's", async () => {
    await mapHost("quince.joingrasp.app", { ...acme, clientId: "quince" });
    await mapHost("auth.joingrasp.app", { ...acme, clientId: "auth" });
    // Even with a map entry, the Apps' domain itself is never looked up,
    // however many dots follow it.
    await mapHost("graspusercontent.com", { ...acme, clientId: "quince" });
    const key = "abcdefghijklmnop";

    expect({
      unknownClient: await statusOf(
        `https://${key}-nobody.graspusercontent.com/`
      ),
      reservedClient: await statusOf(
        `https://${key}-auth.graspusercontent.com/`
      ),
      notAnAppsLabel: await statusOf("https://quince.graspusercontent.com/"),
      shortKey: await statusOf("https://abc-quince.graspusercontent.com/"),
      staging: await statusOf(`https://${key}-quince.graspusercontent.dev/`),
      apex: await statusOf("https://graspusercontent.com/"),
      apexDotted: await statusOf("https://graspusercontent.com../"),
    }).toStrictEqual({
      unknownClient: 404,
      reservedClient: 404,
      notAnAppsLabel: 404,
      shortKey: 404,
      staging: 404,
      apex: 404,
      apexDotted: 404,
    });
    expect(cores.received).toHaveLength(0);
  });

  it("answers anything it says itself on or under the Apps' domain as inert, and keeps Grasp's own paths and limits off it", async () => {
    await mapHost("pear.joingrasp.app", { ...acme, clientId: "pear" });
    const key = "abcdefghijklmnop";
    const app = `https://${key}-pear.graspusercontent.com`;
    const unknown = await answered(
      `https://${key}-nobody.graspusercontent.com/`
    );
    const apex = await answered("https://graspusercontent.com/");
    const authLike = await answered("https://auth.graspusercontent.com/");
    cores.answerWith(() => {
      throw new Error("connection refused");
    });
    const unreachable = await answered(`${app}/_app/x.js`);
    cores.answerWith(async () => await Promise.resolve(new Response("core")));
    // Grasp's own mail path and a limited endpoint: an App's address has
    // neither, and core is asked as for any other path there.
    const mail = await answered(`${app}/platform/mail`);
    const limited = await answered(`${app}/api/auth/sign-in/social`);
    await mapHost("plum.joingrasp.app", { ...acme, clientId: "plum" });
    const admin = await routerKeyAdmin();
    await admin.delete(routerKeyId);
    let keyless: Awaited<ReturnType<typeof answered>>;
    try {
      keyless = await answered(`https://${key}-plum.graspusercontent.com/`);
    } finally {
      routerKeyId = await admin.create(testRouterKey);
    }

    expect({
      unknown,
      apex,
      authLike,
      unreachable,
      keyless,
      mail: mail.status,
      limited: limited.status,
    }).toStrictEqual({
      unknown: inert(404),
      apex: inert(404),
      authLike: inert(404),
      unreachable: inert(502),
      keyless: inert(503),
      mail: 200,
      limited: 200,
    });
  });

  it("routes nothing when its STAGE names neither stage", async () => {
    await mapHost("unstaged.joingrasp.app", acme);

    expect({
      misspelt: await statusWithStage(
        "https://unstaged.joingrasp.app/",
        "prod"
      ),
      empty: await statusWithStage("https://unstaged.joingrasp.app/", ""),
    }).toStrictEqual({ misspelt: 404, empty: 404 });
    expect(cores.received).toHaveLength(0);
  });

  it("looks a hostname up however the request cases it", async () => {
    await mapHost("mixed.grasp.test", acme);

    await expect(statusOf("https://MiXeD.Grasp.Test./")).resolves.toBe(200);
    expect(cores.received).toHaveLength(1);
  });

  it("gives each client its own secret, and a new one per generation", async () => {
    await Promise.all([
      mapHost("one.grasp.test", { ...acme, clientId: "one" }),
      mapHost("two.grasp.test", { ...acme, clientId: "two" }),
      mapHost("next.grasp.test", { ...acme, clientId: "one", generation: 4 }),
    ]);

    await Promise.all(
      ["one", "two", "next"].map(
        async (host) =>
          await exports.default.fetch(`https://${host}.grasp.test/`)
      )
    );

    const secrets = new Set(
      cores.received.map(({ headers }) => headers.get(routerSecretHeader))
    );
    expect(secrets.size).toBe(3);
  });

  it("replaces a router secret the caller sent with the client's own", async () => {
    await mapHost("spoof.grasp.test", acme);

    await exports.default.fetch("https://spoof.grasp.test/", {
      headers: { [routerSecretHeader]: "guessed" },
    });

    expect(cores.received[0]?.headers.get(routerSecretHeader)).toBe(
      await secretOf("acme", 3)
    );
  });

  it("tells core the client's IP as Cloudflare saw it, and not the client's Host", async () => {
    await mapHost("client-ip.grasp.test", acme);

    await exports.default.fetch("https://client-ip.grasp.test/", {
      headers: {
        host: "other.grasp.test",
        "cf-connecting-ip": "192.0.2.10",
        [routerClientIpHeader]: "198.51.100.1",
      },
    });
    await exports.default.fetch("https://client-ip.grasp.test/", {
      headers: { [routerClientIpHeader]: "198.51.100.1" },
    });

    const [seen, withoutIp] = cores.received.map(({ headers }) => ({
      host: headers.get("host"),
      clientIp: headers.get(routerClientIpHeader),
    }));
    expect(seen).toStrictEqual({ host: null, clientIp: "192.0.2.10" });
    expect(withoutIp).toStrictEqual({ host: null, clientIp: null });
  });

  it("answers 404 for a hostname the map doesn't have, and forwards nothing", async () => {
    await expect(statusOf("https://nobody.grasp.test/")).resolves.toBe(404);
    expect(cores.received).toHaveLength(0);
  });

  it("hands core's redirects back instead of following them", async () => {
    await mapHost("redirect.grasp.test", acme);
    cores.answerWith(
      () =>
        new Response(null, {
          status: 302,
          headers: { location: "https://login.example.com/authorize" },
        })
    );

    // The test's own call mustn't follow the redirect either.
    const response = await exports.default.fetch(
      "https://redirect.grasp.test/",
      { redirect: "manual" }
    );

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(
      "https://login.example.com/authorize"
    );
    expect(cores.received).toMatchObject([{ redirect: "manual" }]);
  });

  it("passes WebSocket upgrades through to core", async () => {
    await mapHost("socket.grasp.test", acme);

    const response = await exports.default.fetch(
      "https://socket.grasp.test/rpc",
      { headers: { upgrade: "websocket" } }
    );

    const socket = response.webSocket;
    if (socket === null) {
      throw new Error(`Expected a WebSocket, got ${response.status}`);
    }
    socket.accept();
    const reply = Promise.withResolvers<unknown>();
    socket.addEventListener("message", (event) => {
      reply.resolve(event.data);
    });
    socket.send("hello");
    await expect(reply.promise).resolves.toBe("echo: hello");
    expect(cores.received[0]?.headers.get(routerSecretHeader)).toBe(
      await secretOf("acme", 3)
    );
  });

  it("answers 502 when core can't be reached", async () => {
    await mapHost("down.grasp.test", acme);
    cores.answerWith(() => {
      throw new Error("connection refused");
    });

    await expect(statusOf("https://down.grasp.test/")).resolves.toBe(502);
  });

  it("logs only the kind of a failed forward, never its message or stack", async () => {
    await mapHost("leaky.grasp.test", acme);
    const target =
      "https://leaky.grasp.test/api/auth/sso/callback/entra?code=secret-code&state=secret-state";
    cores.answerWith(() => {
      throw new TypeError(`fetch to ${target} failed`);
    });
    const logged: unknown[] = [];
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      logged.push(...args);
    });

    await statusOf("https://leaky.grasp.test/api/auth/sso/callback/entra");

    const text = JSON.stringify(logged);
    expect(logged).toStrictEqual([
      {
        event: "router.forward_failed",
        host: "leaky.grasp.test",
        errorName: "TypeError",
      },
    ]);
    expect(text).not.toContain("secret-code");
    expect(text).not.toContain(acme.script);
  });

  it("keeps what it read from the map for 30 seconds, found or not", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await mapHost("cached.grasp.test", acme);
    await statusOf("https://cached.grasp.test/");
    const unknownFirst = await statusOf("https://late.grasp.test/");

    await mapHost("cached.grasp.test", { ...acme, generation: 4 });
    await mapHost("late.grasp.test", acme);
    vi.setSystemTime(Date.now() + 29_000);
    await statusOf("https://cached.grasp.test/");
    const stillUnknown = await statusOf("https://late.grasp.test/");

    vi.setSystemTime(Date.now() + 2000);
    await statusOf("https://cached.grasp.test/");
    const nowKnown = await statusOf("https://late.grasp.test/");

    expect([unknownFirst, stillUnknown, nowKnown]).toStrictEqual([
      404, 404, 200,
    ]);
    expect(
      cores.received.map(({ headers }) => headers.get(routerSecretHeader))
    ).toStrictEqual([
      await secretOf("acme", 3),
      await secretOf("acme", 3),
      await secretOf("acme", 4),
      await secretOf("acme", 3),
    ]);
  });

  it("answers 503 and forwards nothing while its key can't be read", async () => {
    const admin = await routerKeyAdmin();
    await admin.delete(routerKeyId);
    await mapHost("keyless.grasp.test", acme);
    let keyless = 0;
    try {
      keyless = await statusOf("https://keyless.grasp.test/");
    } finally {
      routerKeyId = await admin.create(testRouterKey);
    }

    expect(keyless).toBe(503);
    expect(cores.received).toHaveLength(0);
    // Nothing was cached: with the key back, the host routes.
    await expect(statusOf("https://keyless.grasp.test/")).resolves.toBe(200);
  });
});
