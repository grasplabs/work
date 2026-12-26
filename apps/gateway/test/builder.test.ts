import { npmRegistryOrigin } from "@grasp-os/shared/dependencies";
import { packageBuilderContract } from "@grasp-os/shared/packages";
import {
  createExecutionContext,
  runInDurableObject,
  waitOnExecutionContext,
} from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { Builder } from "../src/builder.ts";
import { rateLimiter } from "./rate-limiter.ts";

// The gateway's package builder (src/builder.ts), from outside its
// container, which no test runs: the ways in it refuses, and the package
// store its container fetches from. The ways it can fail, tried here:
// 1. Something but a build or types request, or a caller the deployer
//    didn't bind (no organization), reaches the builder's container; or
//    asking which builder runs starts one.
// 1a. One organization's builds, by abuse or a bug, start containers
//    without end, or hold back another organization's.
// 1b. A gateway deployed without its builder's version, or between core's
//    asking for it and its build, has core keep a build under a version
//    that isn't the builder's.
// 2. The store serves a tarball that isn't the version the build asked
//    for: one whose bytes don't match the integrity named, one kept for
//    another package under the same integrity, or one a path that isn't a
//    tarball's names; or keeps such a one for later builds.
// 3. The store holds a large or unmeasured registry answer in the
//    gateway's memory (which connect and mail share).
// 4. A failure of the bucket, which may pass, becomes a refusal kept for
//    good; or a cold tarball reaches the builder only once it is saved,
//    so the builder's progress rule cuts a large one.
// 5. A container lost before it answers is a failure of the gateway's
//    rather than the builder unavailable, or its log names no organization.
// 6. A container outlives its answer, or is stopped before its answer has
//    been read from it to its end.
// 7. A kept build is served for another request, another path or another
//    builder's version; or a build is kept that isn't the same every time
//    (a refusal, a build with an entry too large, a failure), or kept cut
//    short (its answer cancelled or shorter than it said), so every
//    organization asking the same is answered wrong for good; or the
//    gateway's own marks reach core.
// 8. A request too large, or one that isn't a build, starts a container
//    or counts towards an organization's builds.

/** A tarball's bytes and their integrity, as a lock names it. */
const tarball = async (text: string) => {
  const bytes = new TextEncoder().encode(text);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-512", bytes));
  return {
    bytes,
    integrity: `sha512-${btoa(String.fromCodePoint(...digest))}`,
  };
};

/** The key the store keeps package `name`@`version` of `integrity` by. */
const keyOf = (name: string, version: string, integrity: string): string =>
  `npm/${name}/${version}/${Array.from(
    Uint8Array.from(
      atob(integrity.slice("sha512-".length)),
      (char) => char.codePointAt(0) ?? 0
    ),
    (byte) => byte.toString(16).padStart(2, "0")
  ).join("")}`;

const store = async (path: string, init: RequestInit = {}) =>
  await exports.PackageStore.fetch(`http://packages.internal${path}`, init);

/** The status `answer` comes back with. */
const statusOf = async (answer: Promise<Response>): Promise<number> => {
  const { status } = await answer;
  return status;
};

/**
 * A stand-in for the platform's container, its builder answering a build
 * with `build`, each call it takes listed; `destroyed` settles when it is
 * first destroyed, which ends its answer where it is, as a destroyed
 * container's does.
 */
const standIn = (build: () => Promise<Response>) => {
  const calls: string[] = [];
  const { promise: destroyed, resolve } = Promise.withResolvers<boolean>();
  const stopped = new AbortController();
  return {
    calls,
    destroyed,
    running: false,
    images: { builder: "image" },
    interceptOutboundHttp: async () => {
      await Promise.resolve();
    },
    start: () => {
      calls.push("start");
    },
    destroy: async () => {
      calls.push("destroy");
      stopped.abort(new Error("The container was destroyed."));
      resolve(true);
      await Promise.resolve();
    },
    getTcpPort: () => ({
      fetch: async (url: string | Request) => {
        const { pathname } = new URL(url instanceof Request ? url.url : url);
        calls.push(pathname === "/health" ? "health" : "build");
        if (pathname === "/health") {
          return new Response("ok");
        }
        const answer = await build();
        const ended = new TransformStream<Uint8Array, Uint8Array>({
          start: (controller) => {
            stopped.signal.addEventListener("abort", () => {
              controller.error(stopped.signal.reason);
            });
          },
        });
        return new Response(answer.body?.pipeThrough(ended) ?? null, answer);
      },
    }),
  };
};

/**
 * The entrypoint as a core's binding naming `organization` reaches it,
 * held to `limiter`, its builder objects answering at once, the
 * organization of each request they take listed in `reached`, deployed
 * with `version`, each answer `answer`, what it waits for in `ctx`.
 */
