import { brotliCompressSync, constants } from "node:zlib";

import { kitFileBrotli, kitFiles, unbrotli } from "@grasp-os/compiler";
import {
  fromHex,
  sha256Hex,
  sha256HexOfBytes,
  toBase64,
} from "@grasp-os/shared/encoding";
import { appIdSchema } from "@grasp-os/shared/ids";
import { pageKitPath } from "@grasp-os/shared/pages";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { frameObjectMaxBytes } from "../src/apps/pages/frame/builds.ts";
import { kitFileResponse } from "../src/apps/pages/frame/kit-files.ts";
import { stageFrame } from "../src/apps/pages/frame/staging.ts";
import { testApp } from "./app-definitions.ts";
import { rewritePages, sealedPagesOf } from "./app-releases-harness.ts";
import { release } from "./apps.ts";
import { mockIdp } from "./idp.ts";
import {
  addressOf,
  allowsScript,
  fromFrame,
  kitAddressesOf,
  kitFileOf,
  kitOf,
  loadFrame,
  openedStaged,
  sessionOf,
} from "./page-frames.ts";
import { signedInApi } from "./sign-in.ts";

// The kit's files, as a page's frame loads them (apps/pages/frame/kit-files.ts
// `kitFileResponse`): the platform's code, the same for every App and
// organisation, so public, under the hash of their bytes, and kept by any
// cache for a year. The ways it could fail, and what each test holds:
//
// - Other bytes at a file's address, or bytes put under a name of their
//   own hash (a bucket written without core's secret): never served, and
//   gone, so nothing caches them; the import fails, and the frame with it.
// - An older release's file gone from where it was kept, or refused
//   there: kept again at the build's next open, from the build's own
//   code or, for a sealed version, the artifact its release keeps it as,
//   so the page starts again.
// - Anything else under the kit's path: a 404 no cache keeps.
// - This release's file compressed as the release built it, to a browser
//   that takes Brotli: its twin decoded or altered on the way from the
//   static assets, or other bytes there, served for a year as code no
//   browser can read. Checked once per isolate, and served as it is
//   otherwise, logged once, the twin never asked for again; a file not
//   this release's has no twin to ask for.
// - A file of the kit's an App or a person's data could reach: none, a
//   file is code alone, and needs no cookie or session: an App's address
//   serves it to its own frame's requests, with or without its cookie.
// - An older release's file gone with its release, under a frame of a
//   build of it (a version sealed on it, a draft's last build): kept
//   where its build was staged, and served from there.

const idp = mockIdp();

const files = testApp(
  { tables: {} },
  {
    "src/routes/index.tsx": `import { createFileRoute } from "@tanstack/react-router";
import { Button } from "@grasp-os/app-kit/components/button";

function Desk() {
  return <Button>Go</Button>;
}
export const Route = createFileRoute("/")({ component: Desk });
`,
  }
);

/** An App of a builder's, which synthetic builds are staged for and opened at. */
const kitApp = async () => {
  const builder = await signedInApi(idp, "builder");
  const { id: app } = await builder.api.apps.create({ name: "Kit files" });
  return {
    app,
    by: await sessionOf(builder.session),
    origin: await addressOf(app),
  };
};

/** A kit file's `path`, asked at the App's address `origin` as its frame asks. */
const kitAsked = async (origin: string, path: string): Promise<Response> =>
  await fromFrame(`${origin}${path}`, "");

/** A synthetic build of App `app`'s whose one kit file `code` is none of this release's. */
const staged = async (app: string, code: string): Promise<string> => {
  const artifact = await sha256Hex(`kit-files:${code}`);
  await stageFrame(
    env,
    artifact,
    {
      entry: "app~desk",
      runtime: "kit~gone",
      modules: { "app~desk": 'import "kit~gone";\nexport default 1;\n' },
      addresses: { "app~desk": await sha256Hex(`desk:${code}`) },
      packages: {},
      ...(await kitOf({ "kit~gone": code })),
      css: "",
    },
    { app }
  );
  return artifact;
};

/**
 * A static assets' answer: `body` as `type`, or, for no file, the
 * frontend's page, as a path that names none is answered.
 */
const assetAnswer = (body: BodyInit | undefined, type: string): Response =>
  body === undefined
    ? new Response("<!doctype html>", {
        headers: { "content-type": "text/html; charset=utf-8" },
      })
    : new Response(body, { headers: { "content-type": type } });

