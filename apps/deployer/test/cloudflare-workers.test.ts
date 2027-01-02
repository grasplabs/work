import { encodeAsset } from "@grasp-os/shared/release";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { createD1Database } from "../src/cloudflare/accounts.ts";
import { cloudflareApi } from "../src/cloudflare/api.ts";
import { D1MigrationError } from "../src/cloudflare/d1-migration-error.ts";
import {
  applyD1Migrations,
  queryD1,
  uploadTargetAssets,
  uploadTargetScript,
} from "../src/cloudflare/workers.ts";
import type {
  AssetFile,
  ScriptTarget,
  WorkerModule,
  WorkerUpload,
} from "../src/cloudflare/workers.ts";
import { mockCloudflareApi } from "./cloudflare-api-mock.ts";
import { scriptStartupTimeMs } from "./cloudflare-api-workers.ts";

const token = "test-deployer-token-0123456789";
const cloudflare = mockCloudflareApi(token);
const api = cloudflareApi({ token, retryDelayMs: 0 });

const encoder = new TextEncoder();

/** A module `name` of `type` holding `content`. */
const workerModule = (
  name: string,
  type: string,
  content: string
): WorkerModule => {
  const bytes = encoder.encode(content);
  return {
    name,
    type,
    size: bytes.byteLength,
    stream: async () => await Promise.resolve(new Blob([bytes]).stream()),
  };
};

/**
 * A release's core Worker: one module, one binding, tagged `releaseId`,
 * serving the static files uploaded under `assetsJwt`, if any.
 */
const release = (releaseId: string, assetsJwt?: string): WorkerUpload => ({
  releaseId,
  metadata: {
    main_module: "index.js",
    compatibility_date: "2026-09-15",
    bindings: [
      { type: "plain_text", name: "PLATFORM_CHANGE", text: releaseId },
    ],
    ...(assetsJwt === undefined
      ? {}
      : { assets: { config: { run_worker_first: true } } }),
  },
  modules: [
    workerModule(
      "index.js",
      "application/javascript+module",
      `export default { fetch: () => new Response("${releaseId}") };`
    ),
    workerModule("skills/SKILL.md", "text/plain", "# Skill"),
  ],
  ...(assetsJwt === undefined ? {} : { assetsJwt }),
});

/** Release `releaseId` deployed to `target`: its static files `files`, then its script. */
const deploy = async (
  target: ScriptTarget,
  releaseId: string,
  files: readonly AssetFile[]
): Promise<void> => {
  const assetsJwt = await uploadTargetAssets(api, target, files);
  await uploadTargetScript(api, target, release(releaseId, assetsJwt));
};

/** A static file at `path` holding `content`, of type `type`. */
const file = async (
  path: string,
  content: string,
  type = "text/plain"
): Promise<AssetFile> => {
  const bytes = encoder.encode(content);
  const { key, base64 } = await encodeAsset(bytes, path);
  return {
    path,
    key,
    size: bytes.length,
    type,
    readBase64: async () => await Promise.resolve(base64),
  };
};

const mebibyte = 1024 * 1024;

/**
 * `count` static files of `size` zero bytes each, numbered from `first`,
 * sharing one base64 encoded up front: only how a deploy groups them is
 * tested, so each has a key of its own without encoding its own copy.
 */
const zeroFiles = async (
  first: number,
  count: number,
  size: number
): Promise<AssetFile[]> => {
  const { base64 } = await encodeAsset(new Uint8Array(size), "/zeros.wasm");
  return Array.from({ length: count }, (_, offset) => {
    const index = first + offset;
    return {
      path: `/chunk-${index}.wasm`,
      key: index.toString(16).padStart(32, "0"),
      size,
      type: "application/wasm",
      readBase64: async () => await Promise.resolve(base64),
    };
  });
};

/** Base64's padding, at the end. */
const padding = /[=]*$/u;

/**
 * A version's assets metadata: its config, and whether its token came from
 * a completed upload (`complete-`) or straight from the session (`assets-`).
 */
const assetsOf = (metadata: Record<string, unknown>) => {
  const { config, jwt } = z
    .object({ config: z.unknown(), jwt: z.string() })
    .parse(metadata.assets);
  return { config, completed: jwt.startsWith("complete-") };
};

/** The namespace a client's scripts are uploaded to. */
const namespace = "grasp-clients";

/** Script `grasp-os-core` in the account's namespace. */
const core = (accountId: string): ScriptTarget => ({
  accountId,
  scriptName: "grasp-os-core",
  namespace,
});

/** A new account with the namespace in it. */
const namespaced = () => {
  const account = cloudflare.addAccount();
  account.namespaces.set(namespace, new Map());
  return account;
};

