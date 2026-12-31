import { dependencyMaxPackages } from "@grasp-os/shared/dependencies";
import { packageErrors, registryLimits } from "@grasp-os/shared/packages";
import { exports } from "cloudflare:workers";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vite-plus/test";
import { z } from "zod";

import {
  metadataCacheKey,
  metadataCacheName,
} from "../src/packages/npm-metadata-cache.ts";
import {
  maxMetadataBytes,
  metadataReadBytes,
} from "../src/packages/npm-metadata.ts";
import { metadataBudgetBytes } from "../src/packages/registry-answers.ts";
import { npmRegistryFake } from "./npm-registry-fake.ts";
import { osvFake } from "./osv-fake.ts";
import { asFetchAnswers } from "./redirects.ts";

// The npm registry through connect (src/packages/npm-metadata.ts,
// src/packages/npm-advisories.ts, src/packages/osv.ts), from its threat model:
// being sent elsewhere by a redirect, answers too large, that lie about their
// size or aren't JSON, names that would build another URL, and credentials
// or package text going where they shouldn't. The registry is
// a strict fake of npm's (npm-registry-fake.ts): real SHA-512 integrity,
// JSON 404s.

/**
 * The registry behind connect's fetch, for each test in the file, and
 * every request that left connect for any other host. What connect keeps
 * of a package's metadata (`metadataCacheName`) is forgotten after each
 * test, as the registry is.
 */
const fakeInternet = () => {
  const registry = npmRegistryFake();
  const osv = osvFake();
  const elsewhere: string[] = [];
  beforeEach(() => {
    registry.reset();
    osv.reset();
    elsewhere.length = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const request = new Request(input, init);
      if (new URL(request.url).origin === registry.origin) {
        return await asFetchAnswers(
          request,
          async () => await registry.answer(request)
        );
      }
      if (new URL(request.url).origin === osv.origin) {
        return await asFetchAnswers(
          request,
          async () => await osv.answer(request)
        );
      }
      elsewhere.push(request.url);
      return new Response("Somewhere else");
    });
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    const cache = await caches.open(metadataCacheName);
    await Promise.all(
      registry.asked.map(
        async ({ path }) =>
          await cache.delete(
            metadataCacheKey(decodeURIComponent(path.slice(1)))
          )
      )
    );
  });
  return { registry, osv, elsewhere };
};

const { registry, osv, elsewhere } = fakeInternet();

const outcome = async (promise: Promise<unknown>): Promise<string> => {
  try {
    await promise;
    return "ok";
  } catch (error) {
    return packageErrors.codeOf(error) ?? String(error);
  }
};

const connect = exports.default;

/** How long a test waits on what another request does before it fails. */
const waitMs = 10_000;

/**
 * Polls `check`, in this request, until it returns something, or throws
 * after {@link waitMs}: what another request does is seen by the state it
 * leaves, never by a promise it settles, which workerd doesn't carry
 * between requests.
 */
const until = async <T>(
  what: string,
  check: () => T | undefined
): Promise<T> => {
  // Not `Date`'s clock, which a test may set.
  const deadline = performance.now() + waitMs;
  for (;;) {
    const value = check();
    if (value !== undefined) {
      return value;
    }
    if (performance.now() > deadline) {
      throw new Error(`Timed out waiting for ${what}`);
    }
    // oxlint-disable-next-line no-await-in-loop -- polling, one look at a time
    await scheduler.wait(10);
  }
};

/**
 * An answer streamed in `count` chunks of `size` bytes of `fill`, made
 * only as they are read: how many were pulled, and whether the reader
 * cancelled the rest.
 */
const streamed = (count: number, size: number, fill = 0x20) => {
  const state = { pulled: 0, cancelled: false };
  const respond = (): Response =>
    new Response(
      new ReadableStream<Uint8Array>(
        {
          pull: (controller) => {
            if (state.pulled === count) {
              controller.close();
              return;
            }
            state.pulled += 1;
            controller.enqueue(new Uint8Array(size).fill(fill));
          },
          cancel: () => {
            state.cancelled = true;
          },
        },
        { highWaterMark: 0 }
      )
    );
  return { state, respond };
};

/** An answer whose connection is lost after its first bytes. */
const broken = (): Response =>
  new Response(
    new ReadableStream<Uint8Array>({
      start: (controller) => {
        controller.enqueue(new TextEncoder().encode('{"name":"le'));
        controller.error(new TypeError("Network connection lost."));
      },
    })
  );

const day = 24 * 60 * 60 * 1000;

/** When the first version of a `packumentStream` was published; each next one a day later. */
const firstPublished = "2020-01-01T00:00:00.000Z";

/**
 * A packument of package `name` streamed as it is read, a version at a
 * time: `count` versions `1.0.<index>`, each with what `more(index)`
 * adds, published a day apart and the last tagged latest, then their
 * times and a README. How many bytes and versions were sent, and whether
 * the reader cancelled the rest.
 */
