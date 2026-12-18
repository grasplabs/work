import { sha256Hex } from "@grasp-os/shared/encoding";
import type { AppId } from "@grasp-os/shared/ids";
import { canonicalJson, canonicalText } from "@grasp-os/shared/json";
import type { Json } from "@grasp-os/shared/json";
import { env } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import { loadRelease, sealedPages } from "../src/app-releases.ts";
import type { Release } from "../src/app-releases.ts";
import {
  inspectAppCode,
  buildAppTests,
  buildPages,
  pageArtifact,
} from "../src/builds.ts";
import {
  appReleaseStores,
  appVersions,
  sdkReleaseManifests,
  sdkResourceBindings,
} from "../src/db/core/schema.ts";
import {
  sealedChunkPath,
  sealedPagesPath,
  preloadAddresses,
} from "../src/page-frame.ts";
import type { FrameCode } from "../src/page-frame.ts";
import { testApp, withFiles } from "./app-definitions.ts";
import type { AppSpec, TestApp, TestSource } from "./app-definitions.ts";
import { appWith, artifactKey, putArtifact, seal } from "./sealed-apps.ts";

// What app-releases*.test.ts share: the Apps they seal and how they read
// and rewrite a sealed release.

/** The Notes App's definition. */
export const notesSpec = (): AppSpec => ({
  tables: {
    notes: {
      fields: {
        title: "v.string().trim().min(1).max(200)",
        body: 'v.string().max(100_000).default("")',
      },
      access: { read: "owner", write: "owner" },
      indexes: { by_updated: ["_updatedAt"] },
    },
  },
});

/**
 * Notes, laid out as spec 8 has an App: its schema, functions and
 * registration, its values saying `label`, so each label is another version.
 */
export const notesFiles = (label = "Notes"): TestApp =>
  testApp(notesSpec(), {
    "values.ts": `// ${label}
import { v } from "@grasp-os/sdk/app";

export const noteFields = {
  title: v.string().trim().min(1).max(200),
  body: v.string().max(100_000).default(""),
};
`,
    "server/notes.ts": `import { v } from "@grasp-os/sdk/app";
import { internal } from "@server/_generated/internal";
import { action, doc, internalQuery, mutation, query } from "@server/_generated/server";
import { noteFields } from "../values.ts";

export const get = query({
  args: { id: v.id("notes") },
  returns: doc("notes").nullable(),
  handler: async (ctx, args) => await ctx.db.get("notes", args.id),
});

export const create = mutation({
  args: { title: noteFields.title, body: noteFields.body },
  returns: v.id("notes"),
  handler: async (ctx, args) => await ctx.db.insert("notes", args),
});

export const count = internalQuery({
  args: {},
  returns: v.number(),
  handler: async (ctx) => {
    const notes = await ctx.db.query("notes").take(100);
    return notes.length;
  },
});

export const tally = action({
  args: {},
  returns: v.number(),
  handler: async (ctx) => await ctx.runQuery(internal.notes.count, {}),
});
`,
  });

/** The Notes App's files with one more table, `name`. */
export const withTable = (name: string): TestApp => {
  const spec = notesSpec();
  return testApp(
    {
      ...spec,
      tables: { ...spec.tables, [name]: { fields: { label: "v.string()" } } },
    },
    notesFiles().files
  );
};

/** The artifact of `release` at `path`. */
export const artifactAt = (release: Release, path: string) => {
  const entry = release.manifest.artifacts.find(
    (artifact) => artifact.path === path
  );
  if (entry === undefined) {
    throw new Error(`No artifact at ${path}`);
  }
  return entry;
};

/**
 * How many builds of an App's server code the build cache holds: its
 * inspections and its checked builds.
 */
export const builds = async (): Promise<number> => {
  const listed = await env.FILES.list({ prefix: "build-cache/" });
  return listed.objects.filter(
    ({ key }) =>
      key.includes("/app-inspect-build/") || key.includes("/app-build/")
  ).length;
};

/** A table-less App: nothing to store, so no store binding. */
export const tablelessFiles = (): TestApp =>
  testApp(
    { tables: {} },
    {
      "server/hello.ts": `import { v } from "@grasp-os/sdk/app";
import { query } from "@server/_generated/server";
export const hello = query({ args: {}, returns: v.string(), handler: () => "hello" });
`,
    }
  );