/** A new D1 database `name` in the account, in the EU. */
const database = async (accountId: string, name: string) =>
  await createD1Database(api, accountId, name, "eu");

const wasm = async (type: string): Promise<AssetFile> =>
  await file("/_compiler/v1/esbuild.wasm", "\0asm", type);

describe("static assets", () => {
  it("uploads only the files the account lacks, and names them in each upload", async () => {
    const account = namespaced();
    const files = await Promise.all([
      file("/index.html", "<!doctype html>"),
      file("/app.js", "console.log(1)"),
      file("/app.css", "body{}"),
    ]);
    await deploy(core(account.id), "26.01.1", files);
    const firstUploads = cloudflare.calls.filter(({ path }) =>
      path.endsWith("/workers/assets/upload")
    );
    await deploy(core(account.id), "26.01.2", [
      ...files,
      await file("/new.js", "1"),
    ]);
    const allUploads = cloudflare.calls.filter(({ path }) =>
      path.endsWith("/workers/assets/upload")
    );

    // Three small files in one request, then only the new one.
    expect(firstUploads).toHaveLength(1);
    expect(allUploads).toHaveLength(2);
    expect(account.assets.size).toBe(4);
    for (const { headers } of allUploads) {
      expect(headers.get("authorization")).not.toBe(`Bearer ${token}`);
    }
    const versions =
      account.namespaces.get(namespace)?.get("grasp-os-core")?.versions ?? [];
    expect(versions.map(({ metadata }) => assetsOf(metadata))).toStrictEqual(
      versions.map(() => ({
        config: { run_worker_first: true },
        completed: true,
      }))
    );
  });

  it("logs how many files and bytes each upload session asks for, counts only", async () => {
    const account = namespaced();
    const files = await Promise.all([
      file("/index.html", "<!doctype html>"),
      file("/app.js", "console.log(1)"),
    ]);
    await deploy(core(account.id), "26.01.1", files);
    const added = await file("/new.js", "1");
    const entries: unknown[] = [];
    const logged = vi
      .spyOn(console, "info")
      .mockImplementation((entry: unknown) => {
        entries.push(entry);
      });
    try {
      await deploy(core(account.id), "26.01.2", [...files, added]);
    } finally {
      logged.mockRestore();
    }
    const sessions = entries.filter(
      (entry) =>
        typeof entry === "object" &&
        entry !== null &&
        Reflect.get(entry, "event") === "deploy.assets_session"
    );

    expect(sessions).toStrictEqual([
      {
        event: "deploy.assets_session",
        script: "grasp-os-core",
        files: 3,
        bytes: [...files, added].reduce((total, { size }) => total + size, 0),
        asked: 1,
        askedBytes: added.size,
      },
    ]);
  });

  it("names each file by the key the release manifest gives it (Wrangler's shape and extension rule, with SHA-256) bound to its type, dot-files included", async () => {
    const account = namespaced();
    await deploy(
      core(account.id),
      "26.01.1",
      await Promise.all([
        file("/index.html", "<html></html>"),
        file("/.hidden", "x"),
        file("/.well-known/security.txt", "x"),
        file("/a.tar.gz", "x"),
      ])
    );

    const session = cloudflare.calls.find(({ path }) =>
      path.endsWith("/assets-upload-session")
    );
    // Wrangler's key with SHA-256 in place of BLAKE3: base64 of the
    // contents, then the extension as Node's path.extname finds it (none
    // for a dot-file, the last for a.tar.gz); then that key, a newline and
    // the file's type, hashed again and cut to 32. Worked out with Node.
    expect(session?.body).toStrictEqual({
      manifest: {
        "/index.html": { hash: "19e91371c32f3214fc69ea207074a888", size: 13 },
        "/.hidden": { hash: "fb6b5177c1a39410e400a12a2f3c0b00", size: 1 },
        "/.well-known/security.txt": {
          hash: "f945fe61bad9a4aa7c8540c88c5cea3a",
          size: 1,
        },
        "/a.tar.gz": { hash: "321c5b73a6f69713cfb2cec1c7f50077", size: 1 },
      },
    });
    expect(account.assets.size).toBe(4);
    // Each file goes up as the base64 of its contents.
    const parts: [string, FormDataEntryValue][] = cloudflare.calls
      .filter(({ path }) => path.endsWith("/workers/assets/upload"))
      .flatMap(({ body }) =>
        body instanceof FormData ? [...body.entries()] : []
      );
    const uploaded = Object.fromEntries(
      await Promise.all(
        parts.map(async ([hash, part]): Promise<[string, string]> => [
          hash,
          part instanceof Blob ? await part.text() : part,
        ])
      )
    );
    expect(uploaded).toStrictEqual({
      "19e91371c32f3214fc69ea207074a888": btoa("<html></html>"),
      fb6b5177c1a39410e400a12a2f3c0b00: btoa("x"),
      f945fe61bad9a4aa7c8540c88c5cea3a: btoa("x"),
      "321c5b73a6f69713cfb2cec1c7f50077": btoa("x"),
    });
  });

  it("uploads a file the account holds again when its type changes, and the account serves it with the new one", async () => {
    const account = namespaced();
    await deploy(core(account.id), "26.01.1", [
      await wasm("application/octet-stream"),
    ]);
    await deploy(core(account.id), "26.01.2", [await wasm("application/wasm")]);

    const uploads = cloudflare.calls.filter(({ path }) =>
      path.endsWith("/workers/assets/upload")
    );
    const sessions = cloudflare.calls.filter(({ path }) =>
      path.endsWith("/assets-upload-session")
    );
    const served = z
      .object({
        manifest: z.record(z.string(), z.object({ hash: z.string() })),
      })
      .parse(sessions.at(-1)?.body).manifest["/_compiler/v1/esbuild.wasm"];
    expect(uploads).toHaveLength(2);
    expect(account.assets.get(served?.hash ?? "")).toBe("application/wasm");
  });

  it("uploads a first deploy's files within a deadline its requests' latency sets, not one a file", async () => {
    const account = namespaced();
    const files = await Promise.all(
      Array.from(
        { length: 40 },
        async (_, index) => await file(`/chunk-${index}.js`, `export ${index};`)
      )
    );
    // Each upload answered after 200 ms. They fit one request, so 200 ms
    // and a second's margin; one file a request would take 8 s.
    const latencyMs = 200;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const request = new Request(input, init);
      if (new URL(request.url).pathname.endsWith("/workers/assets/upload")) {
        await scheduler.wait(latencyMs);
      }
      return await cloudflare.fetch(request);
    });

    await uploadTargetAssets(api, core(account.id), files, {
      signal: AbortSignal.timeout(latencyMs + 1000),
    });

    expect(account.assets.size).toBe(40);
  });

  it("uploads a first deploy's files with small ones sharing up to 8 MiB a request, three at a time, and a larger one alone", async () => {
    const account = namespaced();
    // Thirty files of 1 MiB and two of 9 MiB.
    const files = [
      ...(await zeroFiles(0, 30, mebibyte)),
      ...(await zeroFiles(30, 2, 9 * mebibyte)),
    ];
    // Answered after a moment, so the requests overlap as they would.
    const latencyMs = 20;
    const active = new Set<{ files: number; raw: number; alongside: number }>();
    const requests: { files: number; raw: number; alongside: number }[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const request = new Request(input, init);
      if (!new URL(request.url).pathname.endsWith("/workers/assets/upload")) {
        return await cloudflare.fetch(request);
      }
      const sent = { files: 0, raw: 0, alongside: 0 };
      active.add(sent);
      requests.push(sent);
      for (const each of active) {
        each.alongside = Math.max(each.alongside, active.size);
      }
      try {
        const form = await request.clone().formData();
        // Each part's raw size, from its base64's length and padding.
        const sizes = await Promise.all(
          [...form.values()].map(async (part) => {
            const tail =
              part instanceof Blob ? await part.slice(-2).text() : "";
            const length = part instanceof Blob ? part.size : 0;
            return (length / 4) * 3 - (padding.exec(tail)?.[0].length ?? 0);
          })
        );
        sent.files = sizes.length;
        sent.raw = sizes.reduce((total, size) => total + size, 0);
        await scheduler.wait(latencyMs);
        return await cloudflare.fetch(request);
      } finally {
        active.delete(sent);
      }
    });

    await uploadTargetAssets(api, core(account.id), files);

    const budget = 8 * mebibyte;
    expect({
      stored: account.assets.size,
      files: requests
        .map(({ files: count }) => count)
        .toSorted((a, b) => a - b),
      alongside: Math.max(...requests.map(({ alongside }) => alongside)),
      shared: requests
        .filter(({ files: count }) => count > 1)
        .every(({ raw }) => raw <= budget),
      large: requests
        .filter(({ raw }) => raw > budget)
        .map(({ alongside }) => alongside),
    }).toStrictEqual({
      stored: 32,
      // Eight 1 MiB files a request, then each 9 MiB file on its own.
      files: [1, 1, 6, 8, 8, 8],
      alongside: 3,
      shared: true,
      large: [1, 1],
    });
  });

  it("names files the account already holds by the session's token", async () => {
    const account = namespaced();
    const files = [await file("/index.html", "<!doctype html>")];
    await deploy(core(account.id), "26.01.1", files);
    await deploy(core(account.id), "26.01.2", files);
    const uploads = cloudflare.calls.filter(({ path }) =>
      path.endsWith("/workers/assets/upload")
    );
    expect(uploads).toHaveLength(1);
    const [, second] =
      account.namespaces.get(namespace)?.get("grasp-os-core")?.versions ?? [];
    expect(assetsOf(second?.metadata ?? {})).toMatchObject({
      completed: false,
    });
  });
});

