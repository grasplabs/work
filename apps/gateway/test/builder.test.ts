import { runInDurableObject } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

// The gateway's package builder (src/builder.ts), from outside its
// container, which no test runs: the ways in it refuses, and the package
// store its container fetches from. The ways it can fail, tried here:
// 1. Something but a build or types request, or a caller the admin didn't
//    bind (no organization), reaches the builder's container; or one
//    organization floods it past its rate.
// 2. The store serves a tarball that isn't the version the build asked
//    for: one whose bytes don't match the integrity named, one kept for
//    another package under the same integrity, or one a path that isn't a
//    tarball's names; or keeps such a one for later builds.
// 3. The store holds a large or unmeasured registry answer in the
//    gateway's memory (which connect and mail share).
// 4. A failure of the bucket, which may pass, becomes a refusal kept for
//    good; or a cold tarball reaches the builder only once it is saved,
//    so the builder's progress rule cuts a large one.
// 5. A container stops under a request longer than its inactivity
//    timeout, or is kept awake while nothing is served.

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

/** The package builder's bucket, which staging binds (vite.config.ts binds it in tests). */
const packages = (): R2Bucket => {
  if (env.PACKAGES === undefined) {
    throw new Error("No PACKAGES bucket in the tests");
  }
  return env.PACKAGES;
};

const store = async (path: string, init: RequestInit = {}) =>
  await exports.PackageStore.fetch(`http://packages.internal${path}`, init);

/** The status `answer` comes back with. */
const statusOf = async (answer: Promise<Response>): Promise<number> => {
  const { status } = await answer;
  return status;
};

/** `container` as pool object `name`'s, asked one build: its answer's status, body and log header. */
const askedWith = async (name: string, container: object) => {
  const builders = env.BUILDERS;
  if (builders === undefined) {
    throw new Error("No BUILDERS namespace in the tests");
  }
  const stub = builders.get(builders.idFromName(name));
  return await runInDurableObject(stub, async (instance, state) => {
    Object.defineProperty(state, "container", { value: container });
    await state.storage.put("image", "image");
    const answer = await instance.fetch(
      new Request("http://builder/build", { method: "POST", body: "{}" })
    );
    return {
      status: answer.status,
      body: await answer.text(),
      header: answer.headers.get("x-builder-log"),
    };
  });
};

