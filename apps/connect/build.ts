/**
 * Builds the native connectors into dist/connectors.js, once per release at
 * connect's build time: every package in packages/connectors, each as its
 * manifest and its MCP server built into one ES module by the compiler's
 * `connector` target, which core builds a connector made from a URL with
 * too (@grasp-os/compiler/connector). Connect imports
 * the result through `#connectors` and loads a connector's module into an
 * isolate of its own for each call, so adding a connector is adding a
 * package: no Worker, no wrangler.jsonc entry.
 */
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { connectorBuilder } from "@grasp-os/compiler/build-connectors";
import {
  importRefusalOf,
  importsAsItRunsRefusal,
  isolateEntry,
  sdkConnector,
  sdkEntries,
} from "@grasp-os/compiler/connector";
import type {
  ConnectorBuild,
  ConnectorFiles,
} from "@grasp-os/compiler/connector";
import { importsAsItRuns } from "@grasp-os/compiler/connector-imports";
import { checkFixtures } from "@grasp-os/compiler/fixtures";
import {
  checkMirror,
  operationNamesFile,
  operationNamesSchema,
} from "@grasp-os/compiler/mirror";
import type { OperationNames } from "@grasp-os/compiler/mirror";
import { readSpec } from "@grasp-os/compiler/openapi";
import type { Spec } from "@grasp-os/compiler/openapi";
import {
  connectorManifestSchema,
  fixtureVendor,
  fixturesSchema,
  recordlessConnectors,
  shadowingConnectors,
  sharedMcpServers,
} from "@grasp-os/runtime/connector";
import type {
  ConnectorDeclaration,
  ConnectorManifest,
  Fixtures,
} from "@grasp-os/runtime/connector";
import {
  clientConnectorIdSchema,
  ownEventTypes,
  urlConnectorIdSchema,
} from "@grasp-os/shared/connect";
import { isolateBase } from "@grasp-os/shared/runtime";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { build, defaultClientConditions } from "vite-plus";
import type { Plugin, Rolldown } from "vite-plus";
import { z } from "zod";

import { typesDeclaredBy } from "./src/declared-types.ts";
import { callTimeoutMs } from "./src/mcp.ts";

const root = import.meta.dirname;
const packages = path.join(root, "../../packages/connectors");

/** Where connect's `#connectors` import finds the release's connectors. */
export const connectorsFile = path.join(root, "dist/connectors.js");

const packageSchema = z.object({
  exports: z.object({ ".": z.string() }),
  dependencies: z.record(z.string(), z.string()).optional(),
});

/** A connector package's folder and its package.json. */
const connectorPackages = (): {
  dir: string;
  manifest: z.infer<typeof packageSchema>;
}[] =>
  readdirSync(packages)
    .map((dir) => path.join(packages, dir))
    .filter((dir) => existsSync(path.join(dir, "package.json")))
    .map((dir) => ({
      dir,
      manifest: packageSchema.parse(
        JSON.parse(readFileSync(path.join(dir, "package.json"), "utf-8"))
      ),
    }));

/** Every connector package's entry module. */
export const connectorEntries = (): string[] =>
  connectorPackages().map(({ dir, manifest }) => {
    const entry = path.resolve(dir, manifest.exports["."]);
    // A package builds only its own code, never a file outside its folder.
    if (!entry.startsWith(`${dir}${path.sep}`)) {
      throw new Error(`${dir}'s entry is outside its folder`);
    }
    return entry;
  });

const moduleSchema = z.object({
  default: z.object({
    manifest: z.unknown(),
    // A connector written on `sdkConnector` has its declaration; one on the
    // old kit hasn't, and isn't on the SDK until it moves.
    declaration: z
      .custom<ConnectorDeclaration>(
        (value) => typeof value === "object" && value !== null
      )
      .optional(),
  }),
});

/**
 * The spec a connector declares, from the file beside its entry
 * (`openapi.yaml` or `openapi.json`, as scripts/connector-openapi.ts writes
 * it), which must be the text its tools were generated from.
 */
