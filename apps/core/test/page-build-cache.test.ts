import { appCompilerName, typeCheckerName } from "@grasp-os/compiler";
import { isolateBase } from "@grasp-os/shared/runtime";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { buildCachePrefix } from "../src/apps/versions/build-cache.ts";
import { buildPages, versionPages } from "../src/apps/versions/builds.ts";
import {
  cachedFilesManifest,
  filesManifest,
} from "../src/apps/versions/inspection.ts";
import { withFiles } from "./app-definitions.ts";
import type { TestApp } from "./app-definitions.ts";
import { notesFiles } from "./notes-client-app.ts";

// The toolchain's output kept in R2, served again only as core kept it
// (apps/versions/build-cache.ts). From its threat model: bytes core never kept
// under a key (forged, cut short, rotted, or moved there from another key)
// served as a build; an entry that can't be read failing the build; views of
// one App's page at once each running the compiler; and a build waiting
// on R2 to keep what it made. A build keeps its entry in the background,
// so a test that reads R2 after one waits for it to land (`landed`).

/** A page of this test's own, so nothing else built it. */
const page = (): Record<string, string> => ({
  "src/routes/index.tsx": `import { createFileRoute } from "@tanstack/react-router";

function Desk() {
  return <p>${crypto.randomUUID()}</p>;
}
export const Route = createFileRoute("/")({ component: Desk });
`,
});

/**
 * A Worker Loader counting the builds that ran, by the isolates they asked
 * for: the compiler's and the type checker's apart, as a build asks for
 * each once. Counted together, a burst of builds that compiled once but
 * type-checked each time would pass.
 */
const counting = () => {
  const started = { compiler: 0, typeChecker: 0 };
  const loader: WorkerLoader = {
    get: (name, code) => {
      // By prefix: core's Loader names each isolate with its console's
      // owner after it (quietLoader, sandbox/platform-sandbox.ts).
      if (name?.startsWith(appCompilerName) === true) {
        started.compiler += 1;
      }
      if (name?.startsWith(typeCheckerName) === true) {
        started.typeChecker += 1;
      }
      return env.LOADER.get(name, code);
    },
    load: (code) => env.LOADER.load(code),
  };
  return { started, loader };
};

/** A Worker Loader that fails the test if anything is built. */
const noBuilds: WorkerLoader = {
  get: () => {
    throw new Error("Built again");
  },
  load: () => {
    throw new Error("Built again");
  },
};

/**
 * A Worker Loader that fails the test if anything is built, but starts the
 * bundler, in a fresh isolate of its own: what a release's pages are
 * bundled in once built (apps/versions/builds.ts `bundledPages`), never cached.
 */
const bundlesOnly: WorkerLoader = {
  get: () => {
    throw new Error("Built again");
  },
  load: (code) => env.LOADER.load(code),
};

/** The cache's keys now. */
const cacheKeys = async (): Promise<Set<string>> => {
  const keys = new Set<string>();
  let cursor: string | undefined;
  do {
    // oxlint-disable-next-line no-await-in-loop -- one page after another
    const listed = await env.FILES.list({ prefix: buildCachePrefix, cursor });
    for (const { key } of listed.objects) {
      keys.add(key);
    }
    cursor = listed.truncated ? listed.cursor : undefined;
  } while (cursor !== undefined);
  return keys;
};

/** How long a test waits for what a build keeps in the background. */
const landing = { timeout: 10_000, interval: 50 };

/** The entries kept since `before` (the cache's keys then), by key, with their text. */
const keptSince = async (
  before: ReadonlySet<string>
): Promise<Map<string, string>> => {
  const kept = new Map<string, string>();
  for (const key of await cacheKeys()) {
    if (!before.has(key)) {
      // oxlint-disable-next-line no-await-in-loop -- few entries, read in turn
      const object = await env.FILES.get(key);
      // oxlint-disable-next-line no-await-in-loop -- see above
      kept.set(key, (await object?.text()) ?? "");
    }
  }
  return kept;
};

/**
 * The entry `run` kept that `wanted` picks, by key, with its text, once
 * it landed in R2.
 */
const keptBy = async (
  run: () => Promise<unknown>,
  wanted: (text: string) => boolean
): Promise<[string, string]> => {
  const before = await cacheKeys();
  await run();
  return await vi.waitFor(async () => {
    const found = [...(await keptSince(before))].find(([, text]) =>
      wanted(text)
    );
    if (found === undefined) {
      throw new Error("Nothing kept yet");
    }
    return found;
  }, landing);
};