const packumentStream = (
  name: string,
  count: number,
  more: (index: number) => Record<string, unknown>
) => {
  const state = { sent: 0, versions: 0, cancelled: false };
  const encoder = new TextEncoder();
  const integrity = `sha512-${"A".repeat(86)}==`;
  const respond = (): Response => {
    let index = -1;
    return new Response(
      new ReadableStream<Uint8Array>(
        {
          pull: (controller) => {
            let piece: string | undefined;
            if (index === -1) {
              piece = `{"_id":"${name}","name":"${name}","dist-tags":{"latest":"1.0.${count - 1}"},"versions":{`;
            } else if (index < count) {
              const version = `1.0.${index}`;
              piece = `${index === 0 ? "" : ","}${JSON.stringify(version)}:${JSON.stringify(
                {
                  name,
                  version,
                  description: "Pads a string.",
                  dist: {
                    integrity,
                    tarball: `https://registry.npmjs.org/${name}/-/${name}-${version}.tgz`,
                  },
                  ...more(index),
                }
              )}`;
              state.versions += 1;
            } else if (index === count) {
              const time = Object.fromEntries(
                Array.from({ length: count }, (_, at) => [
                  `1.0.${at}`,
                  new Date(Date.parse(firstPublished) + at * day).toISOString(),
                ])
              );
              piece = `},"time":${JSON.stringify(time)},"readme":"${"y".repeat(1024 * 1024)}"}`;
            }
            index += 1;
            if (piece === undefined) {
              controller.close();
              return;
            }
            const bytes = encoder.encode(piece);
            state.sent += bytes.byteLength;
            controller.enqueue(bytes);
          },
          cancel: () => {
            state.cancelled = true;
          },
        },
        { highWaterMark: 0 }
      )
    );
  };
  return { state, respond };
};

/**
 * `count` reads of metadata held open, each with its share of this
 * isolate's budget: answers that hold, once read, until the test lets
 * them go (`holds.letGo`), then break off. Each ends on its own, in its
 * own request: one request's stream can't be ended from another's.
 */
const heldReads = async (count: number) => {
  const holds = { reading: 0, letGo: false, expired: false };
  const respond = (): Response =>
    new Response(
      new ReadableStream<Uint8Array>(
        {
          pull: async (controller) => {
            // Pulled once the read reserved its share and reads.
            holds.reading += 1;
            await until("the test to let the held answers go", () =>
              holds.letGo ? true : undefined
            ).catch(() => {
              holds.expired = true;
            });
            controller.error(new TypeError("Network connection lost."));
          },
        },
        { highWaterMark: 0 }
      )
    );
  const ending = Array.from({ length: count }, async (_, at) => {
    registry.override(`/held-${at}`, respond);
    return await outcome(connect.npmMetadata(`held-${at}`));
  });
  await until("the held answers to be read", () =>
    holds.reading === count ? true : undefined
  );
  return { holds, ending };
};

/** Package `broken`'s metadata, with no versions, and `rest`. */
const brokenAnswer = (rest: string): string =>
  `{"name":"broken","versions":{},${rest}}`;

/** Versions `1.0.0` to `1.0.<count - 1>`. */
const versionsUpTo = (count: number): string[] =>
  Array.from({ length: count }, (_, at) => `1.0.${at}`);

const leftPad = {
  name: "left-pad",
  version: "1.3.0",
  manifest: { license: "WTFPL", main: "index.js" },
  publishedAt: "2026-09-01T10:00:00.000Z",
  files: { "index.js": "module.exports = (s, n) => String(s).padStart(n);" },
};

describe("a package's metadata", () => {
  it("passes on each version's ranges, integrity, licence, publication and whether it names its types, and none of its text", async () => {
    await registry.publish(leftPad);
    await registry.publish({
      name: "left-pad",
      version: "1.4.0",
      manifest: {
        license: { type: "MIT" },
        dependencies: { "is-number": "^7.0.0" },
        peerDependencies: { react: "^19.0.0", "react-dom": "^19.0.0" },
        peerDependenciesMeta: { "react-dom": { optional: true } },
        scripts: { postinstall: "node steal.js", test: "jest" },
        deprecated: "Use String.prototype.padStart",
        exports: { ".": { types: "./index.d.ts", default: "./index.js" } },
      },
      publishedAt: "2026-10-01T10:00:00.000Z",
    });
    const metadata = await connect.npmMetadata("left-pad");
    expect(metadata.name).toBe("left-pad");
    expect(metadata.versions).toStrictEqual([
      {
        version: "1.3.0",
        publishedAt: "2026-09-01T10:00:00.000Z",
        integrity: registry.integrityOf("left-pad", "1.3.0"),
        license: "WTFPL",
        dependencies: {},
        optionalDependencies: {},
        peerDependencies: {},
        optionalPeers: [],
        deprecated: false,
        typed: false,
      },
      {
        version: "1.4.0",
        publishedAt: "2026-10-01T10:00:00.000Z",
        integrity: registry.integrityOf("left-pad", "1.4.0"),
        license: "MIT",
        dependencies: { "is-number": "^7.0.0" },
        optionalDependencies: {},
        peerDependencies: { react: "^19.0.0", "react-dom": "^19.0.0" },
        optionalPeers: ["react-dom"],
        deprecated: true,
        typed: true,
      },
    ]);
    expect(JSON.stringify(metadata)).not.toContain("instructed");
    expect(JSON.stringify(metadata)).not.toContain("steal");
  });

  it("passes on the version the latest tag names, and none for a tag that names no version", async () => {
    await registry.publish(leftPad);
    await registry.publish({ ...leftPad, version: "2.0.0-rc.1", tag: "next" });
    const tagged = await connect.npmMetadata("left-pad");
    registry.override("/left-pad", () =>
      Response.json({
        name: "left-pad",
        "dist-tags": { latest: "the newest" },
        versions: {},
      })
    );
    const untagged = await connect.npmMetadata("left-pad");

    expect([tagged.latest, untagged.latest]).toStrictEqual(["1.3.0", null]);
  });

  it("asks the registry alone, at the package's own path, with no credentials", async () => {
    await registry.publish({ ...leftPad, name: "@acme/pad" });
    await connect.npmMetadata("@acme/pad");
    expect(registry.asked.map(({ path }) => path)).toStrictEqual([
      "/@acme%2fpad",
    ]);
    const headers = registry.asked[0]?.headers ?? {};
    // The full packument (npm's abbreviated one has no publication
    // times), and no credentials.
    expect({
      accept: headers.accept,
      authorization: "authorization" in headers,
      cookie: "cookie" in headers,
    }).toStrictEqual({
      accept: "application/json",
      authorization: false,
      cookie: false,
    });
    expect(
      registry.asked.map(({ method, body }) => [method, body])
    ).toStrictEqual([["GET", ""]]);
    expect(elsewhere).toStrictEqual([]);
  });

  it("is not found when the registry has no such package", async () => {
    await expect(outcome(connect.npmMetadata("no-such-package"))).resolves.toBe(
      "package.not_found"
    );
  });

  it("refuses names that would build another URL, asking nothing", async () => {
    const names = [
      "../../etc/passwd",
      "left-pad/../../admin",
      "@acme/pad/extra",
      "https://evil.example/x",
      "left-pad?x=1",
      "left-pad#x",
      "%2e%2e",
      "Left-Pad",
      "",
      "a".repeat(215),
      42,
    ];
    for (const name of names) {
      // One at a time, so a refusal names its input.
      // oxlint-disable-next-line no-await-in-loop
      expect([name, await outcome(connect.npmMetadata(name))]).toStrictEqual([
        name,
        "package.invalid",
      ]);
    }
    expect(registry.asked).toStrictEqual([]);
  });

  it("leaves out versions whose metadata isn't npm's, and says when one has no SHA-512", async () => {
    await registry.publish(leftPad);
    await registry.publish({ ...leftPad, version: "1.0.0", sha1Only: true });
    await registry.publish({
      ...leftPad,
      version: "1.1.0",
      manifest: { dependencies: { "is-number": 7 } },
    });
    await registry.publish({
      ...leftPad,
      version: "1.2.0",
      manifest: { dependencies: { "../escape": "1.0.0" } },
    });
    const { versions } = await connect.npmMetadata("left-pad");
    expect(
      versions.map(({ version, integrity }) => ({
        version,
        sha512: integrity !== null,
      }))
    ).toStrictEqual([
      { version: "1.3.0", sha512: true },
      { version: "1.0.0", sha512: false },
    ]);
  });

  it("fails as unavailable when the registry fails, answers what isn't JSON, or another package", async () => {
    registry.override("/broken", () => new Response("Oops", { status: 503 }));
    registry.override("/garbled", () => new Response("<html>not json</html>"));
    registry.override("/other", () =>
      Response.json({ name: "left-pad", versions: {} })
    );
    await expect(
      Promise.all(
        ["broken", "garbled", "other"].map(
          async (name) => await outcome(connect.npmMetadata(name))
        )
      )
    ).resolves.toStrictEqual([
      "package.registry_unavailable",
      "package.registry_unavailable",
      "package.registry_unavailable",
    ]);
  });

  it("fails as unavailable when the registry's answer breaks off mid-body", async () => {
    await registry.publish(leftPad);
    registry.override("/left-pad", broken);
    await expect(outcome(connect.npmMetadata("left-pad"))).resolves.toBe(
      "package.registry_unavailable"
    );
  });

  it("stops pulling a streamed answer once it passes the limit, whatever Content-Length says, and cancels the rest", async () => {
    const chunk = 1024 * 1024;
    const metadata = streamed(registryLimits.metadataBytes / chunk + 40, chunk);
    registry.override(
      "/left-pad",
      () =>
        new Response(metadata.respond().body, {
          headers: { "content-length": "100" },
        })
    );
    const said = await outcome(connect.npmMetadata("left-pad"));
    expect({ said, metadata: metadata.state }).toStrictEqual({
      said: "package.too_large",
      // The chunk that crossed the limit is the last one read.
      metadata: {
        pulled: registryLimits.metadataBytes / chunk + 1,
        cancelled: true,
      },
    });
  });

  it("passes on only the newest versions when a package has more than it keeps", async () => {
    const count = registryLimits.versions + 25;
    const start = Date.parse("2020-01-01T00:00:00.000Z");
    const versions: Record<string, unknown> = {};
    const time: Record<string, string> = {};
    // Listed newest first, so keeping the registry's first ones would be
    // the wrong ones.
    for (let index = count - 1; index >= 0; index -= 1) {
      const version = `1.0.${index}`;
      versions[version] = {
        name: "many",
        version,
        dist: { integrity: `sha512-${"A".repeat(86)}==` },
      };
      time[version] = new Date(start + index * day).toISOString();
    }
    // One more, whose time isn't one: it ranks last, not first.
    versions["2.0.0"] = {
      name: "many",
      version: "2.0.0",
      dist: { integrity: `sha512-${"A".repeat(86)}==` },
    };
    time["2.0.0"] = "zzz";
    const body = JSON.stringify({ name: "many", versions, time });
    expect(new TextEncoder().encode(body).byteLength).toBeLessThan(
      registryLimits.metadataBytes
    );
    registry.override("/many", () => new Response(body));
    const metadata = await connect.npmMetadata("many");
    const kept = metadata.versions.map(({ version }) => version);
    expect({
      count: kept.length,
      oldestKept: kept.includes("1.0.25"),
      newestDropped: kept.includes("1.0.24"),
      undated: kept.includes("2.0.0"),
    }).toStrictEqual({
      count: registryLimits.versions,
      oldestKept: true,
      newestDropped: false,
      undated: false,
    });
  });

  it("reads the same metadata whatever pieces it arrives in, as JSON.parse reads it", async () => {
    const integrity = `sha512-${"A".repeat(86)}==`;
    // Escapes in names and text, characters of two to four bytes, every
    // shape of number, words, nesting and space in what isn't kept, and
    // a version listed twice: the last one listed counts.
    const text = [
      ' {"_id":"pieces", "n\\u0061me" : "pieces",',
      '"maintainers":[{"name":"\\u00e9\\"q\\\\","email":"a@b.c"},[],{},',
      "[[1,-0.5e+10,0,1E3,-7,2.25E-2,true,false,null]]],",
      '"dist-tags":{"latest":"1.0.1","beta":"2.0.0-b.1"},',
      '"versions":{',
      `"1.0.0":{"name":"pieces","version":"1.0.0","dist":{"integrity":"${integrity}"},"dependencies":{"a":"^1"}},`,
      `"1.0.1":{"name":"pieces","version":"1.0.1","description":"Pads \u00E9 😀 \\ud83d\\ude00","dist":{"integrity":"${integrity}"},"license":"MIT","readme":"${"é€".repeat(300)}"},`,
      `"1.0.0":{"name":"pieces","version":"1.0.0","dist":{"integrity":"${integrity}"},"dependencies":{"b":"~2"}}`,
      "},",
      '"time":{"created":"2020-01-01T00:00:00.000Z","1.0.0":"2026-01-01T00:00:00.000Z","1.0.1":"2026-02-01T00:00:00.000Z"},',
      '"readme" :\t"\\n\\t\\/" , "users":{"x":true}\r\n}\n',
    ].join("");
    const bytes = new TextEncoder().encode(text);
    const inPieces = (size: number) => (): Response => {
      let at = 0;
      return new Response(
        new ReadableStream<Uint8Array>(
          {
            pull: (controller) => {
              if (at >= bytes.byteLength) {
                controller.close();
                return;
              }
              controller.enqueue(bytes.slice(at, at + size));
              at += size;
            },
          },
          { highWaterMark: 0 }
        )
      );
    };
    const read: unknown[] = [];
    for (const size of [1, 2, 3, 5, 7, 64, bytes.byteLength]) {
      registry.override("/pieces", inPieces(size));
      // One size after another, each read on its own.
      // oxlint-disable-next-line no-await-in-loop
      const { versions, latest } = await connect.npmMetadata("pieces");
      read.push({
        latest,
        versions: versions.map(
          ({ version, publishedAt, dependencies, license }) => ({
            version,
            publishedAt,
            dependencies,
            license,
          })
        ),
      });
    }
    const expected = {
      latest: "1.0.1",
      versions: [
        {
          version: "1.0.0",
          publishedAt: "2026-01-01T00:00:00.000Z",
          dependencies: { b: "~2" },
          license: null,
        },
        {
          version: "1.0.1",
          publishedAt: "2026-02-01T00:00:00.000Z",
          dependencies: {},
          license: "MIT",
        },
      ],
    };
    expect(read).toStrictEqual(Array.from({ length: 7 }, () => expected));
  });

  it("refuses metadata that isn't JSON anywhere in it, in what it doesn't keep too, as unavailable", async () => {
    const answers: Record<string, string | Uint8Array> = {
      whole: brokenAnswer('"users":{"x":[true,null,-1.5e3]}'),
      trailingComma: brokenAnswer('"users":{"x":true,}'),
      leadingZero: brokenAnswer('"users":{"x":01}'),
      signAlone: brokenAnswer('"users":-'),
      dotAlone: brokenAnswer('"users":1.'),
      exponentAlone: brokenAnswer('"users":1e+'),
      unknownWord: brokenAnswer('"users":tru'),
      missingComma: brokenAnswer('"users":[1 2]'),
      missingColon: brokenAnswer('"users" 1'),
      unknownEscape: brokenAnswer('"readme":"\\x"'),
      shortEscape: brokenAnswer('"readme":"\\u12G4"'),
      controlCharacter: brokenAnswer('"readme":"a\u0001b"'),
      singleQuotes: brokenAnswer("\"readme\":'x'"),
      cutShort: brokenAnswer('"users":{}').slice(0, -1),
      textAfter: `${brokenAnswer('"users":{}')}x`,
      twoValues: `${brokenAnswer('"users":{}')}{}`,
      notAnObject: '["name","broken"]',
      notUtf8: new Uint8Array([
        ...new TextEncoder().encode(brokenAnswer('"readme":"')),
        0xff,
        ...new TextEncoder().encode('"}'),
      ]),
    };
    const said: Record<string, string> = {};
    for (const [name, body] of Object.entries(answers)) {
      registry.override("/broken", () => new Response(body));
      // One answer after another, so each says what it came to.
      // oxlint-disable-next-line no-await-in-loop
      said[name] = await outcome(connect.npmMetadata("broken"));
    }
    expect(said).toStrictEqual({
      ...Object.fromEntries(
        Object.keys(answers).map((name) => [
          name,
          "package.registry_unavailable",
        ])
      ),
      whole: "ok",
    });
  });
});

describe("redirects", () => {
  it("follows one within the registry", async () => {
    await registry.publish({ ...leftPad, name: "@acme/pad" });
    registry.override(
      "/@acme%2fpad",
      () =>
        new Response(null, {
          status: 301,
          headers: { location: "https://registry.npmjs.org/@acme%2Fpad" },
        })
    );
    registry.override(
      "/@acme%2Fpad",
      () =>
        new Response(null, { status: 308, headers: { location: "/@acme/pad" } })
    );
    const { name, versions } = await connect.npmMetadata("@acme/pad");
    expect([name, versions.map(({ version }) => version)]).toStrictEqual([
      "@acme/pad",
      ["1.3.0"],
    ]);
    expect(registry.asked.map(({ path }) => path)).toStrictEqual([
      "/@acme%2fpad",
      "/@acme%2Fpad",
      "/@acme/pad",
    ]);
  });

  it("takes no answer for another package than the one asked for", async () => {
    await registry.publish(leftPad);
    registry.override(
      "/moved-pad",
      () =>
        new Response(null, { status: 301, headers: { location: "/left-pad" } })
    );
    await expect(outcome(connect.npmMetadata("moved-pad"))).resolves.toBe(
      "package.registry_unavailable"
    );
  });

  it("refuses one to anywhere but the registry, without following it", async () => {
    const targets = [
      "https://evil.example/left-pad",
      "http://registry.npmjs.org/left-pad",
      // Credentials in the URL, put together so no scanner takes them
      // for real ones.
      `https://${["user", "pass"].join(":")}@registry.npmjs.org/left-pad`,
      "https://registry.npmjs.org:8443/left-pad",
      "https://registry.npmjs.org.evil.example/left-pad",
      "//evil.example/left-pad",
      "ftp://registry.npmjs.org/left-pad",
      "http://169.254.169.254/latest/meta-data",
    ];
    for (const [index, location] of targets.entries()) {
      registry.override(
        `/away-${index}`,
        () => new Response(null, { status: 302, headers: { location } })
      );
    }
    const outcomes = await Promise.all(
      targets.map(
        async (_, index) => await outcome(connect.npmMetadata(`away-${index}`))
      )
    );
    expect(new Set(outcomes)).toStrictEqual(
      new Set(["package.redirect_refused"])
    );
    expect(elsewhere).toStrictEqual([]);
  });

  it("refuses a redirect without a readable target, and one that goes on too long", async () => {
    registry.override("/nowhere", () => new Response(null, { status: 307 }));
    registry.override(
      "/loop",
      () => new Response(null, { status: 302, headers: { location: "/loop" } })
    );
    await expect(outcome(connect.npmMetadata("nowhere"))).resolves.toBe(
      "package.redirect_refused"
    );
    await expect(outcome(connect.npmMetadata("loop"))).resolves.toBe(
      "package.redirect_refused"
    );
    expect(registry.asked.filter(({ path }) => path === "/loop")).toHaveLength(
      registryLimits.redirects + 1
    );
  });
});