/** JSON text that holds an object, as a mutable record. */
export const jsonRecord = (text: string): Record<string, Json> => {
  const parsed: unknown = JSON.parse(text);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("Not a JSON object");
  }
  // SAFETY: parsed JSON, checked just above to be an object.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  return parsed as Record<string, Json>;
};

/** Where a release's check evidence is among its artifacts. */
export const evidencePath = ".grasp/verification.json";

/** What a consistent rewrite of a sealed release changes. */
export interface Rewrite {
  /** Changes the check's evidence, recorded again for the rewritten release first. */
  readonly evidence?: (evidence: Record<string, Json>) => void;
  /** The evidence's text, when not canonical. */
  readonly evidenceText?: (evidence: Record<string, Json>) => string;
  /** Changes the manifest once its evidence is recorded again. */
  readonly last?: (manifest: Record<string, Json>) => void;
  /** Changes `contracts.json`, stored again under its new hash. */
  readonly contracts?: (contracts: Record<string, Json>) => void;
  /** Changes the manifest. */
  readonly manifest?: (manifest: Record<string, Json>) => void;
  /** The manifest's text, when not canonical. */
  readonly text?: (manifest: Record<string, Json>) => string;
}

/** The text of the stored artifact `entry` names, as a load decodes it. */
export const storedText = async (entry: Json): Promise<[string, string]> => {
  const { path, sha256 } = z
    .object({ path: z.string(), sha256: z.string() })
    .parse(entry);
  const stored = await env.FILES.get(await artifactKey(sha256));
  const bytes = (await stored?.arrayBuffer()) ?? new ArrayBuffer(0);
  return [
    path,
    new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes),
  ];
};

/** The modules among `manifest`'s artifacts under `dir`, by name. */
export const modulesUnder = async (
  manifest: Record<string, Json>,
  dir: string
): Promise<Record<string, string>> => {
  const entries = Array.isArray(manifest.artifacts) ? manifest.artifacts : [];
  const texts = await Promise.all(entries.map(storedText));
  return Object.fromEntries(
    texts
      .filter(([path]) => path.startsWith(dir))
      .map(([path, text]) => [path.slice(dir.length), text])
  );
};

/**
 * Records the check's evidence of `release` again for `manifest`, its
 * rewrite, as someone with write access to storage could: its identities
 * the rewritten manifest's and the hashes of its modules, SDK and
 * migration evidence recomputed, then `change.evidence` applied, stored
 * under its new hash and named by the manifest.
 */
export const recordEvidence = async (
  release: Release,
  manifest: Record<string, Json>,
  change: Rewrite
): Promise<void> => {
  const entry = artifactAt(release, evidencePath);
  const stored = await env.FILES.get(await artifactKey(entry.sha256));
  const evidence = jsonRecord((await stored?.text()) ?? "{}");
  const observed = jsonRecord(JSON.stringify(evidence.observed));
  evidence.source = {
    resourceId: manifest.resourceId ?? null,
    sourceTreeHash: manifest.sourceTreeHash ?? null,
    definitionHash: manifest.definitionHash ?? null,
  };
  evidence.candidate = {
    resourceVersion: manifest.resourceVersion ?? null,
    contractHash: manifest.contractHash ?? null,
    schemaHash: manifest.schemaHash ?? null,
  };
  evidence.profile = {
    compilerVersion: manifest.compilerVersion ?? null,
    sdkVersion: manifest.sdkVersion ?? null,
    uiVersion: manifest.uiVersion ?? null,
  };
  observed.checkedModules = await sha256Hex(
    canonicalJson(await modulesUnder(manifest, "modules/"))
  );
  observed.sdkModules = await sha256Hex(
    canonicalJson(await modulesUnder(manifest, "sdk/"))
  );
  observed.migrations = await sha256Hex(
    canonicalJson(manifest.migrationEvidence ?? null)
  );
  evidence.observed = observed;
  change.evidence?.(evidence);
  const text = change.evidenceText?.(evidence) ?? canonicalJson(evidence);
  const bytes = new TextEncoder().encode(text);
  const sha256 = await sha256Hex(text);
  await putArtifact(sha256, bytes);
  const artifacts: readonly Json[] = Array.isArray(manifest.artifacts)
    ? manifest.artifacts
    : [];
  manifest.artifacts = artifacts.map((artifact) =>
    z.object({ path: z.string() }).parse(artifact).path === evidencePath
      ? { path: evidencePath, sha256, bytes: bytes.byteLength }
      : artifact
  );
  manifest.verificationReportHash = sha256;
};