const specBeside = async (
  entry: string,
  openapi: NonNullable<
    Extract<ConnectorDeclaration, { tools: unknown }>["openapi"]
  >
): Promise<Spec> => {
  const file = ["openapi.yaml", "openapi.json"]
    .map((name) => path.join(path.dirname(entry), name))
    .find((each) => existsSync(each));
  if (file === undefined) {
    throw new Error(`${entry} declares an OpenAPI spec, and none is beside it`);
  }
  const spec = await readSpec(
    readFileSync(file, "utf-8"),
    openapi.url,
    openapi.scheme
  );
  if (spec.sha256 !== openapi.sha256) {
    throw new Error(`${file} isn't the spec ${entry} was generated from`);
  }
  return spec;
};

/**
 * The vendor's operation names for a connector's routes, from the file
 * beside its entry (`operations.json`), as scripts/connector-operations.ts
 * derives it from the vendor's documents at `sources`, if it has one.
 */
const operationNamesBeside = (entry: string): OperationNames | undefined => {
  const file = path.join(path.dirname(entry), operationNamesFile);
  if (!existsSync(file)) {
    return undefined;
  }
  const { operations } = operationNamesSchema.parse(
    JSON.parse(readFileSync(file, "utf-8"))
  );
  return new Map(Object.entries(operations));
};

/**
 * Holds a connector written on `sdkConnector` to the mirror rule
 * (GRA-2319): each tool named from its route, and where it declares its
 * vendor's spec, each argument and answer field as the spec has it; or
 * else, where the vendor's operation names are beside it, each tool named
 * from its route as they say. The build fails on any tool that breaks it.
 */
const checkMirrorOf = async (
  entry: string,
  declaration: Extract<ConnectorDeclaration, { tools: unknown }>,
  manifest: ConnectorManifest
): Promise<void> => {
  const spec =
    declaration.openapi === undefined
      ? undefined
      : await specBeside(entry, declaration.openapi);
  const names = operationNamesBeside(entry);
  // The spec names its operations: names beside it would say it twice.
  if (spec !== undefined && names !== undefined) {
    throw new Error(
      `${entry} is held to its vendor's spec, which names its operations: keep no operations.json beside it`
    );
  }
  // Held to a spec, it calls the API the spec describes, nowhere else.
  if (
    spec !== undefined &&
    ((declaration.base ?? "") !== spec.base ||
      !declaration.hosts.includes(spec.host))
  ) {
    throw new Error(
      `${declaration.name} calls ${declaration.hosts.join(", ")}${declaration.base ?? ""}, but its spec is of ${spec.host}${spec.base}`
    );
  }
  const problems = checkMirror(
    Object.entries(declaration.tools).map(([name, each]) => {
      const action = manifest.actions[name];
      if (action === undefined) {
        throw new Error(`${name} isn't in ${declaration.name}'s manifest`);
      }
      const { routes, mail, resource } = action;
      return {
        name,
        routes: each.routes,
        args: each.args,
        returns: each.returns,
        // What the tool rules read of it, as its manifest's check reads it
        // (`declarationProblem`).
        ruled: {
          paths: routes.map((route) => route.path),
          mail:
            mail === undefined || resource === null
              ? undefined
              : { mailbox: resource, sortsOnly: mail === true },
        },
      };
    }),
    spec,
    names
  );
  if (problems.length > 0) {
    const lines = problems.map(
      (problem) =>
        `${"tool" in problem ? problem.tool : problem.route}: ${problem.message}`
    );
    throw new Error(
      `${declaration.name} breaks the mirror rule:\n${lines.join("\n")}`
    );
  }
};

/** Where a connector's recorded vendor answers are: beside its entry. */
export const fixturesFileOf = (entry: string): string =>
  path.join(path.dirname(entry), "fixtures.json");