/** Module `at`, holding its place, whose bytes come once `before` is done. */
const placed = (
  at: number,
  opened: () => void,
  before: () => Promise<void>,
  cancelled?: () => void
): WorkerModule => {
  const module = workerModule(`${at}.js`, "text/plain", String(at));
  return {
    ...module,
    stream: async () => {
      opened();
      return await Promise.resolve(
        new ReadableStream(
          {
            pull: async (controller) => {
              await before();
              controller.enqueue(encoder.encode(String(at)));
              controller.close();
            },
            cancel: () => {
              cancelled?.();
            },
          },
          // Nothing is read before someone asks for it.
          { highWaterMark: 0 }
        )
      );
    },
  };
};

describe("a script of many modules", () => {
  const target = { accountId: "", scriptName: "", namespace: "" };
  const done = { success: true, errors: [], messages: [], result: null };

  /**
   * Uploads `modules` to an API that reads each attempt's form and gives it
   * `answer`'s answer: the modules' contents it got, in order.
   */
  const upload = async (
    modules: readonly WorkerModule[],
    answer: (attempt: number) => Response = () => Response.json(done)
  ) => {
    const got: string[][] = [];
    const sends = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input, init) => {
        const form = await new Request(input, init).formData();
        const texts = [...form.entries()]
          .filter(([name]) => name !== "metadata")
          .map(async ([, value]) => await new Response(value).text());
        got.push(await Promise.all(texts));
        return answer(got.length);
      });
    try {
      await uploadTargetScript(api, target, { ...release("many"), modules });
    } finally {
      sends.mockRestore();
    }
    return got;
  };

  it("reads five at once and never more, and sends them in order, again in full on a retry", async () => {
    const count = 12;
    let asked = Array.from({ length: count }, () =>
      Promise.withResolvers<true>()
    );
    let reading = 0;
    let most = 0;
    const modules = Array.from({ length: count }, (_, at) =>
      placed(
        at,
        () => {
          reading += 1;
          most = Math.max(most, reading);
        },
        async () => {
          // None comes until the four after it are being read too.
          asked[at]?.resolve(true);
          await asked[Math.min(at + 4, count - 1)]?.promise;
          reading -= 1;
        }
      )
    );
    const got = await upload(modules, (attempt) => {
      if (attempt > 1) {
        return Response.json(done);
      }
      asked = asked.map(() => Promise.withResolvers<true>());
      return new Response("", { status: 500 });
    });
    const inOrder = modules.map((_, at) => String(at));
    expect(got).toStrictEqual([inOrder, inOrder]);
    expect(most).toBe(5);
  });

  it("reads a large one only in its turn", async () => {
    const order: string[] = [];
    const modules = Array.from({ length: 4 }, (_, at) =>
      placed(
        at,
        () => {
          order.push(`open ${at}`);
        },
        async () => {
          order.push(`read ${at}`);
          await Promise.resolve();
        }
      )
    );
    const large = workerModule("large.wasm", "application/wasm", "");
    const content = "x".repeat(mebibyte + 1);
    modules.splice(2, 0, {
      ...large,
      size: content.length,
      stream: async () => {
        order.push("open large");
        return await Promise.resolve(new Blob([content]).stream());
      },
    });
    await expect(upload(modules)).resolves.toStrictEqual([
      ["0", "1", content, "2", "3"],
    ]);
    expect(order.indexOf("open large")).toBeGreaterThan(
      order.indexOf("read 1")
    );
    expect(order.indexOf("open 2")).toBeLessThan(order.indexOf("open large"));
  });

  it("stops with why one can't be read, and sends nothing again", async () => {
    const opened: number[] = [];
    const modules = Array.from({ length: 23 }, (_, at) =>
      placed(
        at,
        () => {
          opened.push(at);
        },
        async () => {
          await Promise.resolve();
          if (at === 7) {
            throw new Error("7.js isn't what the release says");
          }
        }
      )
    );
    await expect(upload(modules)).rejects.toThrow(
      "7.js isn't what the release says"
    );
    expect(opened).toContain(7);
    expect(opened).toStrictEqual(
      Array.from({ length: opened.length }, (_, at) => at)
    );
    expect(opened.length).toBeLessThanOrEqual(11);
  });

  it("cancels reads ahead when an attempt fails early, before a retry begins", async () => {
    const count = 8;
    const openedFirst: number[] = [];
    const cancelledFirst: number[] = [];
    let attempt = 0;
    const openedFour = Promise.withResolvers<true>();
    const never = Promise.withResolvers<true>().promise;
    const modules = Array.from({ length: count }, (_, at) =>
      placed(
        at,
        () => {
          if (attempt === 1) {
            openedFirst.push(at);
            if (at === 4) {
              openedFour.resolve(true);
            }
          }
        },
        async () => {
          if (attempt === 1 && at > 0) {
            await never;
          }
          await Promise.resolve();
        },
        () => {
          if (attempt === 1) {
            cancelledFirst.push(at);
          }
        }
      )
    );
    const got: string[][] = [];
    let cancelledBeforeRetry: number[] = [];
    const sends = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input, init) => {
        attempt += 1;
        const request = new Request(input, init);
        if (attempt === 1) {
          const reader = request.body?.getReader();
          const drain = (async () => {
            if (reader === undefined) {
              return;
            }
            for (;;) {
              // oxlint-disable-next-line no-await-in-loop -- read chunks until cancelled
              const { done: finished } = await reader.read();
              if (finished) {
                break;
              }
            }
          })();
          await openedFour.promise;
          await reader?.cancel();
          await Promise.allSettled([drain]);
          return new Response("", { status: 500 });
        }
        cancelledBeforeRetry = cancelledFirst.toSorted((a, b) => a - b);
        const form = await request.formData();
        const texts = [...form.entries()]
          .filter(([name]) => name !== "metadata")
          .map(async ([, value]) => await new Response(value).text());
        got.push(await Promise.all(texts));
        return Response.json(done);
      });
    try {
      await uploadTargetScript(api, target, { ...release("many"), modules });
    } finally {
      sends.mockRestore();
    }
    expect(cancelledBeforeRetry).toStrictEqual([1, 2, 3, 4]);
    expect(openedFirst).toStrictEqual([0, 1, 2, 3, 4]);
    expect(got).toStrictEqual([modules.map((_, at) => String(at))]);
  });

  it("cancels reads ahead when aborted, including a stream opened after the abort", async () => {
    const stop = new AbortController();
    const opened: number[] = [];
    const cancelled: number[] = [];
    const allReady = Promise.withResolvers<true>();
    let ready = 0;
    const noteReady = (): void => {
      ready += 1;
      if (ready === 4) {
        allReady.resolve(true);
      }
    };
    const lateOpen = Promise.withResolvers<true>();
    const lateCancelled = Promise.withResolvers<true>();
    let latePulled = false;
    const never = Promise.withResolvers<true>().promise;
    const modules = Array.from({ length: 10 }, (_, at): WorkerModule => {
      if (at === 3) {
        const base = workerModule("3.js", "text/plain", "3");
        return {
          ...base,
          stream: async () => {
            opened.push(3);
            noteReady();
            await lateOpen.promise;
            return new ReadableStream(
              {
                pull: (controller) => {
                  latePulled = true;
                  controller.enqueue(encoder.encode("3"));
                  controller.close();
                },
                cancel: () => {
                  cancelled.push(3);
                  lateCancelled.resolve(true);
                },
              },
              { highWaterMark: 0 }
            );
          },
        };
      }
      return placed(
        at,
        () => {
          opened.push(at);
        },
        async () => {
          if (at < 3) {
            noteReady();
            await never;
          }
          await Promise.resolve();
        },
        () => {
          cancelled.push(at);
        }
      );
    });
    const sends = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input, init) => {
        const request = new Request(input, init);
        const reader = request.body?.getReader();
        // Pull the first chunk so the form starts writing and opening ahead.
        const firstRead = reader?.read();
        await allReady.promise;
        stop.abort(new Error("upload timed out"));
        await Promise.allSettled([reader?.cancel(), firstRead]);
        request.signal.throwIfAborted();
        return Response.json(done);
      });
    try {
      await expect(
        uploadTargetScript(
          api,
          target,
          { ...release("many"), modules },
          { signal: stop.signal }
        )
      ).rejects.toThrow("upload timed out");
    } finally {
      sends.mockRestore();
    }
    expect(cancelled.toSorted((a, b) => a - b)).toStrictEqual([0, 1, 2]);
    lateOpen.resolve(true);
    await Promise.race([lateCancelled.promise, scheduler.wait(50)]);
    expect(cancelled.toSorted((a, b) => a - b)).toStrictEqual([0, 1, 2, 3]);
    expect(latePulled).toBeFalsy();
    expect(opened).toStrictEqual([0, 1, 2, 3]);
  });

  it("cancels reads ahead behind a module that fails to read and opens no more", async () => {
    const opened: number[] = [];
    const cancelled: number[] = [];
    const openedSix = Promise.withResolvers<true>();
    const failedThree = Promise.withResolvers<true>();
    const never = Promise.withResolvers<true>().promise;
    const modules = Array.from({ length: 12 }, (_, at) =>
      placed(
        at,
        () => {
          opened.push(at);
          if (at === 6) {
            openedSix.resolve(true);
          }
        },
        async () => {
          if (at === 2) {
            await failedThree.promise;
          } else if (at === 3) {
            await openedSix.promise;
            failedThree.resolve(true);
            throw new Error("3.js isn't what the release says");
          } else if (at >= 4 && at <= 6) {
            await never;
          }
          await Promise.resolve();
        },
        () => {
          cancelled.push(at);
        }
      )
    );
    await expect(upload(modules)).rejects.toThrow(
      "3.js isn't what the release says"
    );
    expect(opened).toStrictEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(cancelled.toSorted((a, b) => a - b)).toStrictEqual([4, 5, 6]);
  });
});

