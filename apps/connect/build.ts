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

import { connectorBuilder } from "@grasp-os/compiler/build-connectors";
import {
  importsAsItRuns,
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
import { checkFixtures } from "@grasp-os/compiler/fixtures";
import {
  checkMirror,
  mirrorDescriptor,
  operationNamesFile,
  operationNamesSchema,
} from "@grasp-os/compiler/mirror";
import type { OperationNames } from "@grasp-os/compiler/mirror";
import { readSpec } from "@grasp-os/compiler/openapi";
import type { Spec } from "@grasp-os/compiler/openapi";
import {
  connectorManifestSchema,
  declarationMethod,
  fixtureVendor,
  fixturesSchema,
  manifestMethod,
  recordlessConnectors,
  shadowingConnectors,
  sharedMcpServers,
} from "@grasp-os/runtime/connector";
import type { ConnectorManifest, Fixtures } from "@grasp-os/runtime/connector";
import { urlConnectorIdSchema } from "@grasp-os/shared/connect";
import { isolateBase } from "@grasp-os/shared/runtime";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { build, defaultClientConditions } from "vite-plus";
import type { Plugin, Rolldown } from "vite-plus";
import { z } from "zod";

import { callTimeoutMs, McpError, mcpServer } from "./src/mcp.ts";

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

/**
 * A descriptor a connector's isolate answered, read as one of unknown
 * origin is (`mirrorDescriptor`): refused unless it is one.
 */
const descriptorSchema = z.unknown().transform((value, context) => {
  try {
    return mirrorDescriptor(value);
  } catch (error) {
    context.addIssue({
      code: "custom",
      message: error instanceof Error ? error.message : String(error),
    });
    return z.NEVER;
  }
});

/**
 * What a declared connector's isolate answers `declarationMethod` with
 * (the runtime's `DeclaredShapes`): what the mirror rule reads of it
 * besides its manifest.
 */
const declaredSchema = z.strictObject({
  base: z.string().optional(),
  openapi: z
    .strictObject({
      url: z.string(),
      sha256: z.string(),
      scheme: z.string().optional(),
    })
    .optional(),
  tools: z.record(
    z.string(),
    z.strictObject({
      routes: z.array(z.string()),
      args: z.record(z.string(), descriptorSchema),
      returns: descriptorSchema,
    })
  ),
});

type Declared = z.infer<typeof declaredSchema>;

/**
 * The spec a connector declares, from the file beside its entry
 * (`openapi.yaml` or `openapi.json`, as scripts/connector-openapi.ts writes
 * it), which must be the text its tools were generated from.
 */
const specBeside = async (
  entry: string,
  openapi: NonNullable<Declared["openapi"]>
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
  declared: Declared,
  manifest: ConnectorManifest
): Promise<void> => {
  const spec =
    declared.openapi === undefined
      ? undefined
      : await specBeside(entry, declared.openapi);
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
    ((declared.base ?? "") !== spec.base || !manifest.hosts.includes(spec.host))
  ) {
    throw new Error(
      `${manifest.name} calls ${manifest.hosts.join(", ")}${declared.base ?? ""}, but its spec is of ${spec.host}${spec.base}`
    );
  }
  // The shapes are what the connector's code answered: a tool its manifest
  // serves that they leave out would escape the rule, so each is a problem,
  // as is one they name that the manifest doesn't serve.
  const unread = [
    ...Object.keys(declared.tools)
      .filter((name) => !Object.hasOwn(manifest.actions, name))
      .map((tool) => ({ tool, message: "It isn't in its manifest." })),
    ...Object.keys(manifest.actions)
      .filter((name) => !Object.hasOwn(declared.tools, name))
      .map((tool) => ({
        tool,
        message: "Its manifest has it, but it declares no such tool.",
      })),
  ];
  const problems = [
    ...unread,
    ...checkMirror(
      Object.entries(declared.tools).flatMap(([name, each]) => {
        const action = Object.hasOwn(manifest.actions, name)
          ? manifest.actions[name]
          : undefined;
        if (action === undefined) {
          return [];
        }
        const { routes, mail, resource } = action;
        return [
          {
            name,
            routes: each.routes,
            args: each.args,
            returns: each.returns,
            // What the tool rules read of it, as its manifest's check reads
            // it (`declarationProblem`).
            ruled: {
              paths: routes.map((route) => route.path),
              mail:
                mail === undefined || resource === null
                  ? undefined
                  : { mailbox: resource, sortsOnly: mail === true },
            },
          },
        ];
      }),
      spec,
      names
    ),
  ];
  if (problems.length > 0) {
    const lines = problems.map(
      (problem) =>
        `${"tool" in problem ? problem.tool : problem.route}: ${problem.message}`
    );
    throw new Error(
      `${manifest.name} breaks the mirror rule:\n${lines.join("\n")}`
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

/**
 * What a connector's isolate sends anything to while the build reads it: a
 * worker that refuses every request and has no `connect` handler, so a
 * socket is refused too. A worker, not a function of the build's, which
 * Miniflare hands only the isolate's `fetch`: a socket it opens goes past
 * a function to the internet.
 */
const sealedOutbound = {
  name: "sealed",
  modules: [
    {
      type: "ESModule" as const,
      path: "sealed.js",
      contents:
        'export default { fetch: () => new Response("The build reaches nothing", { status: 502 }) };\n',
    },
  ],
  compatibilityDate: isolateBase.compatibilityDate,
};

/** The URL the build's MCP client posts to; the isolate answers any. */
const isolateEndpoint = "https://connector/mcp";

/** The JSON-RPC code of a method a server doesn't have. */
const methodNotFound = -32_601;

/**
 * The text of `error` and of each error it was caused by, one per line:
 * what a refusal says of why the isolate didn't answer.
 */
const reasonOf = (error: unknown): string => {
  const reasons: string[] = [];
  let each: unknown = error;
  while (each !== undefined) {
    reasons.push(each instanceof Error ? each.message : JSON.stringify(each));
    each = each instanceof Error ? each.cause : undefined;
  }
  return reasons.join("\n");
};

/**
 * What connector `code` says of itself, as its server answers it in an
 * isolate that reaches nothing, unchecked: its manifest
 * (`manifestMethod`), as connect reads one from code in an isolate
 * (connectors.ts `manifestIn`), and what it declares besides
 * (`declarationMethod`), undefined if it declares nothing. The isolate has
 * no Node.js, no env, no bindings and no way out (`sealedOutbound`):
 * whatever its code does as it loads reaches nothing of the build's or
 * CI's, and code that throws as it loads, I/O at the top level included,
 * which workerd refuses there, fails the build. Connect's MCP client holds
 * the reading to the time connect waits for a connector (`callTimeoutMs`)
 * once the isolate has loaded; workerd has no bound on loading a module,
 * so code that never finishes loading is held only to the CI job's.
 */
const answeredBy = async (
  entry: string,
  code: string
): Promise<{ manifest: unknown; declared: unknown }> => {
  const read = async (): Promise<{ manifest: unknown; declared: unknown }> => {
    const workerd = new Miniflare(
      convertV4MiniflareOptions({
        workers: [
          {
            name: "connector",
            modules: [
              { type: "ESModule", path: "connector.js", contents: code },
            ],
            ...isolateBase,
            outboundService: sealedOutbound.name,
          },
          sealedOutbound,
        ],
      })
    );
    try {
      const server = mcpServer(isolateEndpoint, async (request) => {
        const answer = await workerd.dispatchFetch(request.url, {
          method: request.method,
          headers: [...request.headers],
          body: await request.text(),
          signal: request.signal,
        });
        // What the isolate threw answering, as Miniflare answers it (a
        // tool that breaks the connector contract, which `defineConnector`
        // throws for as the manifest is built): the refusal's reason. Read
        // whole: a body that never ends only fails this build.
        if (answer.status === 500) {
          throw new Error(await answer.text());
        }
        // Unread: the client reads it up to its own cap.
        return new Response(answer.body, {
          status: answer.status,
          headers: [...answer.headers],
        });
      });
      const manifest = await server.send(manifestMethod, {});
      let declared: unknown;
      try {
        declared = await server.send(declarationMethod, {});
      } catch (error) {
        // A connector on the old kit that isn't declared doesn't have it.
        if (
          !(error instanceof McpError) ||
          error.refusal?.code !== methodNotFound
        ) {
          throw error;
        }
      }
      return { manifest, declared };
    } finally {
      // Disposing a runtime that failed to start throws why again: the
      // refusal below says it once, with the connector's name.
      await workerd.dispose();
    }
  };
  try {
    return await read();
  } catch (error) {
    throw new Error(
      `${entry} didn't load and answer what it is in an isolate that reaches nothing, so the build can't read its manifest:\n${reasonOf(error)}`,
      { cause: error }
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
 */
const oldKitBundle = async (entry: string): Promise<string> => {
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

/** A connector as the build reads it, before the release's checks. */
interface ReadConnector {
  manifest: ConnectorManifest;
  /** What it declares besides, if it is declared (`declarationMethod`). */
  declared: Declared | undefined;
  /** The module connect loads into its isolate. */
  code: string;
}

/**
 * The connector bundled from `entry` into `code`, as it answers what it is
 * in an isolate that reaches nothing (`answeredBy`): its manifest, which
 * must be valid, and what it declares, which must be readable.
 */
const readBundle = async (
  entry: string,
  code: string
): Promise<ReadConnector> => {
  const answered = await answeredBy(entry, code);
  return {
    manifest: connectorManifestSchema.parse(answered.manifest),
    declared:
      answered.declared === undefined
        ? undefined
        : declaredSchema.parse(answered.declared),
    code,
  };
};

/**
 * A connector on the old kit (`oldKit`), bundled by its rules
 * (`oldKitBundle`) and read as any is (`readBundle`). A declared one's
 * module may import nothing as it runs, as the `connector` target's may
 * not (`importsAsItRuns`): the runtime's `cloudflare:` modules the bundle
 * leaves out are the old kit's alone.
 */
export const oldKitConnector = async (
  entry: string
): Promise<ReadConnector> => {
  const read = await readBundle(entry, await oldKitBundle(entry));
  if (read.declared !== undefined && importsAsItRuns(read.code)) {
    throw new Error(`${entry} doesn't build:\n${importsAsItRunsRefusal}`);
  }
  return read;
};

/**
 * The connector at `entry`: bundled first, then asked what it is in an
 * isolate that reaches nothing, and nothing of it run in Node. One on the
 * old kit is read as `oldKitConnector` reads it; any other is built by
 * the `connector` target with `builder`, and must be declared.
 */
export const readConnector = async (
  builder: (files: ConnectorFiles) => Promise<ConnectorBuild>,
  entry: string
): Promise<ReadConnector> => {
  if (onOldKit(entry)) {
    // Google Workspace's and Microsoft 365's declared ones too, whose
    // entries serve the old kit's native syncs besides
    // (`withNativeSyncs`) until GRA-2311.
    return await oldKitConnector(entry);
  }
  const built = await builder(ownFiles(entry));
  if (!built.ok) {
    throw new Error(`${entry} doesn't build:\n${built.refusals.join("\n")}`);
  }
  const read = await readBundle(entry, built.code);
  if (read.declared === undefined) {
    throw new Error(
      `${entry} exports no connector made with defineConnector from ${sdkConnector}`
    );
  }
  return read;
};

/**
 * The manifest of each connector at `entries`, read as the build reads it
 * (`readConnector`), one at a time.
 */
export const connectorManifests = async (
  entries: readonly string[]
): Promise<ConnectorManifest[]> => {
  const builder = await connectorBuilder();
  const manifests: ConnectorManifest[] = [];
  for (const entry of entries) {
    // oxlint-disable-next-line no-await-in-loop -- one connector at a time
    const { manifest } = await readConnector(builder, entry);
    manifests.push(manifest);
  }
  return manifests;
};

/**
 * Builds the connectors at `entries` into `outFile`. Each one's manifest
 * comes from its bundled module, as it answers in an isolate that reaches
 * nothing (`readConnector`), so the manifest and the tools can't drift
 * apart and no connector's code runs with the build's access, and must be
 * valid; two connectors may not share a name. One with `fixtures.json`
 * beside its entry must replay it (`checkFixturesOf`), but for the one at
 * `recording`, whose cases a live run is recording. Returns the manifests
 * it wrote.
 */
export const buildConnectors = async (
  entries: readonly string[],
  outFile: string,
  recording?: string
): Promise<ConnectorManifest[]> => {
  const connectors: { manifest: ConnectorManifest; code: string }[] = [];
  const builder = await connectorBuilder();
  for (const entry of entries) {
    const { manifest, declared, code } =
      // oxlint-disable-next-line no-await-in-loop -- one connector at a time
      await readConnector(builder, entry);
    // A connector made from a URL goes by its ID; one of the release, by a
    // name of its own, with a client nobody enters for it, and with a
    // server inside no one company's network.
    if (
      urlConnectorIdSchema.safeParse(manifest.name).success ||
      manifest.mcp?.registration === "client" ||
      manifest.mcp?.network !== undefined
    ) {
      throw new Error(
        `${entry} is named or signs in as only a connector made from a URL does`
      );
    }
    // One serving its vendor's MCP server has no tools of its own.
    if (declared !== undefined && manifest.mcp === undefined) {
      // oxlint-disable-next-line no-await-in-loop -- one connector at a time
      await checkMirrorOf(entry, declared, manifest);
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
  return connectors.map(({ manifest }) => manifest);
};

if (import.meta.main) {
  await buildConnectors(connectorEntries(), connectorsFile);
}