/** The recorded vendor answers beside a connector's `entry`, if it has any. */
const fixturesBeside = (entry: string): Fixtures | undefined => {
  const file = fixturesFileOf(entry);
  return existsSync(file)
    ? fixturesSchema.parse(JSON.parse(readFileSync(file, "utf-8")))
    : undefined;
};

/**
 * Holds a connector to its recorded vendor answers (GRA-2328): each case
 * replayed on workerd, in the bundle connect loads into an isolate, whose
 * only network answers as recorded. The build fails on output that
 * doesn't match the recordings, paging that never ends, or an error
 * mapped to the wrong kind (@grasp-os/compiler/fixtures).
 */
const checkFixturesOf = async (
  name: string,
  code: string,
  fixtures: Fixtures
): Promise<void> => {
  let vendor = fixtureVendor([]);
  let unrecorded: string[] = [];
  const options = convertV4MiniflareOptions({
    modules: [{ type: "ESModule", path: "connector.js", contents: code }],
    ...isolateBase,
    outboundService: async (sent) => {
      const request = new Request(sent.url, {
        method: sent.method,
        headers: [...sent.headers],
        body:
          sent.method === "GET" || sent.method === "HEAD"
            ? null
            : await sent.arrayBuffer(),
      });
      const answer = await vendor.answer(request);
      if (answer !== undefined) {
        return answer;
      }
      unrecorded.push(`${request.method} ${request.url}`);
      return new Response("Not recorded", { status: 501 });
    },
  });
  const problems = await checkFixtures(
    fixtures,
    async (tool, args, exchanges) => {
      vendor = fixtureVendor(exchanges);
      unrecorded = [];
      // A worker of its own for each call, as connect loads a fresh
      // isolate for each, so nothing one call keeps reaches the next.
      const workerd = new Miniflare(options);
      let answer: unknown;
      try {
        // As long as connect waits for a connector's answer, so a
        // connector that never answers fails the build, not hangs it.
        const response = await workerd.dispatchFetch("https://connector/", {
          signal: AbortSignal.timeout(callTimeoutMs),
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name: tool, arguments: args },
          }),
        });
        answer = await response.json();
      } catch (error) {
        answer = { error: { message: `it didn't answer: ${String(error)}` } };
      } finally {
        await workerd.dispose();
      }
      return {
        answer,
        unrecorded,
        repeated: vendor.repeated,
        unsent: vendor.unsent(),
      };
    }
  );
  if (problems.length > 0) {
    throw new Error(
      `${name} doesn't replay its recorded vendor answers:\n${problems.join("\n")}`
    );
  }
};

const entryId = "\0connector-entry";

/**
 * The code still written with the old kit, Zod and the runtime, which may
 * import what it does until it moves to `sdkConnector` (GRA-2329): every
 * connector package that depends on the kit, the sample connectors of
 * connect's tests written with it, and Google Workspace's and Microsoft
 * 365's native syncs, with the entry that serves them (`withNativeSyncs`),
 * until they are declared syncs (GRA-2311). Only these import each other:
 * a declared tool's file imports none of them (`importRefusal`), so none
 * brings the runtime or Zod into it.
 */
const oldKit = [
  ...connectorPackages()
    .filter(({ manifest }) =>
      Object.hasOwn(manifest.dependencies ?? {}, "@grasp-os/connector-kit")
    )
    .map(({ dir }) => dir),
  ...[
    "index.ts",
    "calendar-sync.ts",
    "drive-sync.ts",
    "gmail-sync.ts",
    "google-sync.ts",
    "shared-drive-sync.ts",
  ].map((file) => path.join(packages, "google-workspace/src", file)),
  ...[
    "index.ts",
    "calendar-sync.ts",
    "graph-sync.ts",
    "library-sync.ts",
    "mail-sync.ts",
    "onedrive-sync.ts",
  ].map((file) => path.join(packages, "microsoft-365/src", file)),
  ...[
    "sample-connector.ts",
    "sample-sync-connector.ts",
    "sample-oauth-connector.ts",
    "composio-named-connector.ts",
  ].map((file) => path.join(root, "test/fixtures", file)),
];

