import { brotliCompressSync } from "node:zlib";

import { kitFileBrotli, kitFiles, unbrotli } from "@grasp-os/compiler";
import {
  fromHex,
  sha256Hex,
  sha256HexOfBytes,
  toBase64,
  toBase64Url,
} from "@grasp-os/shared/encoding";
import { appIdSchema } from "@grasp-os/shared/ids";
import { canonicalJson } from "@grasp-os/shared/json";
import type { Json } from "@grasp-os/shared/json";
import { pageKitPath } from "@grasp-os/shared/pages";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { sealedPage } from "../src/app-releases.ts";
import { derivedHmacKey } from "../src/derived-keys.ts";
import {
  frameAccess,
  frameObjectMaxBytes,
  kitFileResponse,
  stageFrame,
} from "../src/page-frame.ts";
import { pageArtifact } from "../src/pages.ts";
import { testApp } from "./app-definitions.ts";
import { rewritePages } from "./app-releases-harness.ts";
import { release } from "./apps.ts";
import { mockIdp } from "./idp.ts";
import {
  allowsScript,
  kitAddressesOf,
  kitFileOf,
  kitOf,
  loadFrame,
  pathOf,
  routed,
} from "./page-frames.ts";
import { signedInApi } from "./sign-in.ts";

// The kit's files, as a page's frame loads them (page-frame.ts
// `kitFileResponse`): the platform's code, the same for every App and
// organisation, so public, under the hash of their bytes, and kept by any
// cache for a year. The ways it could fail, and what each test holds:
//
// - Other bytes at a file's address, or bytes put under a name of their
//   own hash (a bucket written without core's secret): never served, and
//   gone, so nothing caches them; the import fails, and the frame with it.
// - An older release's file gone from where it was kept, or refused
//   there: kept again from the build's own code at the build's next open,
//   so the page starts again.
// - Anything else under the kit's path: a 404 no cache keeps.
// - This release's file compressed as the release built it, to a browser
//   that takes Brotli: its twin decoded or altered on the way from the
//   static assets, or other bytes there, served for a year as code no
//   browser can read. Checked once per isolate, and served as it is
//   otherwise, logged once, the twin never asked for again; a file not
//   this release's has no twin to ask for.
// - A file of the kit's an App or a person's data could reach: none, a
//   file is code alone, and needs no token or session.
// - An older release's file gone with its release, under a frame of a
//   build of it (a version sealed on it, a draft's last build): kept
//   where its build was staged, and served from there.
// - A frame of the release before, staged during the deploy: served with
//   its kit's modules as that release kept them, for one release.

const idp = mockIdp();