describe("uploads that fail part way", () => {
  it("retries a static files upload after a server error", async () => {
    const account = namespaced();
    const files = await Promise.all(
      Array.from(
        { length: 15 },
        async (_, index) =>
          await file(`/file-${index}.js`, `export default ${index};`)
      )
    );
    // The session, then the files' upload fails once.
    cloudflare.failCall(2, 500);
    await deploy(core(account.id), "26.01.1", files);
    const uploads = cloudflare.calls.filter(({ path }) =>
      path.endsWith("/workers/assets/upload")
    );
    // Fifteen small files in one request, sent twice.
    expect(uploads).toHaveLength(2);
    expect(account.assets.size).toBe(15);
  });

  it("answers the startup time Cloudflare measured for the script it uploaded", async () => {
    const account = namespaced();
    await expect(
      uploadTargetScript(api, core(account.id), release("26.01.1"))
    ).resolves.toBe(scriptStartupTimeMs);
  });

  it("retries a script upload after a server error, unless it migrates Durable Objects", async () => {
    const account = namespaced();
    // The upload fails once.
    cloudflare.failCall(1, 500);
    await uploadTargetScript(api, core(account.id), release("26.01.1"));
    expect(cloudflare.calls.map(({ method }) => method)).toStrictEqual([
      "PUT",
      "PUT",
    ]);

    const migrating = release("26.01.2");
    cloudflare.failCall(1, 500);
    await expect(
      uploadTargetScript(api, core(account.id), {
        ...migrating,
        metadata: {
          ...migrating.metadata,
          migrations: { new_tag: "v2", new_sqlite_classes: ["Uploads"] },
        },
      })
    ).rejects.toMatchObject({ status: 500 });
    expect(cloudflare.calls).toHaveLength(3);
  });
});