/** Whether `file` is `folder` or inside it. */
const isWithin = (folder: string, file: string): boolean =>
  file === folder || file.startsWith(`${folder}${path.sep}`);

/** Whether `file` is code of the old kit's (`oldKit`). */
const onOldKit = (file: string): boolean =>
  oldKit.some((each) => isWithin(each, file));

/**
 * The folder of a connector's own files, from its `entry`: its package's,
 * for a package in packages/connectors, and else the entry's own folder,
 * so a sample connector of connect's tests reaches none of connect's code.
 */
const ownFolderOf = (entry: string): string => {
  const [name] = path.relative(packages, entry).split(path.sep);
  return isWithin(packages, entry) && name !== undefined
    ? path.join(packages, name)
    : path.dirname(entry);
};

/**
 * Why the module `importer` may not import `source`, while a connector on
 * the old kit whose own files are in `folder` is bundled; `undefined` when
 * it may. One of its own files imports the SDK's entries (`sdkEntries`)
 * and its own files but those of the old kit (`oldKit`), unless it is on
 * the old kit itself: Google Workspace's and Microsoft 365's declared
 * tools are held to what the `connector` target holds a connector to
 * while their native syncs keep them here (GRA-2311). Type-only imports
 * never get here: the transform erased them.
 */
export const importRefusal = (
  folder: string,
  source: string,
  importer: string
): string | undefined => {
  if (
    !isWithin(folder, importer) ||
    importer.split(path.sep).includes("node_modules") ||
    onOldKit(importer) ||
    sdkEntries.includes(source)
  ) {
    return undefined;
  }
  const file =
    source.startsWith("./") || source.startsWith("../")
      ? path.resolve(path.dirname(importer), source)
      : undefined;
  if (file !== undefined && isWithin(folder, file) && !onOldKit(file)) {
    return undefined;
  }
  return file !== undefined && onOldKit(file)
    ? `${importer} imports "${source}": only the old kit's own files import it, so a declared tool brings none of the runtime.`
    : importRefusalOf(importer, source);
};

/** Refuses, while bundling a connector on the old kit, what `importRefusal` does. */
const connectorImports = (folder: string): Plugin => ({
  name: "connector-imports",
  // Before Vite's own resolver, which would resolve the import first.
  enforce: "pre",
  resolveId: (source, importer) => {
    const refusal =
      importer === undefined || source.startsWith("\0")
        ? undefined
        : importRefusal(folder, source, importer);
    if (refusal !== undefined) {
      throw new Error(refusal);
    }
    return null;
  },
});

/**
 * The isolate's main module for a connector on the old kit: its MCP server
 * as its fetch handler, and nothing else (as the `connector` target's).
 */
const entryModule = (entry: string): Plugin => ({
  name: "connector-entry",
  resolveId: (id) => (id === entryId ? id : null),
  load: (id) => (id === entryId ? isolateEntry(entry) : null),
});

const chunksOf = (
  result: Awaited<ReturnType<typeof build>>
): Rolldown.OutputChunk[] =>
  [result]
    .flat()
    .flatMap((output) => ("output" in output ? output.output : []))
    .filter((file) => file.type === "chunk");

/**
 * The condition a connector is bundled for its isolate under: the
 * runtime's modules that only connect and its build need there take an
 * isolate's form under it (the runtime's `#connector-manifest`).
 */
const isolateCondition = "connector-isolate";

/**
 * A connector on the old kit (`oldKit`), bundled with what it imports into
 * one module, until it moves to `sdkConnector` and its `connector` target.
 * A `declared` one's module may import nothing as it runs, as the target's
 * may not (`importsAsItRuns`): the runtime's `cloudflare:` modules the
 * bundle leaves out are the old kit's alone.
 */