/**
 * Rewrites the stored release of `app`'s version 1 as someone with write
 * access to storage could, consistently: every hash recomputed, the
 * manifest's, its artifacts' and the binding's, so only what the change
 * itself breaks can be refused.
 */
export const rewrite = async (
  app: string,
  release: Release,
  change: Rewrite
): Promise<void> => {
  const manifest = jsonRecord(JSON.stringify(release.manifest));
  if (change.contracts !== undefined) {
    const entry = artifactAt(release, ".grasp/contracts.json");
    const stored = await env.FILES.get(await artifactKey(entry.sha256));
    const contracts = jsonRecord((await stored?.text()) ?? "{}");
    change.contracts(contracts);
    const text = `${canonicalJson(contracts)}\n`;
    const bytes = new TextEncoder().encode(text);
    const sha256 = await sha256Hex(text);
    await putArtifact(sha256, bytes);
    manifest.artifacts = release.manifest.artifacts.map((artifact) =>
      artifact.path === entry.path
        ? { path: artifact.path, sha256, bytes: bytes.byteLength }
        : { ...artifact }
    );
    manifest.contractHash = sha256;
  }
  change.manifest?.(manifest);
  await recordEvidence(release, manifest, change);
  change.last?.(manifest);
  const text = change.text?.(manifest) ?? canonicalJson(manifest);
  const hash = await sha256Hex(text);
  await drizzle(env.DB)
    .update(sdkReleaseManifests)
    .set({ manifest: text, manifestHash: hash })
    .where(eq(sdkReleaseManifests.appId, app));
  await drizzle(env.DB)
    .update(sdkResourceBindings)
    .set({ manifestHash: hash })
    .where(eq(sdkResourceBindings.resourceId, app));
  await drizzle(env.DB)
    .update(appReleaseStores)
    .set({ manifestHash: hash })
    .where(eq(appReleaseStores.appId, app));
};

/** Whether `path` is of sealed pages: their build, a chunk, a kit file, or an older format's. */
const isPagesPath = (path: string): boolean =>
  path === "pages.json" ||
  path.startsWith("pages/") ||
  path.startsWith("addressed-pages/") ||
  path.startsWith("page-builds/") ||
  path.startsWith("page-chunks/") ||
  path.startsWith("kit/");

/**
 * Puts `artifacts` (text by path) in place of the pages `app`'s version 1
 * sealed and their kit files, as someone with write access to storage
 * could (`rewrite`), the version still published under the rewritten
 * manifest: only what the pages hold can be refused.
 */
const rewritePagesArtifacts = async (
  app: AppId,
  artifacts: Record<string, string>
): Promise<void> => {
  const release = await loadRelease(env, app, 1);
  const [sealed] = await drizzle(env.DB)
    .select({ seal: sdkReleaseManifests.sealId })
    .from(sdkReleaseManifests)
    .where(
      and(
        eq(sdkReleaseManifests.appId, app),
        eq(sdkReleaseManifests.version, 1)
      )
    );
  const written = await Promise.all(
    Object.entries(artifacts).map(async ([path, text]) => {
      const bytes = new TextEncoder().encode(text);
      const sha256 = await sha256Hex(text);
      // Held by the release and recorded as their SHA-256, as its seal
      // stores them.
      await putArtifact(sha256, bytes, {
        sha256,
        ...(sealed?.seal === null || sealed?.seal === undefined
          ? {}
          : { heldBy: sealed.seal }),
      });
      return { path, sha256, bytes: bytes.byteLength };
    })
  );
  await rewrite(app, release, {
    manifest: (manifest) => {
      manifest.artifacts = [
        ...release.manifest.artifacts
          .filter(({ path }) => !isPagesPath(path))
          .map((artifact) => ({ ...artifact })),
        ...written,
      ].toSorted((a, b) => (a.path < b.path ? -1 : 1));
    },
  });
  const [stored] = await drizzle(env.DB)
    .select({ hash: sdkReleaseManifests.manifestHash })
    .from(sdkReleaseManifests)
    .where(eq(sdkReleaseManifests.appId, app));
  await drizzle(env.DB)
    .update(appVersions)
    .set({ publishedManifestHash: stored?.hash ?? null })
    .where(and(eq(appVersions.appId, app), eq(appVersions.version, 1)));
};

