import {
  deriveRouterSecret,
  routerClientIpHeader,
  routerSecretHeader,
} from "@grasp-os/shared/router";
import { env, exports } from "cloudflare:workers";
import { afterEach, beforeAll, describe, expect, it, vi } from "vite-plus/test";

import worker from "../src/index.ts";
import {
  fakeCores,
  mapHost,
  routerKeyAdmin,
  testRouterKey,
} from "./fixtures.ts";

const acme = {
  clientId: "acme",
  coreUrl: "https://grasp-os-core.acme.workers.dev",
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

// The route cache lives for the isolate, across tests: each test uses
// hostnames of its own.
describe("router", () => {
  const cores = fakeCores();
  let routerKeyId = "";

  beforeAll(async () => {
    const admin = await routerKeyAdmin();
    routerKeyId = await admin.create(testRouterKey);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("forwards a client's hostname to its core, with the client's router secret", async () => {
    await mapHost("acme.joingrasp.app", acme);

    const response = await exports.default.fetch(
      "https://acme.joingrasp.app/api/things?page=2",
      {
        method: "POST",
        headers: { "content-type": "application/json", cookie: "a=b" },
        body: '{"name":"x"}',
      }
    );

    await expect(response.text()).resolves.toBe(
      "core at grasp-os-core.acme.workers.dev"
    );
    expect(cores.received).toMatchObject([
      {
        url: "https://grasp-os-core.acme.workers.dev/api/things?page=2",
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

  it("routes only hosts below its stage's client domain, never another domain's its map still holds", async () => {
    // A host of the domain the platform left, and one of an unrelated
    // domain, each still in the shared map.
    await mapHost("acme.ongrasp.app", acme);
    await mapHost("acme.elsewhere.example", acme);
    await mapHost("kept.joingrasp.app", acme);

    expect({
      leftBehind: await statusOf("https://acme.ongrasp.app/"),
      elsewhere: await statusOf("https://acme.elsewhere.example/"),
      own: await statusOf("https://kept.joingrasp.app/"),
      forwarded: cores.received.length,
    }).toStrictEqual({
      leftBehind: 404,
      elsewhere: 404,
      own: 200,
      forwarded: 1,
    });
  });

  it("looks a hostname up however the request cases it", async () => {
    await mapHost("mixed.joingrasp.app", acme);

    await expect(statusOf("https://MiXeD.JoinGrasp.APP./")).resolves.toBe(200);
    expect(cores.received).toHaveLength(1);
  });

  it("gives each client its own secret, and a new one per generation", async () => {
    await Promise.all([
      mapHost("one.joingrasp.app", { ...acme, clientId: "one" }),
      mapHost("two.joingrasp.app", { ...acme, clientId: "two" }),
      mapHost("next.joingrasp.app", {
        ...acme,
        clientId: "one",
        generation: 4,
      }),
    ]);

    await Promise.all(
      ["one", "two", "next"].map(
        async (host) =>
          await exports.default.fetch(`https://${host}.joingrasp.app/`)
      )
    );

    const secrets = new Set(
      cores.received.map(({ headers }) => headers.get(routerSecretHeader))
    );
    expect(secrets.size).toBe(3);
  });

  it("replaces a router secret the caller sent with the client's own", async () => {
    await mapHost("spoof.joingrasp.app", acme);

    await exports.default.fetch("https://spoof.joingrasp.app/", {
      headers: { [routerSecretHeader]: "guessed" },
    });

    expect(cores.received[0]?.headers.get(routerSecretHeader)).toBe(
      await secretOf("acme", 3)
    );
  });

  it("tells core the client's IP as Cloudflare saw it, and not the client's Host", async () => {
    await mapHost("client-ip.joingrasp.app", acme);

    await exports.default.fetch("https://client-ip.joingrasp.app/", {
      headers: {
        host: "other.joingrasp.app",
        "cf-connecting-ip": "192.0.2.10",
        [routerClientIpHeader]: "198.51.100.1",
      },
    });
    await exports.default.fetch("https://client-ip.joingrasp.app/", {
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
    await expect(statusOf("https://nobody.joingrasp.app/")).resolves.toBe(404);
    expect(cores.received).toHaveLength(0);
  });

  it("forwards only to an https workers.dev origin, for a well-formed entry", async () => {
    const refused = [
      { coreUrl: "http://grasp-os-core.acme.workers.dev" },
      { coreUrl: "https://evil.example.com" },
      { coreUrl: "https://grasp-os-core.acme.workers.dev.evil.example.com" },
      { coreUrl: "https://workers.dev" },
      { coreUrl: "https://grasp-os-core.acme.workers.dev:8443" },
      { coreUrl: "https://someone@grasp-os-core.acme.workers.dev" },
      { coreUrl: "https://grasp-os-core.acme.workers.dev/elsewhere" },
      { coreUrl: "https://grasp-os-core.acme.workers.dev/?x=1" },
      { coreUrl: "not a url" },
      { clientId: "a:b" },
      { generation: -1 },
    ];
    await Promise.all(
      refused.map(async (change, index) => {
        await mapHost(`bad-${index}.joingrasp.app`, { ...acme, ...change });
      })
    );

    const statuses = await Promise.all(
      refused.map(
        async (_, index) =>
          await statusOf(`https://bad-${index}.joingrasp.app/`)
      )
    );

    expect(new Set(statuses)).toStrictEqual(new Set([404]));
    expect(cores.received).toHaveLength(0);
  });

  it("hands core's redirects back instead of following them", async () => {
    await mapHost("redirect.joingrasp.app", acme);
    cores.answerWith(
      () =>
        new Response(null, {
          status: 302,
          headers: { location: "https://login.example.com/authorize" },
        })
    );

    // The test's own call mustn't follow the redirect either.
    const response = await exports.default.fetch(
      "https://redirect.joingrasp.app/",
      { redirect: "manual" }
    );

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(
      "https://login.example.com/authorize"
    );
    expect(cores.received).toMatchObject([{ redirect: "manual" }]);
  });

  it("passes WebSocket upgrades through to core", async () => {
    await mapHost("socket.joingrasp.app", acme);

    const response = await exports.default.fetch(
      "https://socket.joingrasp.app/rpc",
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
    await mapHost("down.joingrasp.app", acme);
    cores.answerWith(() => {
      throw new Error("connection refused");
    });

    await expect(statusOf("https://down.joingrasp.app/")).resolves.toBe(502);
  });

  it("logs only the kind of a failed forward, never its message or stack", async () => {
    await mapHost("leaky.joingrasp.app", acme);
    const target =
      "https://grasp-os-core.acme.workers.dev/api/auth/sso/callback/entra?code=secret-code&state=secret-state";
    cores.answerWith(() => {
      throw new TypeError(`fetch to ${target} failed`);
    });
    const logged: unknown[] = [];
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      logged.push(...args);
    });

    await statusOf("https://leaky.joingrasp.app/api/auth/sso/callback/entra");

    const text = JSON.stringify(logged);
    expect(logged).toStrictEqual([
      {
        event: "router.forward_failed",
        host: "leaky.joingrasp.app",
        errorName: "TypeError",
      },
    ]);
    expect(text).not.toContain("secret-code");
    expect(text).not.toContain("workers.dev");
  });

  it("keeps what it read from the map for 30 seconds, found or not", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await mapHost("cached.joingrasp.app", acme);
    await statusOf("https://cached.joingrasp.app/");
    const unknownFirst = await statusOf("https://late.joingrasp.app/");

    await mapHost("cached.joingrasp.app", { ...acme, generation: 4 });
    await mapHost("late.joingrasp.app", acme);
    vi.setSystemTime(Date.now() + 29_000);
    await statusOf("https://cached.joingrasp.app/");
    const stillUnknown = await statusOf("https://late.joingrasp.app/");

    vi.setSystemTime(Date.now() + 2000);
    await statusOf("https://cached.joingrasp.app/");
    const nowKnown = await statusOf("https://late.joingrasp.app/");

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
    await mapHost("keyless.joingrasp.app", acme);
    let keyless = 0;
    try {
      keyless = await statusOf("https://keyless.joingrasp.app/");
    } finally {
      routerKeyId = await admin.create(testRouterKey);
    }

    expect(keyless).toBe(503);
    expect(cores.received).toHaveLength(0);
    // Nothing was cached: with the key back, the host routes.
    await expect(statusOf("https://keyless.joingrasp.app/")).resolves.toBe(200);
  });
});
