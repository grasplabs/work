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
//    good.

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

      expect(served.status).toBe(200);
      await expect(served.text()).resolves.toBe("left-pad 1.3.0");
    });

    it("fetches a missing one from the npm registry, and keeps it only if it matches", async () => {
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

      await expect(statusOf(store(path, { headers }))).resolves.toBe(422);
      await expect(packages().get(key)).resolves.toBeNull();
      const served = await store(path, { headers });
      await expect(served.text()).resolves.toBe("@scope/name 2.0.0");
      const kept = await packages().get(key);
      await expect(kept?.text()).resolves.toBe("@scope/name 2.0.0");
      expect(
        fetched.mock.calls.map(([url]) =>
          url instanceof Request ? url.url : url.toString()
        )
      ).toStrictEqual([
        "https://registry.npmjs.org/@scope/name/-/name-2.0.0.tgz",
        "https://registry.npmjs.org/@scope/name/-/name-2.0.0.tgz",
      ]);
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

    it("answers a failure of the bucket other than its own integrity check 502, to try again, never a refusal", async () => {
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

      await expect(
        statusOf(
          store("/failing/-/failing-1.0.0.tgz", {
            headers: { "x-integrity": integrity },
          })
        )
      ).resolves.toBe(502);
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
});