/** The text of artifact `sha256`, as R2 keeps it. */
const artifactText = async (sha256: string): Promise<string> => {
  const object = await env.FILES.get(await artifactKey(sha256));
  return (await object?.text()) ?? "";
};

/**
 * The pages `app`'s `version` sealed, read as an open reads them: the
 * build they are, and its code, each chunk and kit file it loads read
 * from its artifact.
 */
export const sealedPagesOf = async (
  app: AppId,
  version = 1
): Promise<{ artifact: string; code: FrameCode }> => {
  const sealed = await sealedPages(env, app, version);
  if (sealed === undefined) {
    throw new Error("The App's version seals no pages");
  }
  const { preload: _preload, modules: hashes, ...code } = await sealed.read();
  const decoder = new TextDecoder();
  const [modules, kitCode] = await Promise.all([
    Promise.all(
      Object.entries(hashes).map(
        async ([name, sha256]) => [name, await artifactText(sha256)] as const
      )
    ),
    Promise.all(
      [...new Set(Object.values(code.kit))].map(
        async (file) =>
          [file, decoder.decode(await sealed.kitFile(file))] as const
      )
    ),
  ]);
  return {
    artifact: sealed.artifact,
    code: {
      ...code,
      modules: Object.fromEntries(modules),
      kitCode: Object.fromEntries(kitCode),
    },
  };
};

/** `code` as this release seals it: its build, each chunk by the SHA-256 of its bytes. */
const sealedForm = async (code: FrameCode) => {
  const { kitCode, modules, ...own } = code;
  const hashes = Object.fromEntries(
    await Promise.all(
      Object.entries(modules).map(
        async ([name, text]) => [name, await sha256Hex(text)] as const
      )
    )
  );
  const artifact = await pageArtifact("production", {
    ...own,
    modules: hashes,
  });
  return { artifact, own, hashes, modules, kitCode };
};

/**
 * Seals `code` as the pages of `app`'s version 1, as this release seals
 * pages: their build, named by its artifact, each chunk and each kit file
 * of `code.kitCode` apart (`rewritePagesArtifacts`). Answers that build.
 */
export const rewritePages = async (
  app: AppId,
  code: FrameCode
): Promise<string> => {
  const { artifact, own, hashes, modules, kitCode } = await sealedForm(code);
  await rewritePagesArtifacts(app, {
    [sealedPagesPath(artifact)]: canonicalText({
      ...own,
      modules: hashes,
      preload: preloadAddresses({ ...own, modules }, own.packages),
    }),
    ...Object.fromEntries(
      Object.entries(modules).map(([name, text]) => [
        sealedChunkPath(own.addresses[name] ?? ""),
        text,
      ])
    ),
    ...Object.fromEntries(
      Object.entries(kitCode).map(([file, text]) => [`kit/${file}.js`, text])
    ),
  });
  return artifact;
};

/**
 * The formats releases sealed their pages in before this one: before
 * their pages were named by their build (`unnamed`: one `pages.json` of
 * their code, the kit's code in it, and its build), before they called
 * their App's own address (`page-reached`: `pages/<artifact>.json`, their
 * runtime reaching the App through Grasp's page alone), and before each
 * module was an artifact of its own (`inline-modules`:
 * `addressed-pages/<artifact>.json`, every module's code in it).
 */
export const olderPageFormats = [
  "unnamed",
  "page-reached",
  "inline-modules",
] as const;

/** The folder each format of `olderPageFormats` but `unnamed` sealed pages in. */
const olderFolders = {
  "page-reached": "pages",
  "inline-modules": "addressed-pages",
} as const;

/**
 * Seals the pages of `app`'s version 1 again in `format`, one of the
 * formats of releases before (`olderPageFormats`), as they were sealed
 * then (`rewritePagesArtifacts`).
 */