describe("reading large metadata", () => {
  it("reads a packument of several MiB sent in small chunks whole, byte for byte", async () => {
    await registry.publish(leftPad);
    const own = await registry.answer(
      new Request(`${registry.origin}/left-pad`)
    );
    const packument: unknown = await own.json();
    // Past the first buffer twice over, so it has to grow, and every
    // chunk lands after the ones before it.
    const big = new TextEncoder().encode(
      JSON.stringify({
        ...(typeof packument === "object" ? packument : {}),
        readme: "é".repeat(2 * 1024 * 1024),
      })
    );
    const chunk = 16 * 1024;
    registry.override("/left-pad", () => {
      let at = 0;
      return new Response(
        new ReadableStream<Uint8Array>(
          {
            pull: (controller) => {
              if (at >= big.byteLength) {
                controller.close();
                return;
              }
              controller.enqueue(big.slice(at, at + chunk));
              at += chunk;
            },
          },
          { highWaterMark: 0 }
        )
      );
    });
    const metadata = await connect.npmMetadata("left-pad");
    expect({
      bytes: big.byteLength > 3 * 1024 * 1024,
      versions: metadata.versions.map(({ version, integrity }) => ({
        version,
        integrity,
      })),
    }).toStrictEqual({
      bytes: true,
      versions: [
        {
          version: "1.3.0",
          integrity: registry.integrityOf("left-pad", "1.3.0"),
        },
      ],
    });
  });

  it("reads metadata far past what it could hold whole, keeping only what it passes on: 40 MiB of versions and READMEs while other reads hold all but 8 MiB of the budget", async () => {
    // Eight reads that hold their shares, leaving this one 8 MiB: it
    // holds less than that at every moment, or it is refused as busy.
    const others = await heldReads(metadataBudgetBytes / metadataReadBytes - 2);
    const count = 1200;
    const answer = packumentStream("big", count, (index) => ({
      license: "MIT",
      dependencies: { "is-number": `^${index}.0.0` },
      peerDependencies: { react: "^19.0.0" },
      peerDependenciesMeta: { react: { optional: true } },
      readme: "x".repeat(36 * 1024),
    }));
    registry.override("/big", answer.respond);
    const metadata = await connect.npmMetadata("big");
    others.holds.letGo = true;
    const ended = await Promise.all(others.ending);
    expect({
      sentPast40MiB: answer.state.sent > 40 * 1024 * 1024,
      versions: metadata.versions.length,
      latest: metadata.latest,
      last: metadata.versions.at(-1),
      text: JSON.stringify(metadata).includes("xxxx"),
      expired: others.holds.expired,
      ended: new Set(ended),
    }).toStrictEqual({
      sentPast40MiB: true,
      versions: count,
      latest: "1.0.1199",
      last: {
        version: "1.0.1199",
        publishedAt: new Date(
          Date.parse(firstPublished) + 1199 * day
        ).toISOString(),
        integrity: `sha512-${"A".repeat(86)}==`,
        license: "MIT",
        dependencies: { "is-number": "^1199.0.0" },
        optionalDependencies: {},
        peerDependencies: { react: "^19.0.0" },
        optionalPeers: ["react"],
        deprecated: false,
        typed: false,
      },
      text: false,
      expired: false,
      ended: new Set(["package.registry_unavailable"]),
    });
  });

  it("refuses as too large a package that would keep more than one may, and cancels the rest", async () => {
    // Each version lists 200 dependencies: past `maxMetadataBytes`
    // well before the last.
    const dependencies = Object.fromEntries(
      Array.from({ length: 200 }, (_, at) => [`dependency-${at}`, "^1.0.0"])
    );
    const count = Math.ceil(maxMetadataBytes / 16_000) * 2;
    const answer = packumentStream("wide", count, () => ({ dependencies }));
    registry.override("/wide", answer.respond);
    const said = await outcome(connect.npmMetadata("wide"));
    expect({
      said,
      cancelled: answer.state.cancelled,
      versionsSent: answer.state.versions < count,
    }).toStrictEqual({
      said: "package.too_large",
      cancelled: true,
      versionsSent: true,
    });
  });

  it("refuses deeply nested packuments as unreadable instead of growing the parser stack", async () => {
    registry.override(
      "/nested",
      () =>
        new Response(
          `{"name":"nested","x":${"[".repeat(500)}${"]".repeat(500)},"versions":{}}`
        )
    );
    await expect(outcome(connect.npmMetadata("nested"))).resolves.toBe(
      "package.registry_unavailable"
    );
  });

  it("refuses packuments packed with more than 100,000 invalid version or dist-tag entries as too large", async () => {
    const encoder = new TextEncoder();
    const total = 200_000;
    const runFlood = async (field: "versions" | "dist-tags") => {
      let sent = 0;
      let cancelled = false;
      registry.override(`/flood-${field}`, () => {
        let at = 0;
        return new Response(
          new ReadableStream<Uint8Array>({
            pull: (controller) => {
              if (at === 0) {
                controller.enqueue(
                  encoder.encode(`{"name":"flood-${field}","${field}":{`)
                );
              }
              if (at >= total) {
                controller.enqueue(encoder.encode("}}"));
                controller.close();
                return;
              }
              const end = Math.min(at + 2000, total);
              let piece = "";
              for (let i = at; i < end; i += 1) {
                piece +=
                  field === "versions"
                    ? `${i === 0 ? "" : ","}"${i}":{}`
                    : `${i === 0 ? "" : ","}"latest":"x"`;
              }
              at = end;
              sent = at;
              controller.enqueue(encoder.encode(piece));
            },
            cancel: () => {
              cancelled = true;
            },
          })
        );
      });
      const said = await outcome(connect.npmMetadata(`flood-${field}`));
      return { said, cancelled, stoppedEarly: sent < total };
    };
    expect({
      versions: await runFlood("versions"),
      distTags: await runFlood("dist-tags"),
    }).toStrictEqual({
      versions: {
        said: "package.too_large",
        cancelled: true,
        stoppedEarly: true,
      },
      distTags: {
        said: "package.too_large",
        cancelled: true,
        stoppedEarly: true,
      },
    });
  });

  it("reads dist-tags.latest even when dist-tags exceeds 64 KiB of other tags", async () => {
    await registry.publish(leftPad);
    const own = await fetch(`${registry.origin}/left-pad`);
    const packument: unknown = await own.json();
    const tags: Record<string, string> = {};
    for (let i = 0; i < 3000; i += 1) {
      tags[`canary-pr-${i}-${"a".repeat(20)}`] = "1.3.0";
    }
    tags.latest = "1.3.0";
    const text = JSON.stringify({
      ...(typeof packument === "object" && packument !== null ? packument : {}),
      "dist-tags": tags,
    });
    registry.override("/left-pad", () => new Response(text));
    const metadata = await connect.npmMetadata("left-pad");
    expect({
      tagsPast64KiB: JSON.stringify(tags).length > 64 * 1024,
      latest: metadata.latest,
    }).toStrictEqual({
      tagsPast64KiB: true,
      latest: "1.3.0",
    });
  });
});

