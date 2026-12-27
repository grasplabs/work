/**
 * Core's Durable Object classes as they load on plain workerd: each a shell
 * that loads its class as its first object is made (apps/core/src/
 * platform/lazy-object.ts), bundled split as core is
 * (apps/core/build-steps/bundle.ts). The Workers Vitest pool makes an object
 * inside its first event and loads every lazy import before a test runs, so
 * core's own tests can't show this: a load started outside
 * `blockConcurrencyWhile` passed them all, and woke no object on workerd or
 * on Cloudflare (December 2026).
 */
import { once } from "node:events";
import { writeFileSync } from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { bundleCore } from "../../apps/core/build-steps/bundle.ts";
import { bundledModules } from "./workerd-minified-checks.ts";
import {
  cleanUp,
  serveOnWorkerd,
  storageDir,
  tempDir,
} from "./workerd-test-server.ts";
import type { Served } from "./workerd-test-server.ts";

const lazyObjectModule = path.join(
  import.meta.dirname,
  "../../apps/core/src/platform/lazy-object.ts"
);

/** The Worker: three classes as core exports its own, and a way to reach them. */
const worker = `import { lazyObject } from ${JSON.stringify(lazyObjectModule)};

export class Probe extends lazyObject(async () => await import("./classes.js"), "Probe") {}
export class Bare extends lazyObject(async () => await import("./classes.js"), "Bare") {}
export class Broken extends lazyObject(async () => await import("./broken.js"), "Broken") {}

const settled = async (promise) => {
  try {
    return { ok: (await promise) ?? null };
  } catch (error) {
    return { error: String(error?.message ?? error) };
  }
};

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const name = url.searchParams.get("class");
    if (name === null) {
      return new Response("serving");
    }
    const object = env[name].getByName(url.searchParams.get("id"));
    switch (url.searchParams.get("step")) {
      case "socket":
        return await object.fetch(request);
      case "fetch":
        return Response.json(await settled(object.fetch("http://object/").then((response) => response.text())));
      case "object":
        return Response.json(await settled(Promise.resolve(object.object)));
      case "made":
        return Response.json(await settled(object.made()));
      default:
        return Response.json(await settled(object[url.searchParams.get("step")]()));
    }
  },
};
`;

/**
 * The classes the shells load. Probe blocks in its constructor, keeps a
 * private field, takes requests, sockets and alarms, and has a method of
 * its superclass; Bare has neither an alarm nor a socket's handlers. Each
 * event an object takes is written down, in order.
 */
const classes = `import { DurableObject } from "cloudflare:workers";

const noted = async (storage, event) => {
  const events = [...((await storage.get("events")) ?? []), event];
  await storage.put("events", events);
  return events;
};

class Base extends DurableObject {
  async events() {
    return (await this.ctx.storage.get("events")) ?? [];
  }
}

export class Probe extends Base {
  #ready = false;

  constructor(ctx, env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      await noted(ctx.storage, "made");
      await scheduler.wait(20);
      this.#ready = true;
    });
  }

  async ready() {
    return this.#ready;
  }

  async arm() {
    await noted(this.ctx.storage, "armed");
    await this.ctx.storage.setAlarm(Date.now() + 100);
  }

  async alarm() {
    await noted(this.ctx.storage, this.#ready ? "alarm" : "alarm before ready");
    console.log("probe alarm ran");
  }

  async fetch(request) {
    if (request.headers.get("Upgrade") === "websocket") {
      await noted(this.ctx.storage, "socket");
      const [client, server] = Object.values(new WebSocketPair());
      this.ctx.acceptWebSocket(server);
      return new Response(null, { status: 101, webSocket: client });
    }
    await noted(this.ctx.storage, "request");
    return new Response(this.#ready ? "ready" : "not ready");
  }

  async webSocketMessage(socket, message) {
    const events = await noted(this.ctx.storage, this.#ready ? "message" : "message before ready");
    socket.send(JSON.stringify(events));
  }
}

export class Bare extends DurableObject {
  async arm() {
    await this.ctx.storage.setAlarm(Date.now() + 100);
  }

  async alarmAt() {
    return await this.ctx.storage.getAlarm();
  }

  fetch() {
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);
    return new Response(null, { status: 101, webSocket: client });
  }
}
`;

/** A chunk that fails as it loads. */
const broken = `throw new Error("A chunk failed as it loaded");
export class Broken {}
`;

const answerSchema = z.union([
  z.object({ ok: z.unknown() }),
  z.object({ error: z.string() }),
]);

/** The Worker, bundled split as core is, in a directory of its own. */
const bundled = async (): Promise<string> => {
  const source = tempDir();
  writeFileSync(path.join(source, "worker.js"), worker);
  writeFileSync(path.join(source, "classes.js"), classes);
  writeFileSync(path.join(source, "broken.js"), broken);
  const out = path.join(tempDir(), "bundle");
  await bundleCore(out, { entry: path.join(source, "worker.js") });
  return out;
};