describe("the gateway's package builder", () => {
  afterEach(() => {
    vi.restoreAllMocks();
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
        ])
      ).resolves.toStrictEqual([404, 404, 404]);
    });

    it("takes them only from an organization the admin bound, for an App", async () => {
      const unbound = exports.Builder({ props: {} });
      const build = { method: "POST", body: "{}" };

      await expect(
        Promise.all([
          statusOf(unbound.fetch("http://builder/build", build)),
          statusOf(builder.fetch("http://builder/build", build)),
        ])
      ).resolves.toStrictEqual([403, 400]);
    });

    it("holds one organization to its rate while another passes, and refuses a body by its stated size", async () => {
      const flood = exports.Builder({ props: { organization: "flood" } });
      const other = exports.Builder({ props: { organization: "other" } });
      const build = { method: "POST", body: "{}" };
      // One after another, counted in order.
      const statuses = [
        await statusOf(flood.fetch("http://builder/build", build)),
        await statusOf(flood.fetch("http://builder/build", build)),
        await statusOf(flood.fetch("http://builder/build", build)),
        await statusOf(other.fetch("http://builder/build", build)),
      ];
      // Its stated length past the limit: refused by that, not by reading.
      const large = await other.fetch("http://builder/build", {
        method: "POST",
        headers: {
          "content-length": String(5 * 1024 * 1024),
          "x-grasp-app": "app",
        },
        body: "{}",
      });

      expect({ statuses, large: large.status }).toStrictEqual({
        statuses: [400, 400, 429, 400],
        large: 413,
      });
    });
  });

  describe("its package store", () => {
    it("serves a kept tarball by the integrity the build names", async () => {
      const { bytes, integrity } = await tarball("left-pad 1.3.0");
      await packages().put(keyOf("left-pad", "1.3.0", integrity), bytes);
      const served = await store("/left-pad/-/left-pad-1.3.0.tgz", {
        headers: { "x-integrity": integrity },
      });

      expect({
        status: served.status,
        length: served.headers.get("x-length"),
      }).toStrictEqual({ status: 200, length: String(bytes.byteLength) });
      await expect(served.text()).resolves.toBe("left-pad 1.3.0");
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
      await expect(packages().get(key)).resolves.toBeNull();
      const served = await store(path, { headers });
      await expect(served.text()).resolves.toBe("@scope/name 2.0.0");
      await vi.waitFor(async () => {
        const kept = await packages().get(key);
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
        await expect(packages().head(key)).resolves.not.toBeNull();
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
        packages().head(keyOf("stopped", "1.0.0", integrity))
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
      vi.spyOn(packages(), "put").mockRejectedValue(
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
        packages().head(keyOf("short", "1.0.0", integrity))
      ).resolves.toBeNull();
    });

    it("never serves a tarball kept for another package under the same integrity", async () => {
      const { bytes, integrity } = await tarball("kept for another");
      await packages().put(keyOf("other", "1.0.0", integrity), bytes);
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
    afterEach(() => {
      vi.useRealTimers();
    });

    it("keeps its container's timeout set through a request longer than it, and sets nothing while idle", async () => {
      vi.useFakeTimers();
      // A stand-in for the platform's container, running on the deploy's
      // image, whose builder answers only when told to.
      let set = 0;
      const { promise: answered, resolve: answer } =
        Promise.withResolvers<boolean>();
      const container = {
        running: true,
        images: { builder: "image" },
        setInactivityTimeout: async () => {
          set += 1;
          await Promise.resolve();
        },
        getTcpPort: () => ({
          fetch: async () => {
            await answered;
            return new Response("built");
          },
        }),
      };
      // The pool's own object, its state given the stand-in (no container
      // runs in the tests).
      const builders = env.BUILDERS;
      if (builders === undefined) {
        throw new Error("No BUILDERS namespace in the tests");
      }
      const stub = builders.get(builders.idFromName("renewing"));
      const asking = runInDurableObject(stub, async (instance, state) => {
        Object.defineProperty(state, "container", { value: container });
        await state.storage.put("image", "image");
        const built = await instance.fetch(
          new Request("http://builder/build", { method: "POST", body: "{}" })
        );
        return built.status;
      });
      await vi.waitFor(() => {
        expect(set).toBe(1);
      });
      const atStart = set;
      // Seven minutes of one request: past the five a timeout lasts.
      await vi.advanceTimersByTimeAsync(7 * 60 * 1000);
      const whileServing = set - atStart;
      answer(true);
      await expect(asking).resolves.toBe(200);
      const atEnd = set;
      await vi.advanceTimersByTimeAsync(20 * 60 * 1000);

      expect({
        whileServing,
        afterIdle: set - atEnd,
      }).toStrictEqual({ whileServing: 7, afterIdle: 0 });
    });

    it("answers a container lost before it answers as the builder unavailable, logged once", async () => {
      const logged = vi.spyOn(console, "error");
      // Its port closed mid-request, as a container that stopped.
      const answer = await askedWith("lost", {
        running: true,
        images: { builder: "image" },
        setInactivityTimeout: async () => {
          await Promise.resolve();
        },
        getTcpPort: () => ({
          fetch: async () => {
            await Promise.resolve();
            throw new Error("Container port connection closed unexpectedly.");
          },
        }),
      });

      expect(answer).toStrictEqual({
        status: 503,
        body: JSON.stringify({ unavailable: true }),
        header: null,
      });
      expect(logged.mock.calls).toStrictEqual([
        [
          expect.objectContaining({
            event: "gateway.builder_lost",
            step: "request",
          }),
        ],
      ]);
    });

    it("logs the builder's records its answer carries as its own, and passes the answer on without them", async () => {
      const info = vi.spyOn(console, "info");
      const warned = vi.spyOn(console, "warn");
      const records = [
        {
          level: "warn",
          event: "builder.fetched",
          ok: true,
          freeBytes: 7,
          refetched: 1,
        },
        { level: "info", event: "builder.built", ms: 12 },
        // Not the builder's: never logged as the gateway's.
        { level: "error", event: "gateway.other", note: "x" },
      ];
      const answer = await askedWith("logging", {
        running: true,
        images: { builder: "image" },
        setInactivityTimeout: async () => {
          await Promise.resolve();
        },
        getTcpPort: () => ({
          fetch: async () =>
            await Promise.resolve(
              Response.json(
                { ok: true },
                { headers: { "x-builder-log": JSON.stringify(records) } }
              )
            ),
        }),
      });

      expect(answer).toStrictEqual({
        status: 200,
        body: JSON.stringify({ ok: true }),
        header: null,
      });
      expect([...warned.mock.calls, ...info.mock.calls]).toStrictEqual([
        [{ event: "builder.fetched", ok: "true", freeBytes: 7, refetched: 1 }],
        [{ event: "builder.built", ms: 12 }],
      ]);
    });
  });
});