describe("keeping metadata a while", () => {
  it("keeps a package's metadata for as long as the registry's answer lets a shared cache, five minutes at most, answering it again with the registry asked nothing; never a failure, what it kept in another shape, or metadata past what it keeps", async () => {
    for (const name of [
      "left-pad",
      "aged-pad",
      "plain-pad",
      "private-pad",
      "other-pad",
      "huge-pad",
      "unaged-pad",
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- one after the other
      await registry.publish({ ...leftPad, name });
    }
    const dependencies = Object.fromEntries(
      Array.from({ length: 200 }, (_, at) => [`dependency-${at}`, "^1.0.0"])
    );
    // Each version counts some 10 KB as kept: past what is kept.
    registry.override(
      "/wide-pad",
      packumentStream("wide-pad", 300, () => ({ dependencies })).respond
    );
    // What the registry says of each answer (npm's says
    // `public, max-age=300`); none for plain-pad.
    const said: Record<string, Record<string, string>> = {
      "/left-pad": { "cache-control": "public, max-age=86400" },
      "/aged-pad": { "cache-control": "max-age=300", age: "100" },
      "/private-pad": { "cache-control": 'private="x, y", max-age=300' },
      "/other-pad": { "cache-control": "max-age=300" },
      // Past what a cache counts, as old as that, and an age not given
      // as delta-seconds: none of them kept.
      "/huge-pad": {
        "cache-control": `max-age=${"9".repeat(400)}`,
        age: "9".repeat(400),
      },
      "/unaged-pad": { "cache-control": "max-age=300", age: "soon" },
      "/wide-pad": { "cache-control": "max-age=300" },
      "/no-such-package": { "cache-control": "max-age=300" },
    };
    const registryFetch = vi.mocked(globalThis.fetch).getMockImplementation();
    vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
      const answer = await (registryFetch ?? fetch)(input, init);
      const headers = new Headers(answer.headers);
      for (const [field, value] of Object.entries(
        said[new URL(new Request(input, init).url).pathname] ?? {}
      )) {
        headers.set(field, value);
      }
      return new Response(answer.body, { status: answer.status, headers });
    });
    const cache = await caches.open(metadataCacheName);
    await cache.put(
      metadataCacheKey("other-pad"),
      Response.json(
        { name: "other-pad", versions: "as once kept" },
        { headers: { "cache-control": "max-age=300" } }
      )
    );
    const twice = async (name: string): Promise<string[]> => [
      await outcome(connect.npmMetadata(name)),
      await outcome(connect.npmMetadata(name)),
    ];
    const asks = (name: string): number =>
      registry.asked.filter(({ path }) => path === `/${name}`).length;
    const keptFor = async (name: string): Promise<string | null> => {
      const kept = await cache.match(metadataCacheKey(name));
      return kept?.headers.get("cache-control") ?? null;
    };

    const first = await connect.npmMetadata("left-pad");
    const again = await connect.npmMetadata("left-pad");
    const answered = {
      aged: await twice("aged-pad"),
      plain: await twice("plain-pad"),
      private: await twice("private-pad"),
      wide: await twice("wide-pad"),
      missing: await twice("no-such-package"),
      huge: await twice("huge-pad"),
      unaged: await twice("unaged-pad"),
    };
    const other = await connect.npmMetadata("other-pad");

    expect({
      again,
      said: answered,
      other: other.versions.map(({ version }) => version),
      asks: Object.fromEntries(
        [
          "left-pad",
          "aged-pad",
          "plain-pad",
          "private-pad",
          "wide-pad",
          "no-such-package",
          "other-pad",
          "huge-pad",
          "unaged-pad",
        ].map((name) => [name, asks(name)])
      ),
      keptFor: {
        left: await keptFor("left-pad"),
        aged: await keptFor("aged-pad"),
        plain: await keptFor("plain-pad"),
      },
    }).toStrictEqual({
      again: first,
      said: {
        aged: ["ok", "ok"],
        plain: ["ok", "ok"],
        private: ["ok", "ok"],
        wide: ["ok", "ok"],
        missing: ["package.not_found", "package.not_found"],
        huge: ["ok", "ok"],
        unaged: ["ok", "ok"],
      },
      other: ["1.3.0"],
      asks: {
        "left-pad": 1,
        "aged-pad": 1,
        "plain-pad": 2,
        "private-pad": 2,
        "wide-pad": 2,
        "no-such-package": 2,
        "other-pad": 1,
        "huge-pad": 2,
        "unaged-pad": 2,
      },
      keptFor: { left: "max-age=300", aged: "max-age=200", plain: null },
    });
  });
});