const builderFor = (
  organization: string,
  limiter: ReturnType<typeof rateLimiter>,
  reached: string[],
  version = "the builder's version",
  answer = (): Response => new Response("built"),
  ctx = createExecutionContext()
): Builder => {
  const answering = new Proxy(env.BUILDERS, {
    get: (target, key): unknown => {
      if (key === "get") {
        return () => ({
          fetch: async (request: Request) => {
            reached.push(request.headers.get("x-grasp-organization") ?? "");
            return await Promise.resolve(answer());
          },
        });
      }
      const value: unknown = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  Object.defineProperty(ctx, "props", { value: { organization } });
  return new Builder(ctx, {
    BUILDERS: answering,
    BUILD_LIMIT: limiter,
    PACKAGES: env.PACKAGES,
    BUILDER_VERSION: version,
    DURABLE_OBJECT_JURISDICTION: "none",
  });
};

/** A lock of no packages, its ranges naming `asked` (which tells one request from another). */
const lockAsking = (asked: string) => ({
  lockfileVersion: 2,
  registry: npmRegistryOrigin,
  requested: { [asked]: "^1.0.0" },
  direct: {},
  packages: {},
});

/** A build (`/build`) or types request (`/types`) as core sends it, its lock asking for `asked`. */
const requestBody = (pathname: string, asked: string): object =>
  pathname === "/types"
    ? {
        contract: packageBuilderContract,
        lock: lockAsking(asked),
        types: { direct: {}, packages: {} },
      }
    : {
        contract: packageBuilderContract,
        lock: lockAsking(asked),
        target: "browser",
        imports: {},
      };

/** `requestBody` as JSON. */
const bodyOf = (pathname: string, asked: string): string =>
  JSON.stringify(requestBody(pathname, asked));

/** One build (`/build`) or types request (`/types`), as core sends it. */
const buildRequest = (pathname = "/build", asked = "something"): Request =>
  new Request(`http://builder${pathname}`, {
    method: "POST",
    body: bodyOf(pathname, asked),
  });

/** A builder object's answer of a build made whole: `text`, marked one the gateway may keep, its length stated. */
const builtWhole = (text: string) => (): Response =>
  new Response(text, {
    headers: {
      "content-type": "application/octet-stream",
      "x-builder-cacheable": "true",
      "x-answer-length": String(new TextEncoder().encode(text).byteLength),
    },
  });

/** `container` as builder object `name`'s, asked one build: its answer's status, body as `read` reads it, and log header. */
const askedWith = async (
  name: string,
  container: object,
  read = async (answer: Response): Promise<string> => await answer.text()
) => {
  const stub = env.BUILDERS.get(env.BUILDERS.idFromName(name));
  return await runInDurableObject(stub, async (instance, state) => {
    Object.defineProperty(state, "container", { value: container });
    const answer = await instance.fetch(
      new Request("http://builder/build", {
        method: "POST",
        headers: { "x-grasp-organization": "acme" },
        body: "{}",
      })
    );
    return {
      status: answer.status,
      body: await read(answer),
      header: answer.headers.get("x-builder-log"),
      cacheable: answer.headers.get("x-builder-cacheable"),
    };
  });
};

/**
 * A build asked through the way in, its builder object's container
 * `container`, its asker going once `reached` settles: the status
 * it was answered with.
 */
const goneWhile = async (
  name: string,
  container: object,
  reached: Promise<null>
): Promise<number> => {
  const objects = new Proxy(env.BUILDERS, {
    get: (target, key): unknown => {
      if (key === "get") {
        return () => ({
          fetch: async (request: Request) => {
            // Its body read here and the answer's there, and its asker's
            // going told by a promise: each made again in its own object's
            // context, as the stub between them would.
            const body = await request.text();
            const gone = Promise.withResolvers<null>();
            request.signal.addEventListener("abort", () => {
              gone.resolve(null);
            });
            const answer = await runInDurableObject(
              env.BUILDERS.get(env.BUILDERS.idFromName(name)),
              async (instance, state) => {
                Object.defineProperty(state, "container", {
                  value: container,
                });
                const asker = new AbortController();
                void gone.promise.then(() => {
                  asker.abort();
                });
                const answered = await instance.fetch(
                  new Request(request.url, {
                    method: request.method,
                    headers: request.headers,
                    body,
                    signal: asker.signal,
                  })
                );
                return { status: answered.status, text: await answered.text() };
              }
            );
            return new Response(answer.text, { status: answer.status });
          },
        });
      }
      const value: unknown = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const ctx = createExecutionContext();
  Object.defineProperty(ctx, "props", {
    value: { organization: "acme" },
  });
  const builder = new Builder(ctx, {
    BUILDERS: objects,
    BUILD_LIMIT: rateLimiter(20),
    PACKAGES: env.PACKAGES,
    BUILDER_VERSION: "the builder's version",
    DURABLE_OBJECT_JURISDICTION: "none",
  });
  const asker = new AbortController();
  const answering = builder.fetch(
    new Request("http://builder/build", {
      method: "POST",
      body: bodyOf("/build", name),
      signal: asker.signal,
    })
  );
  await reached;
  asker.abort();
  const { status } = await answering;
  return status;
};

/** A container whose builder answers `status`, its log saying `outcome` (and optional `why`), the answer marked by the container itself as one to keep. */
const answeringWith = (status: number, outcome: string, why?: string) =>
  standIn(
    async () =>
      await Promise.resolve(
        new Response(outcome, {
          status,
          headers: {
            "x-builder-cacheable": "true",
            "x-builder-log": JSON.stringify({
              level: "info",
              event: "builder.built",
              outcome,
              ...(why === undefined ? {} : { why }),
            }),
          },
        })
      )
  );

/** The number of promises builder object `name`, its container `container`, has its runtime wait for, each settled, once its answer is read. */
const waitedOn = async (name: string, container: object) =>
  await runInDurableObject(
    env.BUILDERS.get(env.BUILDERS.idFromName(name)),
    async (instance, state) => {
      Object.defineProperty(state, "container", { value: container });
      const waited: Promise<unknown>[] = [];
      vi.spyOn(state, "waitUntil").mockImplementation((promise) => {
        waited.push(promise);
      });
      const answer = await instance.fetch(
        new Request("http://builder/build", {
          method: "POST",
          headers: { "x-grasp-organization": "acme" },
          body: "{}",
        })
      );
      await answer.text();
      await Promise.all(waited);
      return waited.length;
    }
  );

describe("the gateway's package builder", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  describe("its way in", () => {
    const builder = exports.Builder({ props: { organization: "acme" } });

    it("takes only a build or a types request", async () => {
      const post = { method: "POST" };

      await expect(
        Promise.all([
          statusOf(builder.fetch("http://builder/build")),
          statusOf(builder.fetch("http://builder/anything", post)),
          statusOf(builder.fetch("http://builder/health", post)),
          statusOf(builder.fetch("http://builder/version", post)),
        ])
      ).resolves.toStrictEqual([404, 404, 404, 404]);
    });

    it("takes them only from an organization the deployer bound", async () => {
      const unbound = exports.Builder({ props: {} });
      const build = { method: "POST", body: bodyOf("/build", "bound") };

      // Bound, it reaches a builder: none starts in the tests, so it is
      // unavailable, never a failure of the gateway's.
      const bound = await builder.fetch("http://builder/build", build);

      expect({
        unbound: await statusOf(unbound.fetch("http://builder/build", build)),
        unboundVersion: await statusOf(unbound.fetch("http://builder/version")),
        bound: bound.status,
      }).toStrictEqual({
        unbound: 403,
        unboundVersion: 403,
        bound: 503,
      });
    });

    it("answers which builder it runs without starting one", async () => {
      const reached: string[] = [];
      const answer = await builderFor("acme", rateLimiter(20), reached).fetch(
        new Request("http://builder/version")
      );

      expect({
        status: answer.status,
        body: await answer.json(),
        reached,
      }).toStrictEqual({
        status: 200,
        body: { version: "the builder's version" },
        reached: [],
      });
    });

    it("answers nothing but unavailable when deployed without its builder's version, and names the version on each build's answer", async () => {
      const logged = vi.spyOn(console, "error");
      const reached: string[] = [];
      const unversioned = builderFor("acme", rateLimiter(20), reached, "");
      const version = await unversioned.fetch(
        new Request("http://builder/version")
      );
      const build = await unversioned.fetch(buildRequest());
      const types = await builderFor("acme", rateLimiter(20), reached).fetch(
        buildRequest("/types")
      );

      expect({
        version: { status: version.status, body: await version.json() },
        build: build.status,
        types: types.headers.get("x-builder-version"),
        reached,
      }).toStrictEqual({
        version: { status: 503, body: { unavailable: true } },
        build: 503,
        types: "the builder's version",
        reached: ["acme"],
      });
      expect(logged.mock.calls).toStrictEqual([
        [
          expect.objectContaining({
            event: "gateway.builder_no_version",
            organization: "acme",
          }),
        ],
        [
          expect.objectContaining({
            event: "gateway.builder_no_version",
            organization: "acme",
          }),
        ],
      ]);
    });

    it("passes a build's streamed answer on byte for byte, its manifest line and the files' raw bytes after it, naming its version", async () => {
      const encoder = new TextEncoder();
      // A manifest line, then a file's bytes past ASCII, sent in parts.
      const parts = [
        encoder.encode('{"files":[],"entries":{},"refused":{}}\n'),
        encoder.encode('export const v = "é€😀";'),
        new Uint8Array([0xe2, 0x82]),
        new Uint8Array([0xac]),
      ];
      const streaming = builderFor(
        "acme",
        rateLimiter(20),
        [],
        "the builder's version",
        () =>
          new Response(
            new ReadableStream<Uint8Array>({
              start: (controller) => {
                for (const part of parts) {
                  controller.enqueue(part);
                }
                controller.close();
              },
            }),
            { headers: { "content-type": "application/octet-stream" } }
          )
      );
      const answer = await streaming.fetch(buildRequest());
      const sent = new Uint8Array(
        parts.reduce((sum, part) => sum + part.byteLength, 0)
      );
      let at = 0;
      for (const part of parts) {
        sent.set(part, at);
        at += part.byteLength;
      }

      expect({
        status: answer.status,
        type: answer.headers.get("content-type"),
        version: answer.headers.get("x-builder-version"),
        bytes: [...new Uint8Array(await answer.arrayBuffer())],
      }).toStrictEqual({
        status: 200,
        type: "application/octet-stream",
        version: "the builder's version",
        bytes: [...sent],
      });
    });

    it("holds an organization to twenty builds and types requests a minute together, refusing the next as unavailable, and no other organization", async () => {
      // Cloudflare's limit, twenty a minute as wrangler.jsonc sets it.
      const limiter = rateLimiter(20);
      const reached: string[] = [];
      const acme = builderFor("acme", limiter, reached);
      // Asking the version, again and again, counts towards nothing.
      const versions = await Promise.all(
        Array.from({ length: 5 }, async () => {
          const { status } = await acme.fetch(
            new Request("http://builder/version")
          );
          return status;
        })
      );
      const twenty = await Promise.all(
        Array.from({ length: 20 }, async (_, at) => {
          const { status } = await acme.fetch(
            buildRequest(at % 2 === 0 ? "/build" : "/types")
          );
          return status;
        })
      );
      const next = await acme.fetch(buildRequest("/types"));
      const other = await builderFor("globex", limiter, reached).fetch(
        buildRequest()
      );
      limiter.nextWindow();
      const nextMinute = await acme.fetch(buildRequest());

      expect({
        versions,
        twenty,
        next: { status: next.status, body: await next.text() },
        other: other.status,
        nextMinute: nextMinute.status,
        reached: reached.filter((organization) => organization === "acme")
          .length,
      }).toStrictEqual({
        versions: Array.from({ length: 5 }, () => 200),
        twenty: Array.from({ length: 20 }, () => 200),
        next: { status: 429, body: JSON.stringify({ unavailable: true }) },
        other: 200,
        nextMinute: 200,
        reached: 21,
      });
    });

    it("answers a builder object that fails (reset under its request) as unavailable", async () => {
      const ctx = createExecutionContext();
      Object.defineProperty(ctx, "props", { value: { organization: "acme" } });
      // The tests' namespace, its objects' fetch failing as a reset one's does.
      const failing = new Proxy(env.BUILDERS, {
        get: (target, key): unknown =>
          key === "get"
            ? () => ({
                fetch: async () => {
                  await Promise.resolve();
                  throw new Error("The Durable Object was reset.");
                },
              })
            : Reflect.get(target, key),
      });
      const entry = new Builder(ctx, {
        BUILDERS: failing,
        BUILD_LIMIT: rateLimiter(20),
        PACKAGES: env.PACKAGES,
        BUILDER_VERSION: "the builder's version",
        DURABLE_OBJECT_JURISDICTION: "none",
      });
      const answer = await entry.fetch(buildRequest("/build", "reset"));

      expect(answer.status).toBe(503);
      await expect(answer.json()).resolves.toStrictEqual({ unavailable: true });
    });
  });

  describe("its kept builds", () => {
    it("keeps a build's answer once it has passed whole, and answers the same request from any organization from it, starting no builder and counting no build", async () => {
      const reached: string[] = [];
      const ctx = createExecutionContext();
      const first = await builderFor(
        "acme",
        rateLimiter(20),
        reached,
        "the builder's version",
        builtWhole("the built answer"),
        ctx
      ).fetch(buildRequest("/build", "kept"));
      const firstRead = {
        status: first.status,
        body: await first.text(),
        marks: [
          first.headers.get("x-builder-cacheable"),
          first.headers.get("x-answer-length"),
        ],
        version: first.headers.get("x-builder-version"),
      };
      await waitOnExecutionContext(ctx);
      // Another organization, every build of its minute spent, its
      // request's keys in another order: the same request.
      const again = await builderFor(
        "globex",
        rateLimiter(0),
        reached,
        "the builder's version",
        builtWhole("never asked for")
      ).fetch(
        new Request("http://builder/build", {
          method: "POST",
          body: JSON.stringify(
            Object.fromEntries(
              Object.entries(requestBody("/build", "kept")).toReversed()
            )
          ),
        })
      );

      expect({
        first: firstRead,
        again: {
          status: again.status,
          body: await again.text(),
          type: again.headers.get("content-type"),
          version: again.headers.get("x-builder-version"),
        },
        reached,
      }).toStrictEqual({
        first: {
          status: 200,
          body: "the built answer",
          marks: [null, null],
          version: "the builder's version",
        },
        again: {
          status: 200,
          body: "the built answer",
          type: "application/octet-stream",
          version: "the builder's version",
        },
        reached: ["acme"],
      });
    });

    it("serves a kept build for nothing but the same request, path and builder's version", async () => {
      const reached: string[] = [];
      const ctx = createExecutionContext();
      const keeping = builderFor(
        "acme",
        rateLimiter(20),
        reached,
        "the builder's version",
        builtWhole("kept"),
        ctx
      );
      const kept = await keeping.fetch(buildRequest("/build", "first"));
      await kept.text();
      await waitOnExecutionContext(ctx);
      const answers = await Promise.all(
        [
          builderFor(
            "acme",
            rateLimiter(20),
            reached,
            "the builder's version",
            builtWhole("another request")
          ).fetch(buildRequest("/build", "second")),
          builderFor(
            "acme",
            rateLimiter(20),
            reached,
            "the builder's version",
            builtWhole("another path")
          ).fetch(buildRequest("/types", "first")),
          builderFor(
            "acme",
            rateLimiter(20),
            reached,
            "the next builder's version",
            builtWhole("another builder")
          ).fetch(buildRequest("/build", "first")),
        ].map(async (answering) => {
          const answer = await answering;
          return await answer.text();
        })
      );

      expect({ answers, reached: reached.length }).toStrictEqual({
        answers: ["another request", "another path", "another builder"],
        reached: 4,
      });
    });

    it("never keeps a refusal, a build too large, an answer of no stated length or one shorter or longer than it said", async () => {
      const encoder = new TextEncoder();
      const answers: Record<string, () => Response> = {
        // Marked by the builder's container itself: the gateway's own
        // check of the status holds.
        refusal: () =>
          Response.json(
            { refusal: "too large", final: true },
            {
              status: 422,
              headers: {
                "x-builder-cacheable": "true",
                "x-answer-length": "38",
              },
            }
          ),
        "too large": () =>
          new Response("an entry refused", {
            headers: { "x-answer-length": "16" },
          }),
        "no length": () =>
          new Response("built", {
            headers: { "x-builder-cacheable": "true" },
          }),
        short: () =>
          new Response(encoder.encode("half"), {
            headers: {
              "x-builder-cacheable": "true",
              "x-answer-length": "8",
            },
          }),
        "long chunk": () =>
          new Response(encoder.encode("more than eight"), {
            headers: {
              "x-builder-cacheable": "true",
              "x-answer-length": "8",
            },
          }),
        "long trailing": () =>
          new Response(
            new ReadableStream<Uint8Array>({
              start: (controller) => {
                controller.enqueue(encoder.encode("12345678"));
                controller.enqueue(encoder.encode("9"));
                controller.close();
              },
            }),
            {
              headers: {
                "x-builder-cacheable": "true",
                "x-answer-length": "8",
              },
            }
          ),
      };
      const seen: Record<string, unknown> = {};
      for (const [asked, answer] of Object.entries(answers)) {
        const reached: string[] = [];
        const ctx = createExecutionContext();
        // oxlint-disable-next-line no-await-in-loop -- one case at a time
        const first = await builderFor(
          "acme",
          rateLimiter(20),
          reached,
          "the builder's version",
          answer,
          ctx
        ).fetch(buildRequest("/build", asked.replace(" ", "-")));
        // oxlint-disable-next-line no-await-in-loop -- as above
        const read = await first.text().catch((error: unknown) => {
          if (error instanceof Error) {
            return error.message;
          }
          throw error;
        });
        // oxlint-disable-next-line no-await-in-loop -- as above
        await waitOnExecutionContext(ctx);
        // oxlint-disable-next-line no-await-in-loop -- as above
        const again = await builderFor(
          "acme",
          rateLimiter(20),
          reached,
          "the builder's version",
          builtWhole("built again")
        ).fetch(buildRequest("/build", asked.replace(" ", "-")));
        seen[asked] = {
          status: first.status,
          read,
          // oxlint-disable-next-line no-await-in-loop -- as above
          again: await again.text(),
          reached: reached.length,
        };
      }

      expect(seen).toStrictEqual({
        refusal: {
          status: 422,
          read: JSON.stringify({ refusal: "too large", final: true }),
          again: "built again",
          reached: 2,
        },
        "too large": {
          status: 200,
          read: "an entry refused",
          again: "built again",
          reached: 2,
        },
        "no length": {
          status: 200,
          read: "built",
          again: "built again",
          reached: 2,
        },
        short: {
          status: 200,
          read: "The builder sent 4 of 8 bytes.",
          again: "built again",
          reached: 2,
        },
        "long chunk": {
          status: 200,
          read: "The builder sent more than 8 bytes.",
          again: "built again",
          reached: 2,
        },
        "long trailing": {
          status: 200,
          read: "The builder sent more than 8 bytes.",
          again: "built again",
          reached: 2,
        },
      });
    });

    it("keeps nothing of an answer its reader cancels part-way", async () => {
      const { readable, writable } = new TransformStream<Uint8Array>();
      const sending = writable.getWriter();
      const reached: string[] = [];
      const ctx = createExecutionContext();
      const answer = await builderFor(
        "acme",
        rateLimiter(20),
        reached,
        "the builder's version",
        () =>
          new Response(readable, {
            headers: {
              "x-builder-cacheable": "true",
              "x-answer-length": "8",
            },
          }),
        ctx
      ).fetch(buildRequest("/build", "cancelled"));
      const reader = answer.body?.getReader();
      const sent = sending.write(new TextEncoder().encode("half"));
      const half = await reader?.read();
      await sent;
      await reader?.cancel();
      await waitOnExecutionContext(ctx);
      const again = await builderFor(
        "acme",
        rateLimiter(20),
        reached,
        "the builder's version",
        builtWhole("built again")
      ).fetch(buildRequest("/build", "cancelled"));

      expect({
        half:
          half?.value instanceof Uint8Array
            ? new TextDecoder().decode(half.value)
            : undefined,
        again: await again.text(),
        reached: reached.length,
      }).toStrictEqual({ half: "half", again: "built again", reached: 2 });
    });

    it("keeps nothing when its reader cancels while awaiting EOF after length bytes", async () => {
      const { readable, writable } = new TransformStream<Uint8Array>();
      const sending = writable.getWriter();
      const reached: string[] = [];
      const ctx = createExecutionContext();
      const answer = await builderFor(
        "acme",
        rateLimiter(20),
        reached,
        "the builder's version",
        () =>
          new Response(readable, {
            headers: {
              "x-builder-cacheable": "true",
              "x-answer-length": "8",
            },
          }),
        ctx
      ).fetch(buildRequest("/build", "cancelled-at-eof"));
      const reader = answer.body?.getReader();
      const sent = sending.write(new TextEncoder().encode("12345678"));
      const first = await reader?.read();
      await sent;
      // Start awaiting EOF before cancelling: the upstream never closes.
      const pendingEof = reader?.read();
      await reader?.cancel();
      await pendingEof;
      await waitOnExecutionContext(ctx);
      const again = await builderFor(
        "acme",
        rateLimiter(20),
        reached,
        "the builder's version",
        builtWhole("built again")
      ).fetch(buildRequest("/build", "cancelled-at-eof"));

      expect({
        first:
          first?.value instanceof Uint8Array
            ? new TextDecoder().decode(first.value)
            : undefined,
        again: await again.text(),
        reached: reached.length,
      }).toStrictEqual({
        first: "12345678",
        again: "built again",
        reached: 2,
      });
    });

    it("answers a build from its builder when the bucket fails to give a kept one: the bucket is only a cache", async () => {
      vi.spyOn(env.PACKAGES, "get").mockRejectedValue(
        new Error("R2 is unavailable.")
      );
      const reached: string[] = [];
      const answer = await builderFor(
        "acme",
        rateLimiter(20),
        reached,
        "the builder's version",
        builtWhole("built")
      ).fetch(buildRequest("/build", "bucket-down"));

      expect({
        status: answer.status,
        body: await answer.text(),
        reached,
      }).toStrictEqual({ status: 200, body: "built", reached: ["acme"] });
    });

    it("refuses a request past the builder's size, or one that isn't a build or types request, before a builder starts or a build counts", async () => {
      const reached: string[] = [];
      // One build a minute: what is refused must not spend it.
      const builder = builderFor("acme", rateLimiter(1), reached);
      const post = async (pathname: string, body: string) =>
        await builder.fetch(
          new Request(`http://builder${pathname}`, { method: "POST", body })
        );
      const refusals = await Promise.all(
        [
          post("/build", "x".repeat(4 * 1024 * 1024 + 1)),
          post("/build", "not JSON"),
          post("/build", "{}"),
          post("/types", bodyOf("/build", "a build sent as types")),
        ].map(async (answering) => {
          const answer = await answering;
          const body: unknown = await answer.json();
          const error =
            typeof body === "object" && body !== null
              ? String(Reflect.get(body, "error"))
              : "";
          return [answer.status, error.split(":")[0]];
        })
      );
      const build = await post("/build", bodyOf("/build", "fits"));

      expect({ refusals, build: build.status, reached }).toStrictEqual({
        refusals: [
          [413, "The request is too large."],
          [400, "The request isn't JSON."],
          [400, "The request isn't a build"],
          [400, "The request isn't a types request"],
        ],
        build: 200,
        reached: ["acme"],
      });
    });
  });

  describe("its package store", () => {
    it("serves a kept tarball by the integrity the build names", async () => {
      const { bytes, integrity } = await tarball("left-pad 1.3.0");
      await env.PACKAGES.put(keyOf("left-pad", "1.3.0", integrity), bytes);
      const served = await store("/left-pad/-/left-pad-1.3.0.tgz", {
        headers: { "x-integrity": integrity },
      });

      expect({
        status: served.status,
        length: served.headers.get("x-length"),
      }).toStrictEqual({ status: 200, length: String(bytes.byteLength) });
      await expect(served.text()).resolves.toBe("left-pad 1.3.0");
    });

    it("fetches one from the npm registry when the bucket fails to give it: the bucket is only a cache", async () => {
      const { integrity } = await tarball("bucket down");
      vi.spyOn(env.PACKAGES, "get").mockRejectedValue(
        new Error("R2 is unavailable.")
      );
      vi.spyOn(globalThis, "fetch").mockImplementation(
        async () =>
          await Promise.resolve(
            new Response("bucket down", { headers: { "content-length": "11" } })
          )
      );
      const served = await store("/down/-/down-1.0.0.tgz", {
        headers: { "x-integrity": integrity },
      });

      await expect(served.text()).resolves.toBe("bucket down");
    });

    it("fetches a missing one from the npm registry, passing on what it sends, and keeps it only if it matches", async () => {
      const { integrity } = await tarball("@scope/name 2.0.0");
      // Each answer made as the store asks, in its own request's context,
      // of the length the registry says.
      const answers = ["not what was asked for!", "@scope/name 2.0.0"];
      const fetched = vi.spyOn(globalThis, "fetch").mockImplementation(
        async () =>
          await Promise.resolve(
            new Response(answers[0], {
              headers: {
                "content-length": String(answers.shift()?.length ?? 0),
              },
            })
          )
      );
      const path = "/@scope/name/-/name-2.0.0.tgz";
      const headers = { "x-integrity": integrity };
      const key = keyOf("@scope/name", "2.0.0", integrity);

      // The wrong bytes pass on as they came, for the builder, which checks
      // the integrity before it unpacks, to refuse; the bucket keeps none.
      const wrong = await store(path, { headers });
      await expect(wrong.text()).resolves.toBe("not what was asked for!");
      await expect(env.PACKAGES.get(key)).resolves.toBeNull();
      const served = await store(path, { headers });
      await expect(served.text()).resolves.toBe("@scope/name 2.0.0");
      await vi.waitFor(async () => {
        const kept = await env.PACKAGES.get(key);
        await expect(kept?.text()).resolves.toBe("@scope/name 2.0.0");
      });
      expect(
        fetched.mock.calls.map(([url]) =>
          url instanceof Request ? url.url : url.toString()
        )
      ).toStrictEqual([
        "https://registry.npmjs.org/@scope/name/-/name-2.0.0.tgz",
        "https://registry.npmjs.org/@scope/name/-/name-2.0.0.tgz",
      ]);
    });

    it("passes a cold tarball on as it arrives, keeping it as it passes, so the builder sees it come from the first byte", async () => {
      const first = new Uint8Array(64 * 1024).fill(1);
      const rest = new Uint8Array(64 * 1024).fill(2);
      const whole = new Uint8Array([...first, ...rest]);
      const digest = new Uint8Array(
        await crypto.subtle.digest("SHA-512", whole)
      );
      const integrity = `sha512-${btoa(String.fromCodePoint(...digest))}`;
      // The registry sends half, and the rest only once the builder has
      // the first half.
      const { promise: later, resolve: sendRest } =
        Promise.withResolvers<boolean>();
      vi.spyOn(globalThis, "fetch").mockImplementation(
        async () =>
          await Promise.resolve(
            new Response(
              new ReadableStream({
                start: async (controller) => {
                  controller.enqueue(first);
                  await later;
                  controller.enqueue(rest);
                  controller.close();
                },
              }),
              { headers: { "content-length": String(whole.byteLength) } }
            )
          )
      );
      const served = await store("/arriving/-/arriving-1.0.0.tgz", {
        headers: { "x-integrity": integrity },
      });
      const reader = served.body?.getReader();
      const start = await reader?.read();
      sendRest(true);
      const opening: unknown = start?.value;
      let received = opening instanceof Uint8Array ? opening.byteLength : 0;
      for (;;) {
        // oxlint-disable-next-line no-await-in-loop -- one part after another, as they come
        const next = await reader?.read();
        if (next === undefined || next.done) {
          break;
        }
        const part: unknown = next.value;
        received += part instanceof Uint8Array ? part.byteLength : 0;
      }
      const key = keyOf("arriving", "1.0.0", integrity);
      await vi.waitFor(async () => {
        await expect(env.PACKAGES.head(key)).resolves.not.toBeNull();
      });

      // Its length stated where the builder reads it, as the runtime
      // sends a streamed body chunked.
      expect({
        status: served.status,
        length: served.headers.get("x-length"),
        received,
      }).toStrictEqual({
        status: 200,
        length: String(whole.byteLength),
        received: whole.byteLength,
      });
    });

    it("stops the registry and keeps nothing when the builder stops reading part-way", async () => {
      const whole = new Uint8Array(128 * 1024).fill(3);
      const digest = new Uint8Array(
        await crypto.subtle.digest("SHA-512", whole)
      );
      const integrity = `sha512-${btoa(String.fromCodePoint(...digest))}`;
      let cancelled = false;
      vi.spyOn(globalThis, "fetch").mockImplementation(
        async () =>
          await Promise.resolve(
            new Response(
              new ReadableStream({
                start: (controller) => {
                  controller.enqueue(whole.subarray(0, 64 * 1024));
                },
                cancel: () => {
                  cancelled = true;
                },
              }),
              { headers: { "content-length": String(whole.byteLength) } }
            )
          )
      );
      const served = await store("/stopped/-/stopped-1.0.0.tgz", {
        headers: { "x-integrity": integrity },
      });
      const reader = served.body?.getReader();
      await reader?.read();
      await reader?.cancel();
      await vi.waitFor(() => {
        expect(cancelled).toBeTruthy();
      });

      await expect(
        env.PACKAGES.head(keyOf("stopped", "1.0.0", integrity))
      ).resolves.toBeNull();
    });

    it("keeps and serves a tarball of any size, streamed, past what the registry limit used to allow", async () => {
      // 40 MB: past the 16 MB the archive limit allowed before.
      const bytes = new Uint8Array(40 * 1024 * 1024).fill(7);
      const digest = new Uint8Array(
        await crypto.subtle.digest("SHA-512", bytes)
      );
      const integrity = `sha512-${btoa(String.fromCodePoint(...digest))}`;
      vi.spyOn(globalThis, "fetch").mockImplementation(
        async () =>
          await Promise.resolve(
            new Response(bytes, {
              headers: { "content-length": String(bytes.byteLength) },
            })
          )
      );
      const served = await store("/large/-/large-1.0.0.tgz", {
        headers: { "x-integrity": integrity },
      });
      const back = new Uint8Array(await served.arrayBuffer());

      expect({ status: served.status, length: back.byteLength }).toStrictEqual({
        status: 200,
        length: bytes.byteLength,
      });
    });

    it("passes the whole tarball on though the bucket fails to keep it: the bucket is only a cache", async () => {
      const { integrity } = await tarball("bucket fails");
      vi.spyOn(globalThis, "fetch").mockImplementation(
        async () =>
          await Promise.resolve(
            new Response("bucket fails", {
              headers: { "content-length": "12" },
            })
          )
      );
      vi.spyOn(env.PACKAGES, "put").mockRejectedValue(
        new Error("We encountered an internal error. Please try again.")
      );
      const served = await store("/failing/-/failing-1.0.0.tgz", {
        headers: { "x-integrity": integrity },
      });

      await expect(served.text()).resolves.toBe("bucket fails");
    });

    it("ends what it passes on with an error when the registry sends less than it said, never as a short download", async () => {
      const { integrity } = await tarball("short");
      vi.spyOn(globalThis, "fetch").mockImplementation(
        async () =>
          await Promise.resolve(
            new Response(new Uint8Array(64 * 1024), {
              headers: { "content-length": String(128 * 1024) },
            })
          )
      );
      const served = await store("/short/-/short-1.0.0.tgz", {
        headers: { "x-integrity": integrity },
      });

      await expect(served.arrayBuffer()).rejects.toThrow(
        "The registry sent 65536 of 131072 bytes."
      );
      await expect(
        env.PACKAGES.head(keyOf("short", "1.0.0", integrity))
      ).resolves.toBeNull();
    });

    it("never serves a tarball kept for another package under the same integrity", async () => {
      const { bytes, integrity } = await tarball("kept for another");
      await env.PACKAGES.put(keyOf("other", "1.0.0", integrity), bytes);
      vi.spyOn(globalThis, "fetch").mockImplementation(
        async () => await Promise.resolve(new Response(null, { status: 404 }))
      );

      await expect(
        statusOf(
          store("/asked/-/asked-1.0.0.tgz", {
            headers: { "x-integrity": integrity },
          })
        )
      ).resolves.toBe(404);
    });

    it("answers a registry answer of no stated length as failed, without reading it", async () => {
      const { integrity } = await tarball("x");
      const headers = { "x-integrity": integrity };
      const lengths = [undefined, "0"];
      let reads = 0;
      vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
        const length = lengths.shift();
        return await Promise.resolve(
          new Response(
            // Pulled only when read: none waiting to fill a queue.
            new ReadableStream(
              {
                pull: (controller) => {
                  reads += 1;
                  controller.close();
                },
              },
              { highWaterMark: 0 }
            ),
            length === undefined
              ? {}
              : { headers: { "content-length": length } }
          )
        );
      });
      const unstated = await statusOf(store("/a/-/a-1.0.0.tgz", { headers }));
      const empty = await statusOf(store("/c/-/c-1.0.0.tgz", { headers }));

      expect({ unstated, empty, reads }).toStrictEqual({
        unstated: 502,
        empty: 502,
        reads: 0,
      });
    });

    it("serves nothing but a tarball's path, named by its integrity", async () => {
      const fetched = vi.spyOn(globalThis, "fetch").mockImplementation(() => {
        throw new Error("No registry in a test");
      });
      const { integrity } = await tarball("x");
      const headers = { "x-integrity": integrity };
      const paths = [
        "/left-pad",
        "/left-pad/-/other-1.3.0.tgz",
        "/left-pad/-/left-pad-latest.tgz",
        "/left-pad/-/left-pad-1.3.0.tgz/more",
        "/-/left-pad-1.3.0.tgz",
      ];

      await expect(
        Promise.all([
          ...paths.map(
            async (path) => await statusOf(store(path, { headers }))
          ),
          statusOf(store("/left-pad/-/left-pad-1.3.0.tgz")),
          statusOf(
            store("/left-pad/-/left-pad-1.3.0.tgz", {
              method: "PUT",
              headers,
              body: "x",
            })
          ),
          statusOf(
            exports.PackageStore.fetch(
              "http://elsewhere.test/left-pad/-/left-pad-1.3.0.tgz",
              { headers }
            )
          ),
        ])
      ).resolves.toStrictEqual(
        Array.from({ length: paths.length + 3 }, () => 403)
      );
      expect(fetched).not.toHaveBeenCalled();
    });
  });

  describe("its container", () => {
    it("stops a build once its asker goes, through its way in: the container's start is waited for no longer, and a build under way in it is stopped", async () => {
      // Its container never serves: the asker goes as it waits for it.
      const starting = Promise.withResolvers<null>();
      const neverServes = {
        ...standIn(async () => await Promise.resolve(new Response("never"))),
        getTcpPort: () => ({
          fetch: async () => {
            starting.resolve(null);
            return await Promise.resolve(new Response("", { status: 503 }));
          },
        }),
      };
      // Its container serves, and the build in it answers only once its
      // asker goes.
      const building = Promise.withResolvers<null>();
      const stopped = Promise.withResolvers<true>();
      const buildsOn = {
        ...standIn(async () => await Promise.resolve(new Response("never"))),
        getTcpPort: () => ({
          fetch: async (url: string | Request) => {
            if (
              typeof url === "string" ||
              new URL(url.url).pathname === "/health"
            ) {
              return new Response("ok");
            }
            building.resolve(null);
            const { signal } = url;
            const never = Promise.withResolvers<Response>();
            signal.addEventListener("abort", () => {
              stopped.resolve(true);
              never.reject(new Error("The asker went."));
            });
            return await never.promise;
          },
        }),
      };

      const whileStarting = await goneWhile(
        "gone-starting",
        neverServes,
        starting.promise
      );
      const whileBuilding = await goneWhile(
        "gone-building",
        buildsOn,
        building.promise
      );

      expect({
        whileStarting,
        destroyed: await neverServes.destroyed,
        whileBuilding,
        stopped: await stopped.promise,
      }).toStrictEqual({
        whileStarting: 503,
        destroyed: true,
        whileBuilding: 503,
        stopped: true,
      });
    });

    it("starts a container for one build, passes its answer on and destroys it once, its log logged with the organization", async () => {
      const info = vi.spyOn(console, "info");
      const container = standIn(
        async () =>
          await Promise.resolve(
            Response.json(
              { ok: true },
              {
                headers: {
                  "x-builder-log": JSON.stringify({
                    level: "info",
                    event: "builder.built",
                    ms: 12,
                    outcome: "built",
                  }),
                },
              }
            )
          )
      );
      const answer = await askedWith("built", container);

      expect(answer).toStrictEqual({
        status: 200,
        body: JSON.stringify({ ok: true }),
        header: null,
        cacheable: "true",
      });
      await container.destroyed;
      expect(container.calls).toStrictEqual([
        "start",
        "health",
        "build",
        "destroy",
      ]);
      expect(info.mock.calls).toStrictEqual([
        [
          expect.objectContaining({
            event: "builder.built",
            ms: 12,
            outcome: "built",
            organization: "acme",
          }),
        ],
      ]);
    });

    it("answers a container lost before it answers as the builder unavailable, logged once, and destroys it", async () => {
      const logged = vi.spyOn(console, "error");
      // Its port closed mid-request, as a container that stopped.
      const container = standIn(async () => {
        await Promise.resolve();
        throw new Error("Container port connection closed unexpectedly.");
      });
      const answer = await askedWith("lost", container);

      expect(answer).toStrictEqual({
        status: 503,
        body: JSON.stringify({ unavailable: true }),
        header: null,
        cacheable: null,
      });
      expect(logged.mock.calls).toStrictEqual([
        [
          expect.objectContaining({
            event: "gateway.builder_lost",
            step: "request",
            organization: "acme",
          }),
        ],
      ]);
      expect(container.calls).toStrictEqual([
        "start",
        "health",
        "build",
        "destroy",
      ]);
    });

    it("destroys the container only once its answer has been read from it to its end, a slow reader getting all of it", async () => {
      const { readable, writable } = new TransformStream<Uint8Array>();
      const builder = writable.getWriter();
      const container = standIn(
        async () => await Promise.resolve(new Response(readable))
      );
      // The gateway's timers, if it had any, from the request on.
      vi.useFakeTimers({ toFake: ["setTimeout", "setInterval"] });
      const answer = await askedWith("slow", container, async (passed) => {
        const reader = passed.body
          ?.pipeThrough(new TextDecoderStream())
          .getReader();
        const sent = builder.write(new TextEncoder().encode("half "));
        const first = await reader?.read();
        let text = first?.value ?? "";
        await sent;
        // Half read, the rest not yet sent, a minute passes: a destroy
        // made now, or on a timer, would end the answer here.
        await vi.advanceTimersByTimeAsync(60_000);
        await builder.write(new TextEncoder().encode("and the rest"));
        await builder.close();
        for (;;) {
          // oxlint-disable-next-line no-await-in-loop -- to its end
          const next = await reader?.read();
          if (next === undefined || next.done) {
            break;
          }
          text += next.value;
        }
        return text;
      });
      await container.destroyed;

      expect(answer.body).toBe("half and the rest");
      expect(container.calls).toStrictEqual([
        "start",
        "health",
        "build",
        "destroy",
      ]);
    });

    it("marks as one the gateway may keep only a 200 its builder says was built whole, never its container's own mark", async () => {
      const marks = await Promise.all(
        [
          ["built-whole", 200, "built", undefined],
          ["built-incomplete", 200, "built", "incomplete"],
          ["too-large", 200, "too large", undefined],
          ["refused", 422, "refused", undefined],
        ].map(async ([name, status, outcome, why]) => {
          const { cacheable } = await askedWith(
            String(name),
            answeringWith(
              Number(status),
              String(outcome),
              why === undefined ? undefined : String(why)
            )
          );
          return cacheable;
        })
      );

      expect(marks).toStrictEqual(["true", null, null, null]);
    });

    it("has its object wait for the container's teardown, made once the answer is read, and for a lost one's", async () => {
      const answered = standIn(
        async () => await Promise.resolve(new Response("built"))
      );
      const lost = standIn(async () => {
        await Promise.resolve();
        throw new Error("Container port connection closed unexpectedly.");
      });

      expect({
        answered: await waitedOn("waited-answered", answered),
        answeredCalls: answered.calls,
        lost: await waitedOn("waited-lost", lost),
        lostCalls: lost.calls,
      }).toStrictEqual({
        answered: 1,
        answeredCalls: ["start", "health", "build", "destroy"],
        lost: 1,
        lostCalls: ["start", "health", "build", "destroy"],
      });
    });

    it("destroys the container once when its answer's reader cancels it part-way", async () => {
      const { readable, writable } = new TransformStream<Uint8Array>();
      const builder = writable.getWriter();
      const container = standIn(
        async () => await Promise.resolve(new Response(readable))
      );
      await askedWith("cancelled", container, async (passed) => {
        const reader = passed.body?.getReader();
        const sent = builder.write(new TextEncoder().encode("half"));
        await reader?.read();
        await sent;
        await reader?.cancel();
        return "";
      });
      await container.destroyed;

      expect(container.calls).toStrictEqual([
        "start",
        "health",
        "build",
        "destroy",
      ]);
    });
  });
});