export const sealInOlderFormat = async (
  app: AppId,
  format: (typeof olderPageFormats)[number] = "unnamed"
): Promise<void> => {
  const { artifact, code } = await sealedPagesOf(app);
  if (format === "unnamed") {
    await rewritePagesArtifacts(app, {
      "pages.json": canonicalText({ code, artifact }),
    });
    return;
  }
  const { kitCode, ...own } = code;
  await rewritePagesArtifacts(app, {
    [`${olderFolders[format]}/${artifact}.json`]: canonicalText(own),
    ...Object.fromEntries(
      Object.entries(kitCode).map(([file, text]) => [`kit/${file}.js`, text])
    ),
  });
};

/** What loading `app`'s version 1 was refused with: its code, and the artifact it names. */
export const refusedLoad = async (app: AppId): Promise<string> => {
  try {
    await loadRelease(env, app, 1);
  } catch (error) {
    const refused = z
      .object({
        code: z.string(),
        details: z.object({ path: z.string() }).partial().optional(),
      })
      .safeParse(error);
    return refused.success
      ? `${refused.data.code} at ${refused.data.details?.path ?? "none"}`
      : String(error);
  }
  return "loaded";
};

/** `record`'s object member `key`, as a mutable record. */
export const member = (record: Record<string, Json>, key: string) =>
  jsonRecord(JSON.stringify(record[key] ?? null));

/** `change` made to `evidence`'s section `key`. */
export const inSection =
  (key: string, change: (section: Record<string, Json>) => void) =>
  (evidence: Record<string, Json>): void => {
    const section = member(evidence, key);
    change(section);
    evidence[key] = section;
  };

export const otherHash = "1".repeat(64);

/** What a seal of `files` was refused with: its code, and the files its diagnostics name. */
export const refusedSeal = async (
  files: TestSource
): Promise<{ code: string; files: string[] }> => {
  const fixture = await appWith(files);
  try {
    await seal(fixture);
    return { code: "ok", files: [] };
  } catch (error) {
    const refusal = z
      .object({
        code: z.string(),
        details: z
          .object({
            diagnostics: z.array(z.object({ file: z.string().nullable() })),
          })
          .optional(),
      })
      .safeParse(error);
    if (!refusal.success) {
      return { code: String(error), files: [] };
    }
    const { code, details } = refusal.data;
    return {
      code,
      files: [
        ...new Set(
          (details?.diagnostics ?? []).map(({ file }) => file ?? "(App)")
        ),
      ].toSorted(),
    };
  }
};

/** A server file added to the notes, holding `source`. */
export const withFunction = (source: string): TestApp =>
  withFiles(notesFiles(), {
    "server/extra.ts": source,
  });

/**
 * Modules App code never imports: every entry of the platform's runtime,
 * and paths of the SDK that aren't its entries, including the platform
 * entries the SDK had before the runtime held them.
 */
export const platformModules = [
  "@grasp-os/runtime/app",
  "@grasp-os/runtime/server",
  "@grasp-os/runtime/react",
  "@grasp-os/runtime/workflow",
  "@grasp-os/runtime/testing",
  "@grasp-os/runtime/host",
  "@grasp-os/runtime/definition",
  "@grasp-os/runtime/page",
  "@grasp-os/runtime/check",
  "@grasp-os/runtime/forms",
  "@grasp-os/sdk/client",
  "@grasp-os/sdk/host",
  "@grasp-os/sdk/src/app.ts",
  "@grasp-os/sdk/",
  "@grasp-os/runtime",
  "@grasp-os/app-kit/../runtime/host",
  "@grasp-os/shared/json",
] as const;

/** How a file names a module: for its values, or for its types alone. */
export const importForms = {
  values: (module: string, index: number) =>
    `import { a${index} } from "${module}";\nvoid a${index};`,
  types: (module: string, index: number) =>
    `import type { A${index} } from "${module}";\nexport type B${index} = A${index};`,
  "re-exported types": (module: string, index: number) =>
    `export type { A${index} } from "${module}";`,
  "an import type": (module: string, index: number) =>
    `export type C${index} = typeof import("${module}");`,
  "a type's require": (module: string, index: number) =>
    `import type D${index} = require("${module}");\nexport type E${index} = typeof D${index};`,
} as const;

/** A file that names every platform module as `form` writes one. */
export const namingAll = (
  form: (module: string, index: number) => string
): string =>
  platformModules.map((module, index) => form(module, index)).join("\n");