describe("refusing metadata as busy", () => {
  it("refuses at once, as busy, a read past what this isolate reads at once, cancelling its answer, and reads again once that is given back", async () => {
    const held = await heldReads(metadataBudgetBytes / metadataReadBytes);
    const unsized = streamed(4, 1024);
    registry.override("/unsized", unsized.respond);
    const refused = await outcome(connect.npmMetadata("unsized"));
    held.holds.letGo = true;
    const ended = await Promise.all(held.ending);
    // Given back however they ended: the next read goes ahead.
    await registry.publish(leftPad);
    const after = await outcome(connect.npmMetadata("left-pad"));
    expect({
      // Let go by the test, not by the holds running out first.
      expired: held.holds.expired,
      refused,
      cancelled: unsized.state.cancelled,
      ended: new Set(ended),
      after,
    }).toStrictEqual({
      expired: false,
      refused: "package.registry_busy",
      cancelled: true,
      ended: new Set(["package.registry_unavailable"]),
      after: "ok",
    });
  });

  it("counts no share past the time its read may take: one whose request was cut off never gives it back", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const held = await heldReads(metadataBudgetBytes / metadataReadBytes);
    await registry.publish(leftPad);
    const during = await outcome(connect.npmMetadata("left-pad"));
    vi.setSystemTime(Date.now() + 30_000);
    const after = await outcome(connect.npmMetadata("left-pad"));
    held.holds.letGo = true;
    await Promise.all(held.ending);
    expect({ expired: held.holds.expired, during, after }).toStrictEqual({
      expired: false,
      during: "package.registry_busy",
      after: "ok",
    });
  });

  it("refuses as busy what it kept, too, cancelling it, never reading the registry in its place", async () => {
    const held = await heldReads(metadataBudgetBytes / metadataReadBytes);
    const kept = streamed(4, 1024);
    const cache = await caches.open(metadataCacheName);
    vi.spyOn(cache, "match").mockResolvedValue(kept.respond());
    vi.spyOn(caches, "open").mockResolvedValue(cache);
    await registry.publish(leftPad);
    const refused = await outcome(connect.npmMetadata("left-pad"));
    held.holds.letGo = true;
    await Promise.all(held.ending);
    expect({
      expired: held.holds.expired,
      refused,
      cancelled: kept.state.cancelled,
      asked: registry.asked.filter(({ path }) => path === "/left-pad").length,
    }).toStrictEqual({
      expired: false,
      refused: "package.registry_busy",
      cancelled: true,
      asked: 0,
    });
  });

  it("refuses as busy, part way through, a read that would keep more than is left, cancelling the rest", async () => {
    // What is left is one read's share, and nothing to keep.
    const held = await heldReads(metadataBudgetBytes / metadataReadBytes - 1);
    const answer = packumentStream("keeping", 50, () => ({}));
    registry.override("/keeping", answer.respond);
    const refused = await outcome(connect.npmMetadata("keeping"));
    held.holds.letGo = true;
    const ended = await Promise.all(held.ending);
    expect({
      expired: held.holds.expired,
      refused,
      cancelled: answer.state.cancelled,
      partWay: answer.state.versions > 0 && answer.state.versions < 50,
      ended: new Set(ended),
    }).toStrictEqual({
      expired: false,
      refused: "package.registry_busy",
      cancelled: true,
      partWay: true,
      ended: new Set(["package.registry_unavailable"]),
    });
  });
});