const files = testApp(
  { name: "Kit files", tables: {} },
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

/** Core's MAC under `purpose` over `subject`, as staging makes one. */
const macOf = async (purpose: string, subject: Json): Promise<string> => {
  const key = await derivedHmacKey(env, purpose, ["sign", "verify"]);
  return toBase64Url(
    new Uint8Array(
      await crypto.subtle.sign(
        "HMAC",
        key,
        new TextEncoder().encode(canonicalJson(subject))
      )
    )
  );
};

/** A module's Subresource Integrity, as the release before named one. */
const sri = async (text: string): Promise<string> =>
  `sha384-${toBase64(
    new Uint8Array(
      await crypto.subtle.digest("SHA-384", new TextEncoder().encode(text))
    )
  )}`;

/** A synthetic build whose one kit file `code` is none of this release's. */
const staged = async (code: string): Promise<string> => {
  const artifact = await sha256Hex(`kit-files:${code}`);
  await stageFrame(env, artifact, {
    entry: "app~desk",
    runtime: "kit~gone",
    modules: { "app~desk": 'import "kit~gone";\nexport default 1;\n' },
    addresses: { "app~desk": await sha256Hex(`desk:${code}`) },
    ...(await kitOf({ "kit~gone": code })),
    css: "",
  });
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
    // Without a session or token: the router's request, nothing else.
    const served = await Promise.all(
      addresses.map(async (address) => {
        const response = await routed(pathOf(address));
        const bytes = new Uint8Array(await response.arrayBuffer());
        const file = kitFileOf(address);
        // As a browser asks; `fetch` decodes what it gets, once.
        const compressed = await routed(pathOf(address), {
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
          cors: response.headers.get("access-control-allow-origin"),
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
          vary: "accept-encoding",
          named: true,
        },
        status: 200,
        encoding: null,
        vary: "accept-encoding",
        cache: "public, max-age=31536000, immutable",
        cors: "*",
        type: "text/javascript; charset=utf-8",
        named: true,
        integrity: true,
        allowed: true,
      }))
    );
  });

  it("serves a file no release has any more from where its build kept it, and nothing at its address but its bytes", async () => {
    const code = `export const gone = "${crypto.randomUUID()}";\n`;
    const artifact = await staged(code);
    const file = await sha256Hex(code);
    const kept = await routed(`${pageKitPath}/${file}.js`);
    const keptCode = await kept.text();

    // Its kept bytes swapped for others: refused, and gone.
    const key = `kit-files/${file}.js`;
    await env.FILES.put(key, "export const gone = 'other';\n");
    const swapped = await routed(`${pageKitPath}/${file}.js`);
    const frame = await loadFrame({
      artifact,
      frameToken: await frameAccess(env, artifact),
    });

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
    const code = `export const planted = "${crypto.randomUUID()}";\n`;
    const file = await sha256Hex(code);
    const key = `kit-files/${file}.js`;
    await env.FILES.put(key, code);
    const planted = await routed(`${pageKitPath}/${file}.js`);

    expect({
      status: planted.status,
      cache: planted.headers.get("cache-control"),
      left: (await env.FILES.head(key)) !== null,
    }).toStrictEqual({ status: 404, cache: "no-store", left: false });
  });

  it("keeps again, at the next open, a file of an older release's kit gone from where it was kept, and the page starts", async () => {
    const builder = await signedInApi(idp, "builder");
    const { id: app } = await builder.api.apps.create({ name: "Kit files" });
    await release(builder, app, files);
    // Its version sealed on a release whose kit had a file this one's
    // hasn't.
    const id = appIdSchema.parse(app);
    const sealed = await sealedPage(env, id, 1);
    const older = `export const older = "${crypto.randomUUID()}";\n`;
    const file = await sha256Hex(older);
    const code = {
      ...sealed.code,
      kit: { ...sealed.code.kit, "kit~older": file },
      kitCode: { ...sealed.code.kitCode, [file]: older },
    };
    await rewritePages(
      id,
      JSON.stringify({ code, artifact: await pageArtifact("production", code) })
    );
    const opened = await builder.api.pages.open(app);
    await env.FILES.delete(`kit-files/${file}.js`);
    const lost = await loadFrame(opened);
    const reopened = await loadFrame(await builder.api.pages.open(app));

    expect({
      lost: lost?.modules["kit~older"],
      started:
        reopened !== null &&
        !Object.values(reopened.modules).includes("Not found"),
      kept: reopened?.modules["kit~older"],
    }).toStrictEqual({ lost: "Not found", started: true, kept: older });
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
      taken: taken.map(() => "twin, vary accept-encoding"),
      notTaken: notTaken.map(() => "file, vary accept-encoding"),
    });
  });

  it("serves this release's file as it is, logged once and its twin never asked for again, when the twin isn't its bytes compressed, and asks for no twin of a file not this release's", async () => {
    const code = [
      "export const notBrotli = 1;\n",
      "export const otherBytes = 1;\n",
      "export const unlisted = 1;\n",
    ];
    const [notBrotli = "", otherBytes = "", unlisted = ""] = await Promise.all(
      code.map(async (text) => await sha256Hex(text))
    );
    const codeOf = new Map([
      [notBrotli, code[0]],
      [otherBytes, code[1]],
      [unlisted, code[2]],
    ]);
    const twinOf = new Map([
      [notBrotli, new TextEncoder().encode(code[0])],
      [otherBytes, brotliCompressSync("export const otherBytes = 2;\n")],
    ]);
    const listing = JSON.stringify({
      version: "twins",
      files: { "kit~notBrotli": notBrotli, "kit~otherBytes": otherBytes },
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
            assetAnswer(twinOf.get(file), "application/octet-stream")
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
    const asked = [notBrotli, otherBytes, unlisted];
    const served = async () =>
      await Promise.all(
        asked.map(async (file) => {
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
    const first = await served();
    const again = await served();
    const logs = logged.mock.calls.map(([fields]: unknown[]) =>
      JSON.stringify(fields)
    );
    logged.mockRestore();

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
      twinsAsked: [notBrotli, otherBytes].toSorted(),
      logs: [notBrotli, otherBytes]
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

  it("keeps a build's kit files alone, nothing else its code holds", async () => {
    const loaded = `export const loaded = "${crypto.randomUUID()}";\n`;
    const besides = `export const besides = "${crypto.randomUUID()}";\n`;
    const kit = await kitOf({ "kit~loaded": loaded });
    const extra = await sha256Hex(besides);
    const artifact = await sha256Hex(`besides:${besides}`);
    await stageFrame(env, artifact, {
      entry: "app~desk",
      runtime: "kit~loaded",
      modules: { "app~desk": 'import "kit~loaded";\nexport default 1;\n' },
      addresses: { "app~desk": await sha256Hex(`desk:${besides}`) },
      ...kit,
      kitCode: { ...kit.kitCode, [extra]: besides },
      css: "",
    });

    const [kept, notKept] = await Promise.all([
      routed(`${pageKitPath}/${await sha256Hex(loaded)}.js`),
      routed(`${pageKitPath}/${extra}.js`),
    ]);

    expect({ loaded: kept.status, besides: notKept.status }).toStrictEqual({
      loaded: 200,
      besides: 404,
    });
  });

  it("answers nothing but a file under the kit's path", async () => {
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
        const response = await routed(path);
        return [response.status, response.headers.get("cache-control")];
      })
    );

    expect(asked).toStrictEqual(asked.map(() => [404, "no-store"]));
  });

  it("serves a frame the release before staged, its kit's modules behind their token, during a deploy", async () => {
    // Staged as the release before stages a build: its kit's modules in a
    // directory of their set, under core's MAC, and a manifest of format 4.
    const kitCode = `export const before = "${crypto.randomUUID()}";\n`;
    const appCode = 'import "kit~before";\nexport default 1;\n';
    const kitHash = await sha256Hex(canonicalJson(["kit~before", kitCode]));
    const appHash = await sha256Hex(appCode);
    const artifact = await sha256Hex(`release-before:${kitCode}`);
    const kitScope = `kit-${await sha256Hex(
      canonicalJson(["kit", { "kit~before": kitHash }])
    )}`;
    for (const [scope, hash, text] of [
      [kitScope, kitHash, kitCode],
      [artifact, appHash, appCode],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- two, one after the other
      await env.FILES.put(`page-modules/${scope}/${hash}.js`, text, {
        customMetadata: {
          // oxlint-disable-next-line no-await-in-loop -- see above
          mac: await macOf("grasp-os page module", [
            scope,
            hash,
            // oxlint-disable-next-line no-await-in-loop -- see above
            await sha256Hex(text),
          ]),
        },
      });
    }
    const manifest = JSON.stringify({
      entry: "app~desk",
      runtime: "kit~before",
      css: "",
      scope: artifact,
      kit: { "kit~before": kitHash },
      app: { "app~desk": appHash },
      integrity: {
        [kitHash]: await sri(kitCode),
        [appHash]: await sri(appCode),
      },
      preview: false,
    });
    await env.FILES.put(`page-frames/${artifact}.v4.json`, manifest, {
      customMetadata: {
        mac: await macOf("grasp-os page frame manifest", [artifact, manifest]),
      },
    });
    const frame = await loadFrame({
      artifact,
      frameToken: await frameAccess(env, artifact),
    });
    const address = frame?.addresses["kit~before"] ?? "";
    const page = await routed(pathOf(frame?.page.entry ?? "https://core/"));

    expect({
      kit: frame?.modules["kit~before"],
      app: await page.text(),
      tokened: new URL(address).searchParams.has("token"),
      allowed: frame !== null && allowsScript(frame, address),
    }).toStrictEqual({
      kit: kitCode,
      app: appCode,
      tokened: true,
      allowed: true,
    });
  });
});
