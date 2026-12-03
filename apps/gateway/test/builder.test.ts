import { env, exports } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

// The gateway's package builder (src/builder.ts), from outside its
// container, which no test runs: the ways in it refuses, and the package
// store its container fetches from. The ways it can fail, tried here:
// 1. Something but a build or types request, or a caller the admin didn't
//    bind (no organization), reaches the builder's container.
// 2. The store serves a tarball that isn't the version the build asked
//    for: one whose bytes don't match the integrity named, or one a path
//    that isn't a tarball's names; or keeps such a one for later builds.

/** A tarball's bytes and their integrity, as a lock names it. */
const tarball = async (text: string) => {
  const bytes = new TextEncoder().encode(text);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-512", bytes));
  return {
    bytes,
    integrity: `sha512-${btoa(String.fromCodePoint(...digest))}`,
  };
};

/** The key the store keeps `integrity`'s tarball by: its SHA-512, in hex. */
const keyOf = (integrity: string): string =>
  `npm/${Array.from(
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
  });

  describe("its package store", () => {
    it("serves a kept tarball by the integrity the build names", async () => {
      const { bytes, integrity } = await tarball("left-pad 1.3.0");
      await env.PACKAGES.put(keyOf(integrity), bytes);
      const served = await store("/left-pad/-/left-pad-1.3.0.tgz", {
        headers: { "x-integrity": integrity },
      });

      expect(served.status).toBe(200);
      await expect(served.text()).resolves.toBe("left-pad 1.3.0");
    });

    it("fetches a missing one from the npm registry, and keeps it only if it matches", async () => {
      const { integrity } = await tarball("@scope/name 2.0.0");
      // Each answer made as the store asks, in its own request's context.
      const answers = ["not what was asked for", "@scope/name 2.0.0"];
      const fetched = vi
        .spyOn(globalThis, "fetch")
        .mockImplementation(
          async () => await Promise.resolve(new Response(answers.shift()))
        );
      const path = "/@scope/name/-/name-2.0.0.tgz";
      const headers = { "x-integrity": integrity };

      await expect(statusOf(store(path, { headers }))).resolves.toBe(422);
      await expect(env.PACKAGES.get(keyOf(integrity))).resolves.toBeNull();
      const served = await store(path, { headers });
      await expect(served.text()).resolves.toBe("@scope/name 2.0.0");
      const kept = await env.PACKAGES.get(keyOf(integrity));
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