export const oldKitBundle = async (
  entry: string,
  declared: boolean
): Promise<string> => {
  const chunks = chunksOf(
    await build({
      configFile: false,
      root,
      logLevel: "warn",
      mode: "production",
      plugins: [connectorImports(ownFolderOf(entry)), entryModule(entry)],
      resolve: { conditions: [...defaultClientConditions, isolateCondition] },
      build: {
        write: false,
        minify: true,
        target: "es2022",
        modulePreload: false,
        copyPublicDir: false,
        rolldownOptions: {
          input: entryId,
          preserveEntrySignatures: "strict",
          // The runtime's own modules, which the isolate refuses anyway:
          // it gets no env and no bindings to import.
          external: [/^cloudflare:/u],
          output: { format: "es", codeSplitting: false },
        },
      },
    })
  );
  const [chunk] = chunks;
  if (chunk === undefined || chunks.length !== 1) {
    throw new Error(`${entry} didn't bundle into one module`);
  }
  if (declared && importsAsItRuns(chunk.code)) {
    throw new Error(`${entry} doesn't build:\n${importsAsItRunsRefusal}`);
  }
  return chunk.code;
};

/**
 * The files of the connector at `entry`, as the `connector` target reads
 * them: by path within its own folder (`ownFolderOf`), and nothing else.
 */
const ownFiles = (entry: string): ConnectorFiles => {
  const folder = ownFolderOf(entry);
  return {
    entry: path.relative(folder, entry).split(path.sep).join("/"),
    read: (file) => {
      const at = path.join(folder, ...file.split("/"));
      return isWithin(folder, at) && existsSync(at) && statSync(at).isFile()
        ? readFileSync(at, "utf-8")
        : undefined;
    },
  };
};

/**
 * Whether `name` is an ID the platform makes for a connector: one made
 * from a URL, or one a client built in Grasp. No release connector takes
 * either.
 */
const isPlatformMadeName = (name: string): boolean =>
  urlConnectorIdSchema.safeParse(name).success ||
  clientConnectorIdSchema.safeParse(name).success;

/**
 * Refuses the connectors the release ships, at `entries` (connectorEntries:
 * never a test's), for an event one declares that isn't one of the
 * release's own types (`ownEventTypes`), which the web words in the page's
 * language: any other would read in English on every page. Each event goes
 * by its type as connect names a declared one (`typesDeclaredBy`); a sync
 * is no event. Reads each manifest from its module, as buildConnectors does.
 */
export const refuseUnwordedEvents = async (
  entries: readonly string[]
): Promise<void> => {
  const ownTypes: readonly string[] = ownEventTypes;
  const manifests = await Promise.all(
    entries.map(async (entry) => {
      const loaded = moduleSchema.parse(
        await import(pathToFileURL(entry).href)
      );
      return {
        entry,
        manifest: connectorManifestSchema.parse(loaded.default.manifest),
      };
    })
  );
  for (const { entry, manifest } of manifests) {
    const unworded = typesDeclaredBy(manifest).find(
      (type) => !ownTypes.includes(type)
    );
    if (unworded !== undefined) {
      throw new Error(
        `${entry} declares the event ${unworded}, which isn't one of ownEventTypes: add it there, and its words in the web's connections/event-names.ts`
      );
    }
  }
};

/**
 * Builds the connectors at `entries` into `outFile`. Each one's manifest
 * comes from its module (so the manifest and the tools can't drift apart)
 * and must be valid; two connectors may not share a name. One with
 * `fixtures.json` beside its entry must replay it (`checkFixturesOf`),
 * but for the one at `recording`, whose cases a live run is recording.
 *
 * Reading the manifest runs the connector's module in Node, at build time,
 * with the build's access (CI's): connector code and its dependencies are
 * trusted as all of our code is, reviewed, pinned and aged (threat model
 * EG4, CI2).
 */