/** The registry's bulk advisory endpoint, as `npm audit` asks it. */
const bulkPath = "/-/npm/v1/security/advisories/bulk";
/** An advisory as the registry sends one. */
const advisory = (more: Record<string, unknown> = {}) => ({
  id: 1_096_302,
  url: "https://github.com/advisories/GHSA-p6mc-m468-83gw",
  title: "Prototype pollution in left-pad",
  severity: "high",
  vulnerable_versions: "<1.3.1",
  cwe: ["CWE-1321"],
  cvss: { score: 7.4 },
  ...more,
});

describe("the registry's advisories, through connect", () => {
  it("asks the registry's own bulk endpoint for the packages named, and passes on theirs, read for what core needs", async () => {
    registry.advise("left-pad", advisory());
    registry.advise(
      "left-pad",
      advisory({
        id: 77,
        url: undefined,
        title: "x".repeat(400),
        severity: "low",
        // Embedded Malicious Code: malware.
        cwe: ["CWE-912", "CWE-506"],
      })
    );
    const answered = await connect.npmAdvisories({
      "left-pad": ["1.3.0"],
      clean: ["2.0.0"],
    });
    const [asked] = registry.asked;
    const body: unknown = JSON.parse(asked?.body ?? "null");
    // The registry never answers for a package named constructor.
    const unchecked = await outcome(
      connect.npmAdvisories({ constructor: ["1.0.0"], clean: ["2.0.0"] })
    );
    expect({
      answered,
      unchecked,
      asked: {
        method: asked?.method,
        path: asked?.path,
        body,
        credentials: Object.keys(asked?.headers ?? {}).filter(
          (header) => header === "authorization" || header === "cookie"
        ),
      },
      elsewhere,
    }).toStrictEqual({
      answered: {
        "left-pad": [
          {
            id: "GHSA-p6mc-m468-83gw",
            severity: "high",
            title: "Prototype pollution in left-pad",
            vulnerableVersions: "<1.3.1",
            malware: false,
          },
          {
            id: "npm:77",
            severity: "low",
            title: "x".repeat(300),
            vulnerableVersions: "<1.3.1",
            malware: true,
          },
        ],
      },
      unchecked: "package.advisories_unchecked",
      asked: {
        method: "POST",
        path: bulkPath,
        body: { "left-pad": ["1.3.0"], clean: ["2.0.0"] },
        credentials: [],
      },
      elsewhere: [],
    });
  });

  it("keeps only the packages asked about, and fails, never answering none, on an answer it can't read", async () => {
    registry.override(bulkPath, () =>
      Response.json({ asked: [advisory()], unasked: [advisory()] })
    );
    const kept = await connect.npmAdvisories({ asked: ["1.0.0"] });
    // A graph may hold many versions of one package: all asked at once.
    const manyVersions = await connect.npmAdvisories({
      asked: Array.from({ length: 65 }, (_, patch) => `1.0.${patch}`),
    });
    const failing = async (respond: () => Response) => {
      registry.override(bulkPath, respond);
      return await outcome(connect.npmAdvisories({ asked: ["1.0.0"] }));
    };
    expect({
      kept: Object.keys(kept),
      manyVersions: Object.keys(manyVersions),
      unknownSeverity: await failing(() =>
        Response.json({ asked: [advisory({ severity: "severe" })] })
      ),
      cweNotAList: await failing(() =>
        Response.json({ asked: [advisory({ cwe: "CWE-506" })] })
      ),
      noRange: await failing(() =>
        Response.json({ asked: [advisory({ vulnerable_versions: undefined })] })
      ),
      notJson: await failing(() => new Response("<html>")),
      notARecord: await failing(() => Response.json([advisory()])),
      tooMany: await failing(() =>
        Response.json({
          asked: Array.from(
            { length: registryLimits.advisoriesPerPackage + 1 },
            () => advisory()
          ),
        })
      ),
      tooLarge: await failing(() =>
        Response.json({
          asked: [
            advisory({ title: "y".repeat(registryLimits.advisoryBytes) }),
          ],
        })
      ),
      failed: await failing(() => new Response("Unavailable", { status: 503 })),
      redirected: await failing(
        () =>
          new Response(null, {
            status: 302,
            headers: { location: "https://elsewhere.example/advisories" },
          })
      ),
      elsewhere,
      invalidName: await outcome(
        connect.npmAdvisories({ "../etc": ["1.0.0"] })
      ),
    }).toStrictEqual({
      kept: ["asked"],
      manyVersions: ["asked"],
      unknownSeverity: "package.registry_unavailable",
      cweNotAList: "package.registry_unavailable",
      noRange: "package.registry_unavailable",
      notJson: "package.registry_unavailable",
      notARecord: "package.registry_unavailable",
      tooMany: "package.registry_unavailable",
      tooLarge: "package.registry_unavailable",
      failed: "package.registry_unavailable",
      redirected: "package.registry_unavailable",
      elsewhere: [],
      invalidName: "package.invalid",
    });
  });
});