/** An upload of the script `core` names. */
const isScriptPut = ({ method, path }: { method: string; path: string }) =>
  method === "PUT" && path.endsWith("/scripts/grasp-os-core");

describe("an upload replayed after its answer was lost", () => {
  it("is done when a retry is refused as a replay and the script runs the attempt before it; otherwise the refusal stands", async () => {
    const account = namespaced();
    const target = core(account.id);
    const upload = async (landed: boolean) => {
      const assetsJwt = await uploadTargetAssets(api, target, [
        await file("/index.html", "<h1>Hi</h1>", "text/html"),
      ]);
      // Applied, and its answer lost: the retry spends its token again.
      cloudflare.failNext(isScriptPut, "lost");
      const asked: string[] = [];
      const outcome = await uploadTargetScript(
        api,
        target,
        release("26.01.1", assetsJwt),
        {
          landed: async () => {
            asked.push("landed");
            return await Promise.resolve(landed);
          },
        }
      )
        .then(() => "done")
        .catch((error: unknown) =>
          z.object({ codes: z.array(z.number()) }).parse(error)
        );
      return { outcome, asked };
    };
    const spentJwt = await uploadTargetAssets(api, target, [
      await file("/index.html", "<h1>Hi</h1>", "text/html"),
    ]);
    await uploadTargetScript(api, target, release("26.01.0", spentJwt));

    expect({
      landed: await upload(true),
      notLanded: await upload(false),
      // Refused on its first attempt: nothing of it went out before, so it
      // isn't asked whether it landed.
      first: await uploadTargetScript(
        api,
        target,
        release("26.01.2", spentJwt),
        {
          landed: async () => await Promise.resolve(true),
        }
      )
        .then(() => "done")
        .catch((error: unknown) =>
          z.object({ codes: z.array(z.number()) }).parse(error)
        ),
    }).toStrictEqual({
      landed: { outcome: "done", asked: ["landed"] },
      notLanded: { outcome: { codes: [100_312] }, asked: ["landed"] },
      first: { codes: [100_312] },
    });
  });
});