export const buildConnectors = async (
  entries: readonly string[],
  outFile: string,
  recording?: string
): Promise<void> => {
  const connectors: { manifest: ConnectorManifest; code: string }[] = [];
  const builder = await connectorBuilder();
  for (const entry of entries) {
    const loaded = moduleSchema.parse(
      // oxlint-disable-next-line no-await-in-loop -- one connector at a time
      await import(pathToFileURL(entry).href)
    );
    const manifest = connectorManifestSchema.parse(loaded.default.manifest);
    const { declaration } = loaded.default;
    // A connector made from a URL or built by a client goes by its ID;
    // one of the release, by a name of its own, with a client nobody
    // enters for it, and with a server inside no one company's network.
    if (
      isPlatformMadeName(manifest.name) ||
      manifest.mcp?.registration === "client" ||
      manifest.mcp?.network !== undefined
    ) {
      throw new Error(
        `${entry} is named or signs in as only a connector made from a URL or built by a client does`
      );
    }
    // One serving its vendor's MCP server has no tools of its own.
    if (declaration !== undefined && declaration.mcp === undefined) {
      // oxlint-disable-next-line no-await-in-loop -- one connector at a time
      await checkMirrorOf(entry, declaration, manifest);
    }
    let code: string;
    if (onOldKit(entry)) {
      // Google Workspace's and Microsoft 365's declared ones too, whose
      // entries serve the old kit's native syncs besides
      // (`withNativeSyncs`) until GRA-2311.
      // oxlint-disable-next-line no-await-in-loop -- one connector at a time
      code = await oldKitBundle(entry, declaration !== undefined);
    } else if (declaration === undefined) {
      throw new Error(
        `${entry} exports no connector made with defineConnector from ${sdkConnector}`
      );
    } else {
      // oxlint-disable-next-line no-await-in-loop -- one connector at a time
      const built: ConnectorBuild = await builder(ownFiles(entry));
      if (!built.ok) {
        throw new Error(
          `${entry} doesn't build:\n${built.refusals.join("\n")}`
        );
      }
      ({ code } = built);
    }
    if (connectors.some((each) => each.manifest.name === manifest.name)) {
      throw new Error(`Two connectors are named ${manifest.name}`);
    }
    // An app's record says how to sign in to it, and its connector gets its
    // token: one record per app, so neither is in doubt. A connector of the
    // old kit has none: it runs on its suite's connections, where one names
    // it as their server (connect's sample connectors), until GRA-2329.
    if (
      connectors.some(
        (each) =>
          each.manifest.provider === manifest.provider &&
          each.manifest.signIn !== undefined &&
          manifest.signIn !== undefined
      )
    ) {
      throw new Error(`Two connectors are for the app ${manifest.provider}`);
    }
    const fixtures = fixturesBeside(entry);
    if (fixtures !== undefined && entry !== recording) {
      // oxlint-disable-next-line no-await-in-loop -- one connector at a time
      await checkFixturesOf(manifest.name, code, fixtures);
    }
    connectors.push({ manifest, code });
  }
  const [shadowing] = shadowingConnectors(
    connectors.map(({ manifest }) => manifest)
  );
  if (shadowing !== undefined) {
    throw new Error(
      `${shadowing} serves an MCP server under another connector's provider`
    );
  }
  const [shared] = sharedMcpServers(connectors.map(({ manifest }) => manifest));
  if (shared !== undefined) {
    throw new Error(`${shared.join(" and ")} serve one MCP server`);
  }
  const [recordless] = recordlessConnectors(
    connectors.map(({ manifest }) => manifest)
  );
  if (recordless !== undefined) {
    throw new Error(
      `${recordless} carries no provider record, and no suite's signs in for it`
    );
  }
  mkdirSync(path.dirname(outFile), { recursive: true });
  writeFileSync(outFile, `export default ${JSON.stringify(connectors)};\n`);
  for (const { manifest, code } of connectors) {
    console.info(
      `Connector ${manifest.name}: ${(code.length / 1e3).toFixed(0)} kB`
    );
  }
};

if (import.meta.main) {
  const entries = connectorEntries();
  await refuseUnwordedEvents(entries);
  await buildConnectors(entries, connectorsFile);
}