/** A workerd serving the bundle `out`, its objects on `storage`. */
const serve = async (out: string, storage: string): Promise<Served> =>
  await serveOnWorkerd(
    out,
    (address) => `using Workerd = import "/workerd/workerd.capnp";

const config :Workerd.Config = (
  services = [
    (name = "test", worker = (
      modules = [(name = "index.js", esModule = embed "index.js"), ${bundledModules(out).join(", ")}],
      compatibilityDate = "2026-09-15",
      durableObjectNamespaces = [
        (className = "Probe", uniqueKey = "Probe", enableSql = true),
        (className = "Bare", uniqueKey = "Bare", enableSql = true),
        (className = "Broken", uniqueKey = "Broken", enableSql = true),
      ],
      durableObjectStorage = (localDisk = "storage"),
      bindings = [
        (name = "Probe", durableObjectNamespace = "Probe"),
        (name = "Bare", durableObjectNamespace = "Bare"),
        (name = "Broken", durableObjectNamespace = "Broken"),
      ],
    )),
    (name = "storage", disk = (path = "${storage}", writable = true)),
  ],
  sockets = [(name = "http", address = "${address}", http = (), service = "test")],
);
`
  );

/** What `step` of the object `id` of class `name` answered. */
const stepOf = async (
  { url }: Served,
  name: string,
  id: string,
  step: string
): Promise<z.infer<typeof answerSchema>> => {
  const response = await fetch(
    `${url}?${new URLSearchParams({ class: name, id, step }).toString()}`
  );
  return answerSchema.parse(await response.json());
};

/** A socket to the object `id` of class `name`, open. */
const socketTo = async (
  { url }: Served,
  name: string,
  id: string
): Promise<WebSocket> => {
  const socket = new WebSocket(
    `${url.replace("http", "ws")}?${new URLSearchParams({ class: name, id, step: "socket" }).toString()}`
  );
  await once(socket, "open");
  return socket;
};

describe("a Durable Object class of core's on plain workerd", () => {
  afterEach(() => {
    cleanUp();
  });

  it("loads its class as its first object is made, the class's own block done, for two objects woken at once", async () => {
    const served = await serve(await bundled(), storageDir());

    const [a, b] = await Promise.all([
      stepOf(served, "Probe", "a", "ready"),
      stepOf(served, "Probe", "b", "ready"),
    ]);
    const events = await stepOf(served, "Probe", "a", "events");

    expect({ a, b, events }).toStrictEqual({
      a: { ok: true },
      b: { ok: true },
      events: { ok: ["made"] },
    });
  });

  it("takes a request as a cold object's first event", async () => {
    const served = await serve(await bundled(), storageDir());

    const answered = await stepOf(served, "Probe", "a", "fetch");

    expect(answered).toStrictEqual({ ok: "ready" });
  });

  it("takes an alarm as a cold object's first event", async () => {
    const out = await bundled();
    const storage = storageDir();
    const before = await serve(out, storage);
    await stepOf(before, "Probe", "a", "arm");
    await before.stop();

    // Nothing reaches the object until its alarm ran.
    const after = await serve(out, storage);
    await vi.waitFor(() => {
      expect(after.logs()).toContain("probe alarm ran");
    });

    await expect(stepOf(after, "Probe", "a", "events")).resolves.toStrictEqual({
      ok: ["made", "armed", "made", "alarm"],
    });
  });

  it("takes a socket's message on the object made before its class loaded", async () => {
    const served = await serve(await bundled(), storageDir());
    const socket = await socketTo(served, "Probe", "a");

    socket.send("hello");
    const received: unknown[] = await once(socket, "message");
    const [event] = received;
    socket.close();
    const answer: unknown =
      typeof event === "object" && event !== null
        ? Reflect.get(event, "data")
        : undefined;

    expect(JSON.parse(String(answer))).toStrictEqual([
      "made",
      "socket",
      "message",
    ]);
  });

  it("fails each call of a class that won't load, with its error, and leaves another class working", async () => {
    const served = await serve(await bundled(), storageDir());

    const [first, probe] = await Promise.all([
      stepOf(served, "Broken", "a", "ready"),
      stepOf(served, "Probe", "a", "ready"),
    ]);
    const again = await stepOf(served, "Broken", "a", "ready");

    expect({ first, again, probe }).toStrictEqual({
      first: { error: "A chunk failed as it loaded" },
      again: { error: "A chunk failed as it loaded" },
      probe: { ok: true },
    });
  });

  it("keeps the shell's own fields out of reach of a call", async () => {
    const served = await serve(await bundled(), storageDir());
    await stepOf(served, "Probe", "a", "ready");

    const object = await stepOf(served, "Probe", "a", "object");
    const made = await stepOf(served, "Probe", "a", "made");

    expect({ object: "error" in object, made: "error" in made }).toStrictEqual({
      object: true,
      made: true,
    });
  });

  it("drops a socket's message and logs an alarm of a class with no handler for it, as the runtime does", async () => {
    const served = await serve(await bundled(), storageDir());
    const socket = await socketTo(served, "Bare", "a");
    socket.send("hello");
    await stepOf(served, "Bare", "a", "arm");
    await vi.waitFor(() => {
      expect(served.logs()).toContain("object.alarm_unhandled");
    });

    const alarmAt = await stepOf(served, "Bare", "a", "alarmAt");
    socket.close();

    expect({
      alarmAt,
      refused: served.logs().includes("has no method"),
    }).toStrictEqual({ alarmAt: { ok: null }, refused: false });
  });
});