/** What a build said, whatever it built. */
export const saidSchema = z.object({
  diagnostics: z
    .array(
      z.object({
        file: z.string().optional(),
        rule: z.string(),
        message: z.string(),
        severity: z.string(),
      })
    )
    .default([]),
});

/** What a build said about `file`, as the modules each import it refused named. */
export const refusedIn = (built: object, file: string): string[] =>
  saidSchema
    .parse(built)
    .diagnostics.filter((diagnostic) => diagnostic.file === file)
    .flatMap(({ message }) =>
      platformModules.filter((module) => message.includes(`"${module}"`))
    )
    .toSorted();

/** The errors a build said. */
export const errorsOf = (built: object): string[] =>
  saidSchema
    .parse(built)
    .diagnostics.filter(({ severity }) => severity === "error")
    .map(({ message }) => message);

/** Types a page may name that its values may not: the App SDK only supplies `v` at runtime. */
export const pageTypes =
  'import type { FunctionReturn } from "@grasp-os/sdk/app";\nimport type { ReactNode } from "react";\nexport type Shown = FunctionReturn<never> | ReactNode;';

/** Types other App code may name from a module its values may not reach. */
export const codeTypes =
  'import type { Doc } from "@grasp-os/sdk/app/server";\nexport type Stored = Doc<never>;';

/** Each kind of App file, the build that reads it, and what it holds besides. */
export const targets = {
  "a page": {
    types: pageTypes,
    file: "src/routes/index.tsx",
    wrap: (lines: string) =>
      `${lines}\nimport { createFileRoute } from "@tanstack/react-router";\n\nfunction Notes() {\n  return null;\n}\n\nexport const Route = createFileRoute("/")({ component: Notes });\n`,
    build: async (files: Record<string, string>) =>
      await buildPages(env, files, "app-test"),
  },
  "a component": {
    types: pageTypes,
    file: "src/components/note.tsx",
    others: {
      "src/routes/index.tsx": `import { createFileRoute } from "@tanstack/react-router";
import { Note } from "../components/note";

function Notes() {
  return <Note />;
}

export const Route = createFileRoute("/")({ component: Notes });
`,
    },
    wrap: (lines: string) =>
      `${lines}\nexport function Note() {\n  return null;\n}\n`,
    build: async (files: Record<string, string>) =>
      await buildPages(env, files, "app-test"),
  },
  "a declaration file": {
    types: pageTypes,
    file: "notes.d.ts",
    // Declarations name modules only for their types.
    typesOnly: true,
    others: {
      "src/routes/index.tsx": `import { createFileRoute } from "@tanstack/react-router";
function Notes() {
  return null;
}

export const Route = createFileRoute("/")({ component: Notes });
`,
    },
    wrap: (lines: string) => `${lines}\nexport type Declared = string;\n`,
    build: async (files: Record<string, string>) =>
      await buildPages(env, files, "app-test"),
  },
  "a function": {
    types: codeTypes,
    file: "server/extra.ts",
    wrap: (lines: string) => `${lines}\nexport const extra = 1;\n`,
    build: async (files: Record<string, string>) =>
      await inspectAppCode(env, files, "app-test"),
  },
  "the shared values": {
    types: codeTypes,
    file: "values.ts",
    wrap: (lines: string) => `${lines}\nexport const shared = 1;\n`,
    build: async (files: Record<string, string>) =>
      await inspectAppCode(env, files, "app-test"),
  },
  "a migration": {
    types: codeTypes,
    file: "server/migrations/0001-extra.ts",
    wrap: (lines: string) => `${lines}\nexport const migration = 1;\n`,
    build: async (files: Record<string, string>) =>
      await inspectAppCode(env, files, "app-test"),
  },
  "a test": {
    types: codeTypes,
    file: "tests/extra.test.ts",
    wrap: (lines: string) => `${lines}\nexport const test = 1;\n`,
    build: async (files: Record<string, string>) =>
      await buildAppTests(env, files, "app-test"),
  },
} as const;

/** A page that imports `Props` by `line` and names it. */
export const pageShowingProps = (line: string): string =>
  `import { createFileRoute } from "@tanstack/react-router";
${line}\nexport type Shown = Props;\nfunction Notes() {\n  return null;\n}\n

export const Route = createFileRoute("/")({ component: Notes });
`;