/** Resolves once R2 holds `text` under `key`. */
const landed = async (key: string, text: string): Promise<void> => {
  await vi.waitFor(async () => {
    const object = await env.FILES.get(key);
    await expect(object?.text()).resolves.toBe(text);
  }, landing);
};

/** A build of fresh files, and the key and text of its kept entry. */
const keptBuild = async () => {
  const files = page();
  let built: unknown;
  let text = "";
  const [key] = await keptBy(
    async () => {
      const result = await buildPages(env, files, "app-test");
      built = result;
      // What the cache keeps: the build, not the manifest it was read by.
      const { packagesManifest: _readBy, ...kept } = result;
      text = JSON.stringify(kept);
    },
    (entry) => entry === text
  );
  return { files, built, text, key };
};

/** A build that passed no gate, as forged bytes would claim. */
const forged = JSON.stringify({
  ok: true,
  modules: { "app~src~routes~index.js": "export default () => 'forged';" },
  css: "",
  pages: {},
});

describe("the build cache", { timeout: 120_000 }, () => {
  it("serves no bytes core didn't keep under their key, and builds them again", async () => {
    const { files, built, key, text } = await keptBuild();
    const other = await keptBuild();
    const kept = await env.FILES.get(key);
    const { started, loader } = counting();
    const counted = { ...env, LOADER: loader };

    // Forged in place, its MAC kept: it no longer holds.
    await env.FILES.put(key, forged, { customMetadata: kept?.customMetadata });
    const afterForgery = await buildPages(counted, files, "app-test");
    await landed(key, text);
    // Forged with no MAC at all.
    await env.FILES.put(key, forged);
    const unsigned = await buildPages(counted, files, "app-test");
    await landed(key, text);
    // Another build core kept, moved here with its own MAC.
    const moved = await env.FILES.get(other.key);
    await env.FILES.put(key, other.text, {
      customMetadata: moved?.customMetadata,
    });
    const afterMove = await buildPages(counted, files, "app-test");
    await landed(key, text);

    expect({
      afterForgery,
      unsigned,
      afterMove,
      started: { ...started },
      // Made again, it is served from the cache again.
      served: await buildPages({ ...env, LOADER: noBuilds }, files, "app-test"),
    }).toStrictEqual({
      afterForgery: built,
      unsigned: built,
      afterMove: built,
      // Compiled again each time; its type check is an entry of its own,
      // kept, of the same files.
      started: { compiler: 3, typeChecker: 0 },
      served: built,
    });
  });

  it("builds again when a kept entry can't be read", async () => {
    const { files, built, key, text } = await keptBuild();
    const unreadable: Pick<R2Bucket, "get" | "head" | "put" | "delete"> = {
      get: async (...args: Parameters<R2Bucket["get"]>) => {
        if (args[0] === key) {
          throw new Error("R2 is out");
        }
        return await env.FILES.get(...args);
      },
      head: env.FILES.head.bind(env.FILES),
      delete: env.FILES.delete.bind(env.FILES),
      put: async (...args: Parameters<R2Bucket["put"]>) =>
        await env.FILES.put(...args),
    };
    const { started, loader } = counting();
    const rebuilt = await buildPages(
      { ...env, FILES: unreadable, LOADER: loader },
      files,
      "app-test"
    );
    // Kept again, the same.
    await landed(key, text);

    expect({ rebuilt, started: { ...started } }).toStrictEqual({
      rebuilt: built,
      // Its type check, kept apart, is read as it was.
      started: { compiler: 1, typeChecker: 0 },
    });
  });

  it("still builds when R2 can't be read or written, and keeps nothing", async () => {
    const files = page();
    // Every read and write of R2 fails, as in an outage.
    const out: Pick<R2Bucket, "get" | "head" | "put" | "delete"> = {
      get: async () => await Promise.reject(new Error("R2 is out")),
      head: async () => await Promise.reject(new Error("R2 is out")),
      delete: env.FILES.delete.bind(env.FILES),
      put: async () => await Promise.reject(new Error("R2 is out")),
    };
    const built = await buildPages({ ...env, FILES: out }, files, "app-test");
    // Nothing was kept, so the next build compiles again.
    const { started, loader } = counting();
    const again = await buildPages(
      { ...env, LOADER: loader },
      files,
      "app-test"
    );

    expect({ ok: built.ok, again, started: { ...started } }).toStrictEqual({
      ok: true,
      again: built,
      started: { compiler: 1, typeChecker: 1 },
    });
  });

  it("answers before what it built is kept, and a write that fails then fails nothing", async () => {
    const files = page();
    // R2 takes the write only once the build has answered, and fails it.
    const answered = Promise.withResolvers<true>();
    const refused = Promise.withResolvers<true>();
    const late: Pick<R2Bucket, "get" | "head" | "put" | "delete"> = {
      get: async (...args: Parameters<R2Bucket["get"]>) =>
        await env.FILES.get(...args),
      head: env.FILES.head.bind(env.FILES),
      delete: env.FILES.delete.bind(env.FILES),
      put: async () => {
        await answered.promise;
        refused.resolve(true);
        throw new Error("R2 is out");
      },
    };
    const built = await buildPages({ ...env, FILES: late }, files, "app-test");
    answered.resolve(true);
    await refused.promise;
    // Nothing was kept, so the next build compiles again.
    const { started, loader } = counting();
    const again = await buildPages(
      { ...env, LOADER: loader },
      files,
      "app-test"
    );

    expect({ ok: built.ok, again, started: { ...started } }).toStrictEqual({
      ok: true,
      again: built,
      started: { compiler: 1, typeChecker: 1 },
    });
  });

  it("type-checks the same files once, whichever build asks, and again once any of them changed", async () => {
    const files = page();
    const { started, loader } = counting();
    const counted = { ...env, LOADER: loader };
    const before = await cacheKeys();
    const first = await buildPages(counted, files, "app-test");
    // The build and its check kept, in the background.
    const kept = await vi.waitFor(async () => {
      const keys = [...(await cacheKeys())].filter((key) => !before.has(key));
      expect({
        builds: keys.filter((key) => key.includes("/page-build/")).length,
        checks: keys.filter((key) => key.includes("/type-check/")).length,
      }).toStrictEqual({ builds: 1, checks: 1 });
      return keys;
    }, landing);
    // The whole build gone, as a build of another kind would miss it: only
    // the check is there to reuse.
    await env.FILES.delete(kept.filter((key) => key.includes("/page-build/")));
    const again = await buildPages(counted, files, "app-test");
    const reused = started.typeChecker;
    // Any change of what it checks is a check of its own: a comment too.
    const changed = await buildPages(
      counted,
      {
        "src/routes/index.tsx": `${files["src/routes/index.tsx"] ?? ""}// changed\n`,
      },
      "app-test"
    );

    expect({
      again,
      reused,
      changed: changed.ok,
      checked: started.typeChecker,
    }).toStrictEqual({
      // Built again, on the check kept: the types checked once.
      again: first,
      reused: 1,
      changed: true,
      checked: 2,
    });
  });

  it("keeps no build whose type check couldn't finish, and checks it again at the next build", async () => {
    const files = page();
    // The release's type checker, its run of tsrs stopped before it
    // finished, as when a type recurses past its stack (type-check.ts).
    const stopping: WorkerLoader = {
      get: (name, code) =>
        name?.startsWith(typeCheckerName) === true
          ? env.LOADER.get(`stopped-${crypto.randomUUID()}`, () => ({
              ...isolateBase,
              mainModule: "checker.js",
              modules: {
                "checker.js": `import { WorkerEntrypoint } from "cloudflare:workers";
export default class extends WorkerEntrypoint {
  check() {
    return { diagnostics: [{ rule: "check", severity: "error", message: "The type check stopped before it finished." }], files: 0, memoryBytes: 0, cold: true };
  }
}`,
              },
            }))
          : env.LOADER.get(name, code),
      load: (code) => env.LOADER.load(code),
    };
    const stopped = await buildPages(
      { ...env, LOADER: stopping },
      files,
      "app-test"
    );
    const { started, loader } = counting();
    const again = await buildPages(
      { ...env, LOADER: loader },
      files,
      "app-test"
    );

    expect({
      stopped: stopped.ok ? [] : stopped.diagnostics.map(({ rule }) => rule),
      again: again.ok,
      checked: started.typeChecker,
    }).toStrictEqual({ stopped: ["check"], again: true, checked: 1 });
  });

  it("compiles once for many views of one App's page at once", async () => {
    const files = page();
    const { started, loader } = counting();
    const views = await Promise.all(
      Array.from(
        { length: 10 },
        async () =>
          await buildPages({ ...env, LOADER: loader }, files, "app-test")
      )
    );

    expect({
      started: { ...started },
      all: views.every(
        (view) => JSON.stringify(view) === JSON.stringify(views[0])
      ),
    }).toStrictEqual({ started: { compiler: 1, typeChecker: 1 }, all: true });
  });

  it("keeps a preview's build apart from production's: neither serves the other, and their artifacts differ", async () => {
    const files = page();
    const { started, loader } = counting();
    const counted = { ...env, LOADER: loader };

    const production = await buildPages(counted, files, "app-test");
    // The same files, as a chat's draft builds them: not production's build.
    const preview = await buildPages(counted, files, "app-test", {
      profile: "preview",
    });
    const compiled = { ...started };
    const built = { ...env, LOADER: noBuilds };
    // Both kept, in the background.
    await vi.waitFor(async () => {
      await buildPages(built, files, "app-test");
      await buildPages(built, files, "app-test", { profile: "preview" });
    }, landing);
    const artifacts = {
      production: await versionPages(
        { ...env, LOADER: bundlesOnly },
        files,
        1,
        "app-test",
        "production"
      ),
      preview: await versionPages(built, files, null, "app-test", "preview"),
    };

    expect({
      compiled,
      // Each served from its own kept build after.
      production: await buildPages(built, files, "app-test"),
      preview: await buildPages(built, files, "app-test", {
        profile: "preview",
      }),
      sameCode:
        JSON.stringify(artifacts.production.code) ===
        JSON.stringify(artifacts.preview.code),
      sameArtifact:
        artifacts.production.artifact === artifacts.preview.artifact,
    }).toStrictEqual({
      // One check of the types, production's: a draft's pages built here
      // are built for a frame alone, as their App's gate checks them.
      compiled: { compiler: 2, typeChecker: 1 },
      production,
      preview,
      // A preview's page is built for React Fast Refresh on the preview
      // kit (preview-refresh-build.test.ts), so not even its code is
      // production's.
      sameCode: false,
      sameArtifact: false,
    });
  });
});

