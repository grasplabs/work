import { kitModuleName, kitPreviewFiles } from "@grasp-os/compiler";
import { fromHex, toBase64 } from "@grasp-os/shared/encoding";
import { appIdSchema } from "@grasp-os/shared/ids";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { sealDraftRelease } from "../src/app-releases.ts";
import { memberOf } from "../src/auth/identity.ts";
import { decideDependency } from "../src/packages/requests.ts";
import { resolveDependencies } from "../src/packages/resolve.ts";
import { frameAccess, frameKey } from "../src/page-frame.ts";
import { withFiles } from "./app-definitions.ts";
import type { TestApp } from "./app-definitions.ts";
import { release } from "./apps.ts";
import { countingPage } from "./counting-page.ts";
import { mockIdp } from "./idp.ts";
import { named, publish } from "./npm.ts";
import {
  allowsScript,
  frameDocument,
  kitAddressesOf,
  kitFileOf,
  kitFilesStarted,
  loadFrame,
  servedAll,
} from "./page-frames.ts";
import type { LoadedFrame } from "./page-frames.ts";
import { notesFiles, previewDraftsOf } from "./preview-drafts.ts";
import {
  chatWithDraft,
  outcome,
  previewCall,
  previewStores,
  requestFor,
  refreshed,
} from "./previews.ts";
import { outcome as refusalOf, signedInApi } from "./sign-in.ts";

// A person's preview taking each write of an App's draft in the frame
// they have open (apps.preview.update, spec 19.2.1): the page as one module for
// React Fast Refresh, built without staging a frame or sealing anything
// when only pages changed. The ways it can fail, from the threat model
// in core's page-frame.ts: the frame handed another App's module, or
// another revision's; someone who doesn't build the App getting the
// draft's code; the policy of a production frame loosened to take
// updates; a write of a page throwing away what the preview's store
// holds, or sealing the draft again; a frame kept on the last version
// that worked losing its server calls and live data; a preview opened
// by someone who doesn't build the App; builds started for every ask; and a write
// the seal does read taken for one it doesn't; a frame's live data lost,
// or told the App is gone, as the draft's server code changes; and a
// frame stuck while the draft's server code doesn't build.

const idp = mockIdp();
const { setUp } = previewDraftsOf(idp);

/** `text`, JSON, read without the whole tree's hash wherever it is. */
const withoutTree = (text: string): unknown =>
  JSON.parse(text, (key, value: unknown) =>
    key === "sourceTreeHash" ? undefined : value
  );

/** What the test reads of a sealed draft release's manifest. */
const sealedManifestSchema = z
  .object({
    artifacts: z.array(z.object({ path: z.string(), sha256: z.string() })),
  })
  .loose();

/** What the test reads of a staged frame's manifest. */
const stagedFrameSchema = z.object({ preview: z.boolean() }).loose();

/** The desk page of the notes App, saying `word` before its titles. */
const deskSaying = (word: string): string =>
  (notesFiles("drafted").files["src/routes/index.tsx"] ?? "").replace(
    'titles.join(", ")',
    `["${word} ", ...titles].join(", ")`
  );

/** The code of an error, or what was answered. */
const codeOf = async (promise: Promise<unknown>): Promise<unknown> => {
  try {
    return await promise;
  } catch (error) {
    return typeof error === "object" && error !== null && "code" in error
      ? error.code
      : String(error);
  }
};

/** The notes App's server code with `notes.titles` answering `title` alone. */
const titlesSaying = (title: string): string =>
  (notesFiles("drafted").files["server/notes.ts"] ?? "").replace(
    'async (ctx) => (await ctx.db.query("notes").take(100)).map((note) => note.title).sort()',
    `() => ${JSON.stringify([title])}`
  );

/**
 * The notes App's server code asking a query for a count that isn't a
 * number: it fails its type check, so it doesn't build.
 */
const titlesUnbuilt = (
  notesFiles("drafted").files["server/notes.ts"] ?? ""
).replace(
  'ctx.db.query("notes").take(100)).map',
  'ctx.db.query("notes").take("all")).map'
);

/** A Subresource Integrity of `digest`, a SHA-256. */
const sha256Integrity = (digest: Uint8Array | undefined): string =>
  `sha256-${toBase64(digest ?? new Uint8Array())}`;