/** OSV's answer to two queries: `vulns` for the first, none for the second. */
const results = (vulns: unknown[]) =>
  Response.json({ results: [{ vulns }, {}] });

describe("OSV.dev's malware reports, through connect", () => {
  it("asks OSV.dev's batch query for each version named, without credentials, and passes on only its MAL- reports", async () => {
    osv.report("left-pad", "1.3.0", "MAL-2026-12435");
    // Not a malware report: the registry's advisories carry these.
    osv.report("left-pad", "1.3.0", "GHSA-p6mc-m468-83gw");
    osv.report("left-pad", "1.3.1", "GHSA-p6mc-m468-83gw");
    const answered = await connect.npmMalwareReports({
      "left-pad": ["1.3.0", "1.3.1"],
      constructor: ["1.0.0"],
    });
    const [asked] = osv.asked;
    const body: unknown = JSON.parse(asked?.body ?? "null");
    expect({
      answered,
      asked: {
        method: asked?.method,
        path: asked?.path,
        body,
        credentials: Object.keys(asked?.headers ?? {}).filter(
          (header) => header === "authorization" || header === "cookie"
        ),
        // A redirect is never followed: refused, as any other answer.
        redirect: asked?.redirect,
      },
      elsewhere,
      registry: registry.asked.length,
    }).toStrictEqual({
      answered: [{ name: "left-pad", version: "1.3.0", id: "MAL-2026-12435" }],
      asked: {
        method: "POST",
        path: "/v1/querybatch",
        body: {
          queries: [
            {
              package: { ecosystem: "npm", name: "left-pad" },
              version: "1.3.0",
            },
            {
              package: { ecosystem: "npm", name: "left-pad" },
              version: "1.3.1",
            },
            {
              package: { ecosystem: "npm", name: "constructor" },
              version: "1.0.0",
            },
          ],
        },
        credentials: [],
        redirect: "manual",
      },
      elsewhere: [],
      registry: 0,
    });
  });

  it("asks for the versions of a graph of the most packages one holds in one batch, and refuses to be asked for more", async () => {
    osv.report("many", "1.0.999", "MAL-2026-12435");
    const answered = await connect.npmMalwareReports({
      many: versionsUpTo(dependencyMaxPackages),
    });
    const batches = osv.asked.map(
      ({ body }) =>
        z.object({ queries: z.array(z.unknown()) }).parse(JSON.parse(body))
          .queries.length
    );
    const more = await outcome(
      connect.npmMalwareReports({
        many: versionsUpTo(dependencyMaxPackages + 1),
      })
    );
    expect({ answered, batches, more, asked: osv.asked.length }).toStrictEqual({
      answered: [{ name: "many", version: "1.0.999", id: "MAL-2026-12435" }],
      batches: [1000],
      more: "package.invalid",
      asked: 1,
    });
  });

  it("fails, never answering none, on an answer it can't read or that leaves part out", async () => {
    const failing = async (respond: () => Response) => {
      osv.override(respond);
      return await outcome(
        connect.npmMalwareReports({ "left-pad": ["1.3.0", "1.3.1"] })
      );
    };
    expect({
      notJson: await failing(() => new Response("<html>")),
      noResults: await failing(() => Response.json({})),
      fewerResults: await failing(() => Response.json({ results: [{}] })),
      moreResults: await failing(() =>
        Response.json({ results: [{}, {}, {}] })
      ),
      vulnsNotAList: await failing(() =>
        Response.json({ results: [{ vulns: { id: "MAL-2026-1" } }, {}] })
      ),
      noId: await failing(() => results([{ modified: "2026-10-19" }])),
      notAReport: await failing(() => results([{ id: "MAL-../../etc" }])),
      tooMany: await failing(() =>
        results(
          Array.from(
            { length: registryLimits.osvEntriesPerVersion + 1 },
            (_, at) => ({ id: `GHSA-${String(at)}` })
          )
        )
      ),
      tooLarge: await failing(() =>
        results([
          { id: "GHSA-x", summary: "y".repeat(registryLimits.osvBytes) },
        ])
      ),
      failed: await failing(() => new Response("Unavailable", { status: 503 })),
      redirected: await failing(
        () =>
          new Response(null, {
            status: 302,
            headers: { location: "https://elsewhere.example/querybatch" },
          })
      ),
      invalidName: await outcome(
        connect.npmMalwareReports({ "../etc": ["1.0.0"] })
      ),
      elsewhere,
    }).toStrictEqual({
      notJson: "package.malware_unchecked",
      noResults: "package.malware_unchecked",
      fewerResults: "package.malware_unchecked",
      moreResults: "package.malware_unchecked",
      vulnsNotAList: "package.malware_unchecked",
      noId: "package.malware_unchecked",
      notAReport: "package.malware_unchecked",
      tooMany: "package.malware_unchecked",
      tooLarge: "package.malware_unchecked",
      failed: "package.malware_unchecked",
      redirected: "package.malware_unchecked",
      invalidName: "package.invalid",
      elsewhere: [],
    });
  });

  it("asks again, by its page token alone, for a version whose entries go on to another page, a few pages and entries at most", async () => {
    osv.pageSize(1);
    osv.report("left-pad", "1.3.0", "GHSA-p6mc-m468-83gw");
    osv.report("left-pad", "1.3.0", "MAL-2026-12435");
    osv.report("left-pad", "1.3.0", "GHSA-xxjr-mmjv-4gpg");
    const paged = await connect.npmMalwareReports({
      "left-pad": ["1.3.0"],
      clean: ["2.0.0"],
    });
    const rounds = osv.asked.map(({ body }): unknown => JSON.parse(body));
    for (let more = 0; more <= registryLimits.osvPages; more += 1) {
      osv.report("left-pad", "1.3.1", `GHSA-${String(more)}`);
    }
    const tooManyPages = await outcome(
      connect.npmMalwareReports({ "left-pad": ["1.3.1"] })
    );
    // More entries over the graph's versions than are ever read.
    const versions = Math.ceil(
      (registryLimits.osvEntries + 1) / registryLimits.osvEntriesPerVersion
    );
    osv.override(() =>
      Response.json({
        results: Array.from({ length: versions }, () => ({
          vulns: Array.from(
            { length: registryLimits.osvEntriesPerVersion },
            (_, at) => ({ id: `GHSA-${String(at)}` })
          ),
        })),
      })
    );
    const tooManyEntries = await outcome(
      connect.npmMalwareReports({
        many: Array.from({ length: versions }, (_, patch) => `1.0.${patch}`),
      })
    );
    expect({ paged, rounds, tooManyPages, tooManyEntries }).toStrictEqual({
      paged: [{ name: "left-pad", version: "1.3.0", id: "MAL-2026-12435" }],
      rounds: [
        {
          queries: [
            {
              package: { ecosystem: "npm", name: "left-pad" },
              version: "1.3.0",
            },
            { package: { ecosystem: "npm", name: "clean" }, version: "2.0.0" },
          ],
        },
        {
          queries: [
            {
              package: { ecosystem: "npm", name: "left-pad" },
              version: "1.3.0",
              page_token: "1",
            },
          ],
        },
        {
          queries: [
            {
              package: { ecosystem: "npm", name: "left-pad" },
              version: "1.3.0",
              page_token: "2",
            },
          ],
        },
      ],
      tooManyPages: "package.malware_unchecked",
      tooManyEntries: "package.malware_unchecked",
    });
  });
});