describe("the kit's files", { timeout: 60_000 }, () => {
  it("are served to anyone, kept by any cache for a year, as the bytes their address and the frame's integrity name, compressed as the release built them to a browser that takes Brotli", async () => {
    const builder = await signedInApi(idp, "builder");
    const { id: app } = await builder.api.apps.create({ name: "Kit files" });
    await release(builder, app, files);
    const frame = await loadFrame(await builder.api.pages.open(app));
    if (frame === null) {
      throw new Error("An opened page has a frame");
    }
    const addresses = [...new Set(Object.values(kitAddressesOf(frame)))];
    // Without the frame's cookie: its own request, nothing else.
    const served = await Promise.all(
      addresses.map(async (address) => {
        const response = await fromFrame(address, "");
        const bytes = new Uint8Array(await response.arrayBuffer());
        const file = kitFileOf(address);
        // As a browser asks; `fetch` decodes what it gets, once.
        const compressed = await fromFrame(address, "", {
          "accept-encoding": "gzip, deflate, br, zstd",
        });
        return {
          compressed: {
            status: compressed.status,
            encoding: compressed.headers.get("content-encoding"),
            vary: compressed.headers.get("vary"),
            named:
              (await sha256HexOfBytes(
                new Uint8Array(await compressed.arrayBuffer())
              )) === file,
          },
          status: response.status,
          encoding: response.headers.get("content-encoding"),
          vary: response.headers.get("vary"),
          cache: response.headers.get("cache-control"),
          type: response.headers.get("content-type"),
          named: (await sha256HexOfBytes(bytes)) === file,
          integrity:
            frame.integrity[address] ===
            `sha256-${toBase64(fromHex(file) ?? new Uint8Array())}`,
          allowed: allowsScript(frame, address),
        };
      })
    );

    expect(addresses.length).toBeGreaterThan(1);
    expect(served).toStrictEqual(
      addresses.map(() => ({
        compressed: {
          status: 200,
          encoding: "br",
          vary: "accept-encoding, sec-fetch-site, service-worker",
          named: true,
        },
        status: 200,
        encoding: null,
        vary: "accept-encoding, sec-fetch-site, service-worker",
        cache: "public, max-age=31536000, immutable",
        type: "text/javascript; charset=utf-8",
        named: true,
        integrity: true,
        allowed: true,
      }))
    );
  });

  it("are kept apart by any cache by whose request they answered: an App's address sends one to its own frame alone, never to another site's ask", async () => {
    const builder = await signedInApi(idp, "builder");
    const { id: app } = await builder.api.apps.create({ name: "Kit sites" });
    await release(builder, app, files);
    const frame = await loadFrame(await builder.api.pages.open(app));
    if (frame === null) {
      throw new Error("An opened page has a frame");
    }
    const [address = ""] = Object.values(kitAddressesOf(frame));
    // Each as the site asking: what it gets, and what a cache keys it by.
    const answers = await Promise.all(
      ["same-origin", "same-site", "cross-site", "none"].map(async (site) => {
        const response = await fromFrame(address, "", {
          "sec-fetch-site": site,
        });
        await response.body?.cancel();
        return {
          site,
          status: response.status,
          vary: response.headers.get("vary"),
        };
      })
    );

    expect(answers).toStrictEqual([
      {
        site: "same-origin",
        status: 200,
        vary: "accept-encoding, sec-fetch-site, service-worker",
      },
      ...["same-site", "cross-site", "none"].map((site) => ({
        site,
        status: 403,
        vary: null,
      })),
    ]);
  });

  it("serves a file no release has any more from where its build kept it, and nothing at its address but its bytes", async () => {
    const { app, by, origin } = await kitApp();
    const code = `export const gone = "${crypto.randomUUID()}";\n`;
    const artifact = await staged(app, code);
    const file = await sha256Hex(code);
    const kept = await kitAsked(origin, `${pageKitPath}/${file}.js`);
    const keptCode = await kept.text();

    // Its kept bytes swapped for others: refused, and gone.
    const key = `kit-files/${file}.js`;
    await env.FILES.put(key, "export const gone = 'other';\n");
    const swapped = await kitAsked(origin, `${pageKitPath}/${file}.js`);
    const frame = await loadFrame(await openedStaged(by, app, artifact));

    expect({
      kept: { status: kept.status, same: keptCode === code },
      swapped: {
        status: swapped.status,
        cache: swapped.headers.get("cache-control"),
        left: (await env.FILES.head(key)) !== null,
      },
      // Its frame names it all the same, and its import of it fails.
      framed: frame?.modules["kit~gone"],
    }).toStrictEqual({
      kept: { status: 200, same: true },
      swapped: { status: 404, cache: "no-store", left: false },
      framed: "Not found",
    });
  });

  it("serves no bytes put under the name of their own hash without core's secret", async () => {
    const { origin } = await kitApp();
    const code = `export const planted = "${crypto.randomUUID()}";\n`;
    const file = await sha256Hex(code);
    const key = `kit-files/${file}.js`;
    await env.FILES.put(key, code);
    const planted = await kitAsked(origin, `${pageKitPath}/${file}.js`);

    expect({
      status: planted.status,
      cache: planted.headers.get("cache-control"),
      left: (await env.FILES.head(key)) !== null,
    }).toStrictEqual({ status: 404, cache: "no-store", left: false });
  });

  it("keeps again, as its frame's document is served, a file of an older release's kit gone from where it was kept, from the artifact its version's release keeps it as, and the page starts", async () => {
    const builder = await signedInApi(idp, "builder");
    const { id: app } = await builder.api.apps.create({ name: "Kit files" });
    await release(builder, app, files);
    // Its version sealed on a release whose kit had a file this one's
    // hasn't.
    const id = appIdSchema.parse(app);
    const sealed = await sealedPagesOf(id);
    const older = `export const older = "${crypto.randomUUID()}";\n`;
    const file = await sha256Hex(older);
    const code = {
      ...sealed.code,
      kit: { ...sealed.code.kit, "kit~older": file },
      kitCode: { ...sealed.code.kitCode, [file]: older },
    };
    await rewritePages(id, code);
    const first = await loadFrame(await builder.api.pages.open(app));
    await env.FILES.delete(`kit-files/${file}.js`);
    const reloaded = await loadFrame(await builder.api.pages.open(app));

    expect({
      first: first?.modules["kit~older"],
      started:
        reloaded !== null &&
        !Object.values(reloaded.modules).includes("Not found"),
      kept: reloaded?.modules["kit~older"],
    }).toStrictEqual({ first: older, started: true, kept: older });
  });

  it("serves none of this release's own files whose bytes aren't their name's, as a deploy broken so would hold them", async () => {
    const named = `export const named = "${crypto.randomUUID()}";\n`;
    const file = await sha256Hex(named);
    const other = await sha256Hex(`other:${named}`);
    // The release's static assets, holding `named` under both names.
    const assets: Fetcher = {
      fetch: async () =>
        await Promise.resolve(
          new Response(named, {
            headers: { "content-type": "text/javascript" },
          })
        ),
      connect: (address, options) => env.ASSETS.connect(address, options),
    };
    const served = { ...env, ASSETS: assets };
    const [kept, broken] = await Promise.all(
      [file, other].map(
        async (name) =>
          await kitFileResponse(
            served,
            new Request(`https://core${pageKitPath}/${name}.js`)
          )
      )
    );

    expect({
      kept: kept?.status,
      broken: [broken?.status, broken?.headers.get("cache-control")],
    }).toStrictEqual({ kept: 200, broken: [404, "no-store"] });
  });

  it("sends this release's file as its twin's bytes, as they are, to a client whose Accept-Encoding takes Brotli, and as it is to any other", async () => {
    const { files: listed } = await kitFiles(env.ASSETS);
    const file = Object.values(listed)[0] ?? "";
    const twin = new Uint8Array(
      (await kitFileBrotli(env.ASSETS, file)) ?? new ArrayBuffer(0)
    );
    // What each client is sent: the twin as it is, or the file.
    const sent = async (accept?: string): Promise<string> => {
      const response = await kitFileResponse(
        env,
        new Request(`https://core${pageKitPath}/${file}.js`, {
          headers: accept === undefined ? {} : { "accept-encoding": accept },
        })
      );
      const bytes = new Uint8Array((await response?.arrayBuffer()) ?? []);
      const encoding = response?.headers.get("content-encoding");
      const vary = response?.headers.get("vary");
      if (encoding === "br") {
        const same =
          bytes.byteLength === twin.byteLength &&
          bytes.every((byte, at) => byte === twin[at]);
        return same ? `twin, vary ${vary}` : "other bytes";
      }
      const named = (await sha256HexOfBytes(bytes)) === file;
      return named ? `file, vary ${vary}` : "other bytes";
    };
    const decoded = unbrotli(twin, frameObjectMaxBytes);
    const taken = ["br", "gzip, BR;q=0.5", "*", "identity, *;q=0.001"];
    const notTaken = [undefined, "", "gzip", "br;q=0, *", "*;q=0", "br;q=2"];

    expect({
      twin: (await sha256HexOfBytes(decoded)) === file,
      taken: await Promise.all(taken.map(sent)),
      notTaken: await Promise.all(notTaken.map(sent)),
    }).toStrictEqual({
      twin: true,
      taken: taken.map(
        () => "twin, vary accept-encoding, sec-fetch-site, service-worker"
      ),
      notTaken: notTaken.map(
        () => "file, vary accept-encoding, sec-fetch-site, service-worker"
      ),
    });
  });

  it("serves this release's file as it is when its twin isn't its bytes compressed, is missing or decompresses past the cap, logged once and the twin never asked for again; asks again after the assets failed to answer, and for no twin of a file not this release's", async () => {
    const names = [
      "notBrotli",
      "otherBytes",
      "missing",
      "bomb",
      "failing",
      "unlisted",
    ];
    const code = names.map((name) => `export const ${name} = 1;\n`);
    const hashes = await Promise.all(
      code.map(async (text) => await sha256Hex(text))
    );
    const [
      notBrotli = "",
      otherBytes = "",
      missing = "",
      bomb = "",
      failing = "",
    ] = hashes;
    const codeOf = new Map(hashes.map((file, at) => [file, code[at]]));
    const twinOf = new Map<string, BodyInit>([
      [notBrotli, new TextEncoder().encode(code[0])],
      [otherBytes, brotliCompressSync("export const otherBytes = 2;\n")],
      // A few KB that would decompress past what core reads.
      [
        bomb,
        brotliCompressSync(new Uint8Array(frameObjectMaxBytes + 1), {
          params: { [constants.BROTLI_PARAM_QUALITY]: 1 },
        }),
      ],
    ]);
    const listed = hashes.slice(0, -1);
    const listing = JSON.stringify({
      version: "twins",
      files: Object.fromEntries(listed.map((file, at) => [`kit~${at}`, file])),
      lazy: [],
    });
    // The release's static assets.
    const twinsAsked: string[] = [];
    const assets: Fetcher = {
      fetch: async (input) => {
        const { pathname } = new URL(
          input instanceof Request ? input.url : String(input)
        );
        const name = pathname.slice(pathname.lastIndexOf("/") + 1);
        if (name.endsWith(".json")) {
          return await Promise.resolve(
            assetAnswer(listing, "application/json")
          );
        }
        if (name.endsWith(".js.br")) {
          const file = name.slice(0, -".js.br".length);
          twinsAsked.push(file);
          return await Promise.resolve(
            file === failing
              ? new Response("Unavailable", { status: 503 })
              : assetAnswer(twinOf.get(file), "application/octet-stream")
          );
        }
        return await Promise.resolve(
          assetAnswer(
            codeOf.get(name.slice(0, -".js".length)),
            "text/javascript; charset=utf-8"
          )
        );
      },
      connect: (address, options) => env.ASSETS.connect(address, options),
    };
    const served = async () =>
      await Promise.all(
        hashes.map(async (file) => {
          const response = await kitFileResponse(
            { ...env, ASSETS: assets },
            new Request(`https://core${pageKitPath}/${file}.js`, {
              headers: { "accept-encoding": "br" },
            })
          );
          return {
            status: response?.status,
            encoding: response?.headers.get("content-encoding"),
            code: await response?.text(),
          };
        })
      );
    const logged = vi.spyOn(console, "error").mockReturnValue();
    let first: Awaited<ReturnType<typeof served>> = [];
    let again: Awaited<ReturnType<typeof served>> = [];
    let logs: string[] = [];
    try {
      first = await served();
      again = await served();
      logs = logged.mock.calls.map(([fields]: unknown[]) =>
        JSON.stringify(fields)
      );
    } finally {
      logged.mockRestore();
    }

    const plain = code.map((text) => ({
      status: 200,
      encoding: null,
      code: text,
    }));
    expect({
      first,
      again,
      twinsAsked: twinsAsked.toSorted(),
      logs: logs.toSorted(),
    }).toStrictEqual({
      first: plain,
      again: plain,
      twinsAsked: [...listed, failing].toSorted(),
      logs: [notBrotli, otherBytes, missing, bomb]
        .map((file) =>
          JSON.stringify({
            event: "page_frame.kit_file_corrupt",
            file,
            kept: "assets-brotli",
          })
        )
        .toSorted(),
    });
  });

  it("serves this release's file as it is while its listing fails to answer, its twin once it does, to concurrent first requests alike", async () => {
    const code = "export const listedLater = 1;\n";
    const file = await sha256Hex(code);
    const listing = JSON.stringify({
      version: "later",
      files: { "kit~later": file },
      lazy: [],
    });
    const twin = brotliCompressSync(code);
    // The release's static assets, whose listings fail to answer at first.
    let listingFails = true;
    const assets: Fetcher = {
      fetch: async (input) => {
        const { pathname } = new URL(
          input instanceof Request ? input.url : String(input)
        );
        if (pathname.endsWith(".json")) {
          return await Promise.resolve(
            listingFails
              ? new Response("Unavailable", { status: 503 })
              : assetAnswer(listing, "application/json")
          );
        }
        return await Promise.resolve(
          pathname.endsWith(".js.br")
            ? assetAnswer(twin, "application/octet-stream")
            : assetAnswer(code, "text/javascript; charset=utf-8")
        );
      },
      connect: (address, options) => env.ASSETS.connect(address, options),
    };
    const served = async () => {
      const response = await kitFileResponse(
        { ...env, ASSETS: assets },
        new Request(`https://core${pageKitPath}/${file}.js`, {
          headers: { "accept-encoding": "br" },
        })
      );
      const bytes = new Uint8Array((await response?.arrayBuffer()) ?? []);
      const encoding = response?.headers.get("content-encoding") ?? null;
      return {
        status: response?.status,
        encoding,
        code:
          encoding === "br"
            ? new TextDecoder().decode(unbrotli(bytes, frameObjectMaxBytes))
            : new TextDecoder().decode(bytes),
      };
    };
    const whileFailing = await Promise.all([served(), served()]);
    listingFails = false;
    const answered = await Promise.all([served(), served()]);

    expect({ whileFailing, answered }).toStrictEqual({
      whileFailing: [0, 1].map(() => ({ status: 200, encoding: null, code })),
      answered: [0, 1].map(() => ({ status: 200, encoding: "br", code })),
    });
  });

  it("keeps a build's kit files alone, nothing else its code holds", async () => {
    const { app, origin } = await kitApp();
    const loaded = `export const loaded = "${crypto.randomUUID()}";\n`;
    const besides = `export const besides = "${crypto.randomUUID()}";\n`;
    const kit = await kitOf({ "kit~loaded": loaded });
    const extra = await sha256Hex(besides);
    const artifact = await sha256Hex(`besides:${besides}`);
    await stageFrame(
      env,
      artifact,
      {
        entry: "app~desk",
        runtime: "kit~loaded",
        modules: {
          "app~desk": 'import "kit~loaded";\nexport default 1;\n',
        },
        addresses: { "app~desk": await sha256Hex(`desk:${besides}`) },
        packages: {},
        ...kit,
        kitCode: { ...kit.kitCode, [extra]: besides },
        css: "",
      },
      { app }
    );

    const loadedSha256Hex = await sha256Hex(loaded);
    const [kept, notKept] = await Promise.all([
      kitAsked(origin, `${pageKitPath}/${loadedSha256Hex}.js`),
      kitAsked(origin, `${pageKitPath}/${extra}.js`),
    ]);

    expect({ loaded: kept.status, besides: notKept.status }).toStrictEqual({
      loaded: 200,
      besides: 404,
    });
  });

  it("answers nothing but a file under the kit's path", async () => {
    const { origin } = await kitApp();
    const file = await sha256Hex("no such file");
    const asked = await Promise.all(
      [
        `${pageKitPath}/${file}.js`,
        `${pageKitPath}/${file.toUpperCase()}.js`,
        `${pageKitPath}/${file.slice(1)}.js`,
        `${pageKitPath}/${file}.js/`,
        `${pageKitPath}/${file}`,
        `${pageKitPath}/`,
        `${pageKitPath}/x/${file}.js`,
      ].map(async (path) => {
        const response = await kitAsked(origin, path);
        return [response.status, response.headers.get("cache-control")];
      })
    );

    expect(asked).toStrictEqual(asked.map(() => [404, "no-store"]));
  });
});