/** The Notes App with server code of its own, so nothing else inspected it. */
const ownNotes = (): TestApp =>
  withFiles(notesFiles, {
    "server/notes.ts": `${notesFiles.files["server/notes.ts"] ?? ""}\n// ${crypto.randomUUID()}\n`,
  });

/** What `files`' first inspection for `profile` kept: its manifest's entry. */
const keptInspection = async (
  files: Readonly<Record<string, string>>,
  profile: "preview" | "production"
) => {
  let manifest: Awaited<ReturnType<typeof filesManifest>> | undefined;
  // The manifest's entry, among the builds the inspection kept: a build
  // says whether it is `ok`, a manifest doesn't.
  const [key] = await keptBy(
    async () => {
      manifest = await filesManifest(env, files, "app-test", { profile });
    },
    (text) => {
      const entry: unknown = JSON.parse(text);
      return typeof entry === "object" && entry !== null && !("ok" in entry);
    }
  );
  if (manifest === undefined) {
    throw new Error("The inspection kept no manifest");
  }
  return { manifest, key };
};

describe("the inspection cache", { timeout: 120_000 }, () => {
  it("reads back no manifest core didn't keep, and inspects again", async () => {
    const files = ownNotes();
    const { manifest, key } = await keptInspection(files.files, "production");
    const kept = await env.FILES.get(key);
    const text = (await kept?.text()) ?? "";
    // A manifest that reads, with no functions: forged over the entry,
    // its MAC kept, as anyone who can write R2 could.
    await env.FILES.put(
      key,
      JSON.stringify({ ...JSON.parse(text), functions: {} }),
      { customMetadata: kept?.customMetadata }
    );

    const sidebar = await cachedFilesManifest(env, files.files, "app-test");
    const inspectedAgain = await filesManifest(env, files.files, "app-test");
    const restored = await vi.waitFor(async () => {
      const shown = await cachedFilesManifest(env, files.files, "app-test");
      expect(shown).toBeDefined();
      return shown;
    }, landing);

    expect({
      // The sidebar shows only what core kept, so nothing now.
      sidebar,
      functions: inspectedAgain.functions,
      restored,
    }).toStrictEqual({
      sidebar: undefined,
      functions: manifest.functions,
      restored: inspectedAgain,
    });
  });

  it("keeps a draft's inspection apart from a version's", async () => {
    const files = ownNotes();
    const preview = await keptInspection(files.files, "preview");
    // A draft's inspection is no version's: the sidebar has none to show.
    const sidebar = await cachedFilesManifest(env, files.files, "app-test");
    const production = await keptInspection(files.files, "production");

    expect({
      sidebar,
      sameKey: preview.key === production.key,
      manifest: production.manifest,
    }).toStrictEqual({
      sidebar: undefined,
      sameKey: false,
      manifest: preview.manifest,
    });
  });
});