/** What a frame's policy lets run. */
const scripts = (frame: LoadedFrame | null): string[] =>
  frame?.policy.get("script-src") ?? [];

describe("a preview taking its draft's writes", { timeout: 180_000 }, () => {
  it("answers the page of the draft now by its module's address, staging only the modules the write changed where the open frame loads them, within the kit it loaded", async () => {
    const { builder, app, revision, write } = await setUp();
    const { apps } = builder.api;
    const opened = await apps.preview.open(app);
    const frame = await loadFrame(opened);
    const next = await write(
      { "src/routes/index.tsx": deskSaying("Hot") },
      revision
    );
    // Warm, as the person's next write finds it: measured each time.
    const started = performance.now();
    const updated = await apps.preview.update(app, next, {});
    const updateMs = performance.now() - started;
    const again = await write(
      { "src/routes/index.tsx": deskSaying("Again") },
      next
    );
    const secondStarted = performance.now();
    const second = await apps.preview.update(app, again, {});
    const secondMs = performance.now() - secondStarted;
    console.info(
      `preview update after a page write: ${Math.round(updateMs)} ms, then ${Math.round(secondMs)} ms`
    );
    const refresh = refreshed(updated);
    const before = Object.keys(opened.refresh?.modules ?? {});
    const entry = await servedAll(frame, refresh);
    const secondEntry = await servedAll(frame, refreshed(second));
    expect({
      app: updated.app,
      revision: refresh.revision,
      says: /["`]Hot ["`]/u.test(entry.code),
      served: entry.status,
      // The page's module changed, and the route tree, which imports it
      // at its address: the other components are where the frame loaded
      // them.
      changed: Object.keys(refresh.modules).filter(
        (address) => !before.includes(address)
      ).length,
      treeChanged: !before.includes(refresh.entry),
      css: refresh.css.length > 0,
      withinKit: refresh.kit.every((name) =>
        (opened.refresh?.kit ?? []).includes(name)
      ),
      opened: opened.refresh?.revision,
      second: {
        revision: refreshed(second).revision,
        says: /["`]Again ["`]/u.test(secondEntry.code),
      },
    }).toStrictEqual({
      app,
      revision: next,
      says: true,
      served: 200,
      changed: 2,
      treeChanged: true,
      css: true,
      withinKit: true,
      opened: revision,
      second: { revision: again, says: true },
    });
  });

  it("takes a write that takes more of an approved package in the frame open, the package's module built again and handed at its new address, never a restart", async () => {
    const { builder, app, revision, write } = await setUp();
    const { apps } = builder.api;
    const dates = named("dates");
    await publish({
      name: dates,
      version: "1.0.0",
      manifest: { type: "module", license: "MIT", main: "index.js" },
      files: {
        "index.js":
          'export const format = (d) => "formatted " + d;\nexport const add = (n) => "added " + n;',
      },
    });
    const by = await memberOf(env.DB, builder.userId);
    if (by === undefined) {
      throw new Error("No such member.");
    }
    const request = await resolveDependencies(env, by, {
      app,
      purpose: "Show dates.",
      dependencies: [{ name: dates, range: "^1.0.0" }],
    });
    await decideDependency(env, by, request.id, {
      approved: true,
      graphHash: request.graphHash,
    });
    const desk = (taken: string): string =>
      `import { createFileRoute } from "@tanstack/react-router";
import { ${taken} } from ${JSON.stringify(dates)};

export const Route = createFileRoute("/")({ component: () => <p>{String([${taken}].length)}</p> });
`;
    const formatting = await write(
      { "src/routes/index.tsx": desk("format") },
      revision
    );
    const opened = await apps.preview.open(app);
    const frame = await loadFrame(opened);
    const adding = await write(
      { "src/routes/index.tsx": desk("format, add") },
      formatting
    );

    const updated = await apps.preview.update(app, adding, {});
    const refresh = refreshed(updated);
    const loaded = await servedAll(frame, refresh);

    expect({
      revision: refresh.revision,
      served: loaded.status,
      // The package's module, built again for the name taken anew, beside
      // the page that takes it.
      added: loaded.code.includes('"added "'),
    }).toStrictEqual({ revision: adding, served: 200, added: true });
  });

  it("names every file of the kit in a preview's import map, asking only for those its page loads, so a write that adds the first chart comes in place, its file pinned by the map", async () => {
    const builder = await signedInApi(idp, "builder");
    const { id } = await builder.api.apps.create({ name: "Desk" });
    const app = appIdSchema.parse(id);
    await release(builder, app, {
      "src/routes/index.tsx": countingPage(false),
    });
    const { revision, write } = await chatWithDraft(builder, app, {
      "src/routes/index.tsx": countingPage(false).replace(
        "Add one",
        "Add another"
      ),
    });
    const opened = await builder.api.apps.preview.open(app);
    const frame = await loadFrame(opened);
    if (frame === null) {
      throw new Error("An opened preview has a frame");
    }
    const next = await write(
      { "src/routes/index.tsx": countingPage(true) },
      revision
    );
    const refresh = refreshed(
      await builder.api.apps.preview.update(app, next, {})
    );
    const { files } = await kitPreviewFiles(env.ASSETS);
    const chartName = kitModuleName("@grasp-os/app-kit/components/chart");
    const chart = frame.addresses[chartName] ?? "";
    // As core serves it at that address, which the frame imports.
    const chartBytes = new TextEncoder().encode(frame.modules[chartName]);
    const written = await servedAll(frame, refresh);
    const mapped = kitAddressesOf(frame);
    expect({
      // Every name of the kit, each at its file, pinned by its hash.
      names: Object.keys(mapped).toSorted(),
      files: [...new Set(Object.values(mapped).map(kitFileOf))].toSorted(),
      pinned: Object.values(mapped).every(
        (address) =>
          frame.integrity[address] ===
          sha256Integrity(fromHex(kitFileOf(address)))
      ),
      // Asked for as the document is read: the files the page loads, the
      // chart's not among them.
      preloaded: Object.keys(frame.preloads)
        .filter((address) => Object.values(mapped).includes(address))
        .toSorted(),
      chartPreloaded: Object.hasOwn(frame.preloads, chart),
      // What a start's log counts of the kit: those files alone.
      opened: opened.refresh?.kitOpened,
      // The write imports the chart, which the frame's map names, so the
      // frame takes it in place (web's preview-updates.ts `#fits`).
      imports: written.code.includes(chartName),
      // Its file, asked for only then, is the bytes the map pins.
      chartPinned: frame.integrity[chart],
    }).toStrictEqual({
      names: Object.keys(files).toSorted(),
      files: [...new Set(Object.values(files))].toSorted(),
      pinned: true,
      preloaded: kitFilesStarted(frame).toSorted(),
      chartPreloaded: false,
      opened: kitFilesStarted(frame).length,
      imports: true,
      chartPinned: sha256Integrity(
        new Uint8Array(await crypto.subtle.digest("SHA-256", chartBytes))
      ),
    });
  });

  it("answers the App's draft, and a token for its modules, to every builder of it, and to nobody else: not to one removed while the preview is open, nor once the App is archived", async () => {
    const { builder, app, revision } = await setUp();
    // Another builder of the organization, who doesn't build this App yet.
    const colleague = await signedInApi(idp, "builder");
    const outside = await codeOf(
      colleague.api.apps.preview.update(app, revision, {})
    );
    await builder.api.apps.members.add(app, {
      type: "person",
      id: colleague.userId,
      role: "builder",
    });
    // Each opens the preview, and is handed a token for its modules.
    await colleague.api.apps.preview.open(app);
    const shared = await colleague.api.apps.preview.update(app, revision, {});
    await builder.api.apps.members.remove(app, {
      type: "person",
      id: colleague.userId,
    });
    const removed = await codeOf(
      colleague.api.apps.preview.update(app, revision, {})
    );
    await builder.api.apps.preview.open(app);
    await builder.api.apps.archive(app);
    const archived = await codeOf(
      builder.api.apps.preview.update(app, revision, {})
    );
    expect({
      outside,
      shared: refreshed(shared).revision,
      token: "moduleToken" in shared && shared.moduleToken !== "",
      removed,
      archived,
    }).toStrictEqual({
      outside: "app.not_found",
      shared: revision,
      token: true,
      removed: "app.not_found",
      archived: "app.archived",
    });
  });

  it("keeps what the preview's store holds across writes of its pages and its server code, while its schema stays", async () => {
    const { builder, app, revision, write } = await setUp();
    const { apps } = builder.api;
    const call = async (at: number, path: string, input: unknown = {}) =>
      outcome(
        await previewCall(
          builder,
          app,
          await requestFor({ app, revision: at }, path, input)
        )
      );
    await call(revision, "notes.create", { title: "kept" });
    const storesBefore = await previewStores(app);
    const next = await write(
      { "src/routes/index.tsx": deskSaying("Changed") },
      revision
    );
    await apps.preview.update(app, next, {});
    const kept = await call(next, "notes.titles");
    const server = await write(
      {
        "server/notes.ts":
          notesFiles("rewritten").files["server/notes.ts"] ?? "",
      },
      next
    );
    const rewritten = await call(server, "notes.titles");
    const storesAfter = await previewStores(app);
    expect({
      kept,
      rewritten,
      stores: [storesBefore, storesAfter],
    }).toStrictEqual({
      kept: ["kept"],
      rewritten: ["kept"],
      stores: [storesBefore, storesBefore],
    });
  });

  it("lets only a preview's frame take updates as modules of its own, the published page's policy as it was", async () => {
    const builder = await signedInApi(idp, "builder");
    const { id } = await builder.api.apps.create({ name: "Desk" });
    const app = appIdSchema.parse(id);
    const page = `import { createFileRoute } from "@tanstack/react-router";

const Desk = () => <main>Desk</main>;

export const Route = createFileRoute("/")({ component: Desk });
`;
    await release(builder, app, { "src/routes/index.tsx": page });
    const published = await loadFrame(await builder.api.pages.open(app));
    const { revision, write } = await chatWithDraft(builder, app, {
      "src/routes/index.tsx": page.replace("Desk<", "Drafted<"),
    });
    const opened = await builder.api.apps.preview.open(app);
    const preview = await loadFrame(opened);
    // Its first version, opened read-only: the same code, which takes no
    // updates, so it is staged apart from the draft's writes.
    const readOnlyOpened = await builder.api.apps.preview.open(app, 1);
    const readOnly = await loadFrame(readOnlyOpened);
    // The draft's next write, staged where the open preview loads it.
    const next = await write(
      { "src/routes/index.tsx": page.replace("Desk<", "Written<") },
      revision
    );
    const { entry } = refreshed(
      await builder.api.apps.preview.update(app, next, {})
    );
    const written = new URL(`${entry}.js`, preview?.page.entry).href;
    /** Whether `frame`'s policy runs the module the write staged. */
    const takesUpdates = (frame: LoadedFrame | null): boolean =>
      frame !== null && allowsScript(frame, written);
    // The draft's shared scope framed with a token that takes no updates,
    // which core never hands out: it would name every write's modules.
    const sharedAsIs = await frameDocument({
      artifact: opened.artifact,
      frameToken: await frameAccess(env, opened.artifact),
    });
    expect({
      sharedAsIs: sharedAsIs.status,
      // Its own build's directory, a scope of its own.
      readOnlyDirectory: new URL("./", readOnly?.page.entry).pathname,
      published: takesUpdates(published),
      preview: takesUpdates(preview),
      readOnly: takesUpdates(readOnly),
      // Still no network, eval, `data:` or `blob:` script in any.
      connect: [published, preview, readOnly].map((frame) =>
        frame?.policy.get("connect-src")
      ),
      eval: [published, preview, readOnly].map((frame) =>
        scripts(frame).some(
          (source) =>
            source === "'unsafe-eval'" ||
            source === "blob:" ||
            source === "data:"
        )
      ),
    }).toStrictEqual({
      sharedAsIs: 403,
      readOnlyDirectory: `/page-modules/${readOnlyOpened.artifact}/`,
      published: false,
      preview: true,
      readOnly: false,
      connect: [["'none'"], ["'none'"], ["'none'"]],
      eval: [false, false, false],
    });
  });

  it("stages a build again whose manifest was staged in an earlier format, and opens it at once", async () => {
    const builder = await signedInApi(idp, "builder");
    const { id } = await builder.api.apps.create({ name: "Desk" });
    const app = appIdSchema.parse(id);
    await release(builder, app, {
      "src/routes/index.tsx": `import { createFileRoute } from "@tanstack/react-router";

const Desk = () => <main>Desk</main>;

export const Route = createFileRoute("/")({ component: Desk });
`,
    });
    const opened = await builder.api.pages.open(app);
    const staged = await env.FILES.get(frameKey(opened.artifact));
    const current = stagedFrameSchema.parse(await staged?.json());
    // As a deploy before this format left it: no `preview`, at the key of
    // its own format, and none of this one's.
    const { preview: _preview, ...earlier } = current;
    await env.FILES.delete(frameKey(opened.artifact));
    await env.FILES.put(
      `page-frames/${opened.artifact}.json`,
      JSON.stringify(earlier)
    );
    const again = await builder.api.pages.open(app);
    const frame = await loadFrame(again);
    expect({
      sameBuild: again.artifact === opened.artifact,
      status: frame?.status,
    }).toStrictEqual({ sameBuild: true, status: 200 });
  });

  it("refuses the draft's update while its server code doesn't build, even of a page that calls none of it, and takes the fix", async () => {
    const { builder, app, revision, write } = await setUp();
    const { apps } = builder.api;
    const broken = await write(
      {
        "server/notes.ts": titlesUnbuilt,
        "src/routes/index.tsx": `import { createFileRoute } from "@tanstack/react-router";

const Desk = () => <main>Static</main>;

export const Route = createFileRoute("/")({ component: Desk });
`,
      },
      revision
    );
    const update = await refusalOf(apps.preview.update(app, broken, {}));
    const fixed = await write(
      { "server/notes.ts": titlesSaying("fixed") },
      broken
    );
    const afterFix = refreshed(await apps.preview.update(app, fixed, {}));
    expect({ broken: update, fixed: afterFix.revision }).toStrictEqual({
      broken: "page.build_failed",
      fixed,
    });
  });

  it("seals the same release whatever the draft's pages and components hold, but not its server code", async () => {
    const builder = await signedInApi(idp, "builder");
    const { id } = await builder.api.apps.create({ name: "Notes" });
    const app = appIdSchema.parse(id);
    const base = withFiles(notesFiles("sealed"), {
      "src/components/badge.tsx": `export const Badge = () => <span>One</span>;
`,
    });
    /**
     * What a seal of `files` holds, with the whole tree's hash taken out
     * wherever it is recorded (the manifest's identity, which its
     * verification report repeats), and the hashes that cover it.
     */
    const sealedOf = async (files: TestApp) => {
      const sealed = await sealDraftRelease(
        env,
        { app, version: 1 },
        new Map(Object.entries(files.files)),
        files.definition
      );
      const decoder = new TextDecoder();
      const bySha = new Map(
        sealed.artifacts.map(({ sha256, bytes }) => [
          sha256,
          decoder.decode(bytes),
        ])
      );
      const manifest = sealedManifestSchema.parse(JSON.parse(sealed.manifest));
      return {
        identity: withoutTree(
          JSON.stringify({
            ...manifest,
            artifacts: undefined,
            verificationReportHash: undefined,
          })
        ),
        contents: Object.fromEntries(
          manifest.artifacts.map(({ path, sha256 }) => [
            path,
            path.endsWith(".json")
              ? withoutTree(bySha.get(sha256) ?? "")
              : bySha.get(sha256),
          ])
        ),
      };
    };
    const [before, pagesOnly, server] = await Promise.all([
      sealedOf(base),
      sealedOf(
        withFiles(base, {
          "src/components/badge.tsx": `export const Badge = () => <span>Two</span>;
`,
          "src/routes/index.tsx": "export default function Desk( {",
        })
      ),
      sealedOf(
        withFiles(base, {
          "server/notes.ts": (
            notesFiles("sealed").files["server/notes.ts"] ?? ""
          ).replace(".take(100)", ".take(50)"),
        })
      ),
    ]);
    // Only the whole tree's hash, provenance, tells the first two apart:
    // every module, generated file and the rest of the identity are one.
    expect({
      pagesOnly,
      server:
        JSON.stringify(server.contents) === JSON.stringify(before.contents),
    }).toStrictEqual({ pagesOnly: before, server: false });
  });
});