describe("D1 migrations", () => {
  const table = `t_${crypto.randomUUID().replaceAll("-", "")}`;
  const migrations = [
    {
      name: `${table}_0000.sql`,
      sql: `CREATE TABLE ${table} (id TEXT PRIMARY KEY);`,
    },
    {
      name: `${table}_0001.sql`,
      sql: `-- A comment; with a semicolon.\nALTER TABLE ${table} ADD "note" TEXT;\n--> statement-breakpoint\n/* A block; comment. */\nINSERT INTO ${table} (id, "note") VALUES ('a', 'it''s; here');`,
    },
  ];

  it("applies each migration once, in order, as Wrangler records them", async () => {
    const account = cloudflare.addAccount();
    const { uuid } = await database(account.id, "grasp-os-core");

    await expect(
      applyD1Migrations(api, account.id, uuid, migrations.slice(0, 1))
    ).resolves.toStrictEqual([migrations[0]?.name]);
    await expect(
      applyD1Migrations(api, account.id, uuid, migrations)
    ).resolves.toStrictEqual([migrations[1]?.name]);
    await expect(
      applyD1Migrations(api, account.id, uuid, migrations)
    ).resolves.toStrictEqual([]);

    const [rows, recorded] = await queryD1(
      api,
      account.id,
      uuid,
      `SELECT id, note FROM ${table}; SELECT name FROM d1_migrations WHERE name LIKE '${table}%' ORDER BY id;`
    );
    expect(rows).toStrictEqual([{ id: "a", note: "it's; here" }]);
    expect(recorded).toStrictEqual(migrations.map(({ name }) => ({ name })));
  });

  it("applies a first deploy's many migrations in one query, in order, each recorded", async () => {
    const account = cloudflare.addAccount();
    const { uuid } = await database(account.id, "grasp-os-core");
    const prefix = `m_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
    const many = Array.from({ length: 120 }, (_, index) => ({
      name: `${prefix}_${String(index).padStart(4, "0")}.sql`,
      sql: `CREATE TABLE ${prefix}_${String(index)} (id TEXT);`,
    }));
    const before = cloudflare.calls.length;

    await expect(
      applyD1Migrations(api, account.id, uuid, many)
    ).resolves.toStrictEqual(many.map(({ name }) => name));
    const queries = cloudflare.calls
      .slice(before)
      .filter(({ path }) => path.endsWith("/query")).length;
    const [recorded] = await queryD1(
      api,
      account.id,
      uuid,
      `SELECT name FROM d1_migrations WHERE name LIKE '${prefix}%' ORDER BY id;`
    );

    expect({ queries, recorded }).toStrictEqual({
      // What the database applied, then every migration it hadn't.
      queries: 2,
      recorded: many.map(({ name }) => ({ name })),
    });
  });

  it("applies core's real migrations: triggers and comments", async () => {
    const account = cloudflare.addAccount();
    const { uuid } = await database(account.id, "grasp-os-core");
    const files = z
      .array(z.object({ name: z.string(), sql: z.string() }))
      .parse(Reflect.get(env, "CORE_MIGRATION_FILES"));
    expect(files.length).toBeGreaterThan(0);

    await expect(
      applyD1Migrations(api, account.id, uuid, files)
    ).resolves.toStrictEqual(files.map(({ name }) => name));

    const [triggers] = await queryD1(
      api,
      account.id,
      uuid,
      "SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'workflow_resource_versions_immutable_%' ORDER BY name;"
    );
    expect(triggers?.length).toBeGreaterThan(0);
  });

  it("keeps each database's tables to itself", async () => {
    const account = cloudflare.addAccount();
    const coreDb = await database(account.id, "grasp-os-core");
    const connectDb = await database(account.id, "grasp-os-connect");
    await applyD1Migrations(api, account.id, coreDb.uuid, [
      { name: "0000_only_core.sql", sql: "CREATE TABLE only_core (id TEXT);" },
    ]);
    const tablesOf = async (uuid: string) => {
      const [rows] = await queryD1(
        api,
        account.id,
        uuid,
        "SELECT name FROM sqlite_master WHERE name IN ('only_core', 'd1_migrations') ORDER BY name;"
      );
      return rows;
    };
    await expect(tablesOf(coreDb.uuid)).resolves.toStrictEqual([
      { name: "d1_migrations" },
      { name: "only_core" },
    ]);
    await expect(tablesOf(connectDb.uuid)).resolves.toStrictEqual([]);
  });

  it("keeps each account's databases apart too", async () => {
    const acme = cloudflare.addAccount("Acme");
    const globex = cloudflare.addAccount("Globex");
    const first = await database(acme.id, "grasp-os-core");
    const second = await database(globex.id, "grasp-os-core");
    await applyD1Migrations(api, acme.id, first.uuid, [
      { name: "0000_acme.sql", sql: "CREATE TABLE acme_only (id TEXT);" },
    ]);
    await applyD1Migrations(api, globex.id, second.uuid, [
      { name: "0000_globex.sql", sql: "CREATE TABLE globex_only (id TEXT);" },
    ]);
    const tables = async (accountId: string, uuid: string) => {
      const [rows] = await queryD1(
        api,
        accountId,
        uuid,
        "SELECT name FROM sqlite_master WHERE name LIKE '%_only' ORDER BY name;"
      );
      return rows;
    };
    await expect(tables(acme.id, first.uuid)).resolves.toStrictEqual([
      { name: "acme_only" },
    ]);
    await expect(tables(globex.id, second.uuid)).resolves.toStrictEqual([
      { name: "globex_only" },
    ]);
  });

  it("fails a query when a statement in it failed, though the answer succeeded", async () => {
    const account = cloudflare.addAccount();
    const { uuid } = await database(account.id, "grasp-os-core");
    cloudflare.failCall(1, "statement-failed");
    await expect(
      queryD1(api, account.id, uuid, "SELECT 1; SELECT 2;")
    ).rejects.toThrow(`D1 query on ${uuid} failed at statement 2 of 2`);
  });

  it("stops at a migration that fails, recording none after it", async () => {
    const account = cloudflare.addAccount();
    const { uuid } = await database(account.id, "grasp-os-core");
    const broken = `t_${crypto.randomUUID().replaceAll("-", "")}`;

    await expect(
      applyD1Migrations(api, account.id, uuid, [
        { name: `${broken}_0000.sql`, sql: "CREATE TABLE oops (" },
        {
          name: `${broken}_0001.sql`,
          sql: `CREATE TABLE ${broken} (id TEXT);`,
        },
      ])
    ).rejects.toMatchObject({
      migration: `${broken}_0000.sql`,
      cause: { status: 400, codes: [7500] },
    });

    const [recorded] = await queryD1(
      api,
      account.id,
      uuid,
      `SELECT name FROM d1_migrations WHERE name LIKE '${broken}%';`
    );
    expect(recorded).toStrictEqual([]);
  });

  it("names the migration D1 refuses in the middle of a query, and a retry goes on from it", async () => {
    const account = cloudflare.addAccount();
    const { uuid } = await database(account.id, "grasp-os-core");
    const prefix = `b_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
    const named = (index: number, sql: string) => ({
      name: `${prefix}_${String(index).padStart(4, "0")}.sql`,
      sql,
    });
    const fixed = named(1, `CREATE TABLE ${prefix}_1 (id TEXT);`);
    const sent = [
      named(0, `CREATE TABLE ${prefix}_0 (id TEXT);`),
      // Refused: one query carries all three, and D1 says only that the
      // query failed.
      { ...fixed, sql: "CREATE TABLE oops (" },
      named(2, `CREATE TABLE ${prefix}_2 (id TEXT);`),
    ];
    const recordedNow = async (): Promise<unknown[]> => {
      const [rows = []] = await queryD1(
        api,
        account.id,
        uuid,
        `SELECT name FROM d1_migrations WHERE name LIKE '${prefix}%' ORDER BY id;`
      );
      return rows.map(({ name }) => name);
    };

    const refused = await applyD1Migrations(api, account.id, uuid, sent)
      .then(() => null)
      .catch((error: unknown) => error);
    const afterRefusal = await recordedNow();
    // The release fixed: the retry applies what's left, from the one refused.
    const retried = await applyD1Migrations(api, account.id, uuid, [
      sent[0] ?? fixed,
      fixed,
      sent[2] ?? fixed,
    ]);

    expect({
      refused:
        refused instanceof D1MigrationError ? refused.migration : refused,
      afterRefusal,
      retried,
      recorded: await recordedNow(),
    }).toStrictEqual({
      refused: fixed.name,
      afterRefusal: [sent[0]?.name],
      retried: [fixed.name, sent[2]?.name],
      recorded: sent.map(({ name }) => name),
    });
  });
});
