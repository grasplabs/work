/**
 * Builds the native connectors into dist/connectors.js, once per release at
 * connect's build time: every package in packages/connectors and every
 * vendor's MCP server in vendor-servers.ts, each as its
 * manifest and its MCP server built into one ES module by the compiler's
 * `connector` target, which core builds a connector made from a URL with
 * too (@grasp-os/compiler/connector). Connect imports
 * the result through `#connectors`. Eligible GETs use the platform runner.
 * Custom code gets a fresh isolate per call. Adding a connector means a
 * package, or an entry to that list: no Worker, no wrangler.jsonc entry.
 * A connector that serves its vendor's MCP server is built and checked as
 * any other, and shipped as its manifest alone: connect calls the vendor's
 * server, never its module.
 */
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";

import {
  checkIsolateModules,
  connectorBuilder,
  isolateCondition,
} from "@grasp-os/compiler/build-connectors";
import {
  importsAsItRunsRefusal,
  isolateEntry,
} from "@grasp-os/compiler/connector";
import type {
  ConnectorBuild,
  ConnectorFiles,
} from "@grasp-os/compiler/connector";
import {
  importRefusalOf,
  importsAsItRuns,
  quoted,
  sdkConnector,
  sdkEntries,
} from "@grasp-os/compiler/connector-imports";
import { checkFixtures } from "@grasp-os/compiler/fixtures";
import {
  checkMirror,
  declaredShapesSchema,
  mirrorToolsOf,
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
import type {
  ConnectorManifest,
  ActionManifest,
  DeclaredShapes,
  Fixtures,
} from "@grasp-os/runtime/connector";
import {
  clientConnectorIdSchema,
  ownEventTypes,
  urlConnectorIdSchema,
} from "@grasp-os/shared/connect";
import { canonicalText } from "@grasp-os/shared/json";
import { isolateBase } from "@grasp-os/shared/runtime";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import type { MiniflareOptions, Request as MiniflareRequest } from "miniflare";
import { build, defaultClientConditions } from "vite-plus";
import type { Plugin, Rolldown } from "vite-plus";
import { z } from "zod";

import { typesDeclaredBy } from "./src/declared-types.ts";
import {
  callTimeoutMs,
  McpError,
  mcpServer,
  nativeResponseBytes,
} from "./src/mcp.ts";
import { vendorServers } from "./vendor-servers.ts";

const root = import.meta.dirname;
const packages = path.join(root, "../../packages/connectors");

/** Where connect's `#connectors` import finds the release's connectors. */
export const connectorsFile = path.join(root, "dist/connectors.js");

const packageSchema = z.object({
  exports: z.object({ ".": z.string() }),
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

/** The entry of the vendor's server named `name` in vendor-servers.ts. */
const vendorEntry = (name: string): string =>
  `${path.join(root, "vendor-servers.ts")}#${name}`;

/**
 * Each vendor's server in vendor-servers.ts, by its entry, as the files of
 * the connector a package would hold for it: one `defineConnector` of what
 * the list says, which is JSON and so JavaScript as it is.
 */
const vendorFiles = new Map<string, ConnectorFiles>();
for (const server of vendorServers) {
  const key = vendorEntry(server.name);
  if (vendorFiles.has(key)) {
    throw new Error(
      `Two entries of vendor-servers.ts are named ${server.name}`
    );
  }
  const entry = "connector.ts";
  const source = `import { defineConnector } from ${JSON.stringify(sdkConnector)};

export default defineConnector(${JSON.stringify(server)});
`;
  vendorFiles.set(key, {
    entry,
    read: (file) => (file === entry ? source : undefined),
  });
}

/**
 * Every connector the release ships: each package's entry module, then
 * each vendor's server in vendor-servers.ts, by its name after that file's
 * path.
 */
export const connectorEntries = (): string[] => [
  ...connectorPackages().map(({ dir, manifest }) => {
    const entry = path.resolve(dir, manifest.exports["."]);
    // A package builds only its own code, never a file outside its folder.
    if (!entry.startsWith(`${dir}${path.sep}`)) {
      throw new Error(`${dir}'s entry is outside its folder`);
    }
    return entry;
  }),
  ...vendorServers.map(({ name }) => vendorEntry(name)),
];

/**
 * The spec a connector declares, from the file beside its entry
 * (`openapi.yaml` or `openapi.json`, as scripts/connector-openapi.ts writes
 * it), which must be the text its tools were generated from.
 */
const specBeside = async (
  entry: string,
  openapi: NonNullable<DeclaredShapes["openapi"]>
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
    openapi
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
  declared: DeclaredShapes,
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
  // The shapes are what the connector's code answered, held to the
  // manifest it made (`mirrorToolsOf`): each tool's routes and contract,
  // and no tool the manifest serves that they leave out, nor one they name
  // that it doesn't.
  const { tools, problems: unread } = mirrorToolsOf(declared, manifest);
  const problems = [...unread, ...checkMirror(tools, spec, names)];
  if (problems.length > 0) {
    // Each problem quoted: it holds the connector's field names, its
    // vendor's operation names (operations.json) and its spec's text. A
    // tool's name is an action's, which no line break is part of.
    const lines = problems.map(
      (problem) =>
        `${"tool" in problem ? problem.tool : quoted(problem.route)}: ${quoted(problem.message)}`
    );
    throw new Error(
      `${manifest.name} breaks the mirror rule:\n${lines.join("\n")}`
    );
  }
};

/** Where a connector's recorded vendor answers are: beside its entry. */
export const fixturesFileOf = (entry: string): string =>
  path.join(path.dirname(entry), "fixtures.json");

/**
 * The recorded vendor answers beside a connector's `entry`, if it has any:
 * none for a vendor's server in vendor-servers.ts, which has no folder of
 * its own and no tools to replay.
 */
const fixturesBeside = (entry: string): Fixtures | undefined => {
  if (vendorFiles.has(entry)) {
    return undefined;
  }
  const file = fixturesFileOf(entry);
  return existsSync(file)
    ? fixturesSchema.parse(JSON.parse(readFileSync(file, "utf-8")))
    : undefined;
};

/**
 * What a connector's isolate prints while the build reads it, as the build
 * prints it: each line after the connector's entry, so no line of the
 * connector's starts one of CI's, where a runner reads `::` as a workflow
 * command (Miniflare's `handleStructuredLogs`, which otherwise prints
 * each as the isolate wrote it).
 */
const isolateLogs =
  (entry: string) =>
  ({ level, message }: { level: string; message: string }): void => {
    for (const line of message.split(/\r\n|\r|\n/u)) {
      if (level === "error" || level === "warn") {
        console.error(`${entry}: ${line}`);
      } else {
        console.info(`${entry}: ${line}`);
      }
    }
  };

/** The worker a connector's isolate sends anything to (`isolateOptions`). */
const sealedName = "sealed";

/**
 * The isolate connector `code` from `entry` runs in while the build reads
 * it: no Node.js, no env, no bindings (`isolateBase`), and no way out but
 * a worker that has no `connect` handler, so a socket it opens is refused.
 * A worker, not a function of the build's, which Miniflare hands only the
 * isolate's `fetch`: a socket goes past a function to the internet. That
 * worker refuses every request, or hands it to `answer` where the build
 * gives one (the recorded vendor answers `checkFixturesOf` replays).
 */
const isolateOptions = (
  entry: string,
  code: string,
  answer?: (request: MiniflareRequest) => Promise<Response>
): MiniflareOptions =>
  convertV4MiniflareOptions({
    handleStructuredLogs: isolateLogs(entry),
    workers: [
      {
        name: "connector",
        modules: [{ type: "ESModule", path: "connector.js", contents: code }],
        ...isolateBase,
        outboundService: sealedName,
      },
      {
        name: sealedName,
        modules: [
          {
            type: "ESModule",
            path: "sealed.js",
            contents:
              answer === undefined
                ? 'export default { fetch: () => new Response("The build reaches nothing", { status: 502 }) };\n'
                : "export default { fetch: (request, env) => env.ANSWER.fetch(request) };\n",
          },
        ],
        compatibilityDate: isolateBase.compatibilityDate,
        ...(answer === undefined
          ? {}
          : { serviceBindings: { ANSWER: answer } }),
      },
    ],
  });

/**
 * What `work` settles as, failing once `timeoutMs` have passed without it:
 * workerd has no bound on loading a module, and Miniflare waits for it to
 * load before it honours a request's signal.
 */
const withinTime = async <Value>(
  work: Promise<Value>,
  timeoutMs: number
): Promise<Value> => {
  const timer = new AbortController();
  try {
    return await Promise.race([
      work,
      delay(timeoutMs, undefined, { signal: timer.signal }).then(() => {
        throw new Error(
          `It didn't load and answer within ${timeoutMs / 1000} s.`
        );
      }),
    ]);
  } finally {
    timer.abort();
  }
};

/**
 * What `work` settled as, once `workerd` is disposed: its own failure
 * wins, since disposing a runtime that failed to start throws why again,
 * and so does one that fails as it is stopped.
 */
const disposedAfter = async <Value>(
  workerd: Miniflare,
  work: Promise<Value>
): Promise<Value> => {
  const [settled] = await Promise.allSettled([work]);
  const [disposal] = await Promise.allSettled([workerd.dispose()]);
  if (settled.status === "rejected") {
    throw settled.reason;
  }
  if (disposal.status === "rejected") {
    throw disposal.reason;
  }
  return settled.value;
};

/**
 * Holds a connector to its recorded vendor answers (GRA-2328): each case
 * replayed on workerd, in the bundle connect loads into an isolate, whose
 * only network answers as recorded, in the isolate the build reads it in
 * (`isolateOptions`). The build fails on output that doesn't match the
 * recordings, paging that never ends, an error mapped to the wrong kind
 * (@grasp-os/compiler/fixtures), or a call not answered within
 * `timeoutMs`.
 */
const checkFixturesOf = async (
  entry: string,
  name: string,
  code: string,
  fixtures: Fixtures,
  timeoutMs: number
): Promise<void> => {
  let vendor = fixtureVendor([]);
  let unrecorded: string[] = [];
  const options = isolateOptions(entry, code, async (sent) => {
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
        answer = await disposedAfter(
          workerd,
          withinTime(
            (async () => {
              const response = await workerd.dispatchFetch(
                "https://connector/",
                {
                  method: "POST",
                  headers: { "content-type": "application/json" },
                  body: JSON.stringify({
                    jsonrpc: "2.0",
                    id: 1,
                    method: "tools/call",
                    params: { name: tool, arguments: args },
                  }),
                }
              );
              return await response.json();
            })(),
            timeoutMs
          )
        );
      } catch (error) {
        answer = { error: { message: `it didn't answer: ${String(error)}` } };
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
 * The first `maxBytes` of `body` as text, and `…` where it goes on: the
 * body is cancelled once read that far.
 */
const textUpTo = async (
  body: NodeReadableStream | null,
  maxBytes: number
): Promise<string> => {
  const reader = body?.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let left = maxBytes;
  try {
    for (;;) {
      // oxlint-disable-next-line no-await-in-loop -- a stream is read in order
      const chunk = await reader?.read();
      if (chunk === undefined || chunk.done) {
        return `${text}${decoder.decode()}`;
      }
      const bytes: unknown = chunk.value;
      if (!(bytes instanceof Uint8Array)) {
        throw new TypeError("The answer isn't a byte stream");
      }
      if (bytes.byteLength > left) {
        return `${text}${decoder.decode(bytes.subarray(0, left))}…`;
      }
      left -= bytes.byteLength;
      text += decoder.decode(bytes, { stream: true });
    }
  } finally {
    await reader?.cancel();
  }
};

/**
 * What connector `code` says of itself, as its server answers it in an
 * isolate that reaches nothing (`isolateOptions`), unchecked: its manifest
 * (`manifestMethod`), as connect reads one from code in an isolate
 * (connectors.ts `manifestIn`), and what it declares besides
 * (`declarationMethod`), undefined if it declares nothing. Whatever its
 * code does as it loads reaches nothing of the build's or CI's, and code
 * that throws as it loads, I/O at the top level included, which workerd
 * refuses there, fails the build. So does code that hasn't loaded and
 * answered within `timeoutMs`, the time connect waits for a connector:
 * the isolate is then stopped. Answers are read up to what connect reads
 * of a native connector (`nativeResponseBytes`).
 */
const answeredBy = async (
  entry: string,
  code: string,
  timeoutMs: number
): Promise<{ manifest: unknown; declared: unknown }> => {
  const read = async (
    workerd: Miniflare
  ): Promise<{ manifest: unknown; declared: unknown }> => {
    const server = mcpServer(
      isolateEndpoint,
      async (request) => {
        const answer = await workerd.dispatchFetch(request.url, {
          method: request.method,
          headers: [...request.headers],
          body: await request.text(),
          signal: request.signal,
        });
        // What the isolate threw answering, as Miniflare answers it (a
        // tool that breaks the connector contract, which `defineConnector`
        // throws for as the manifest is built): the refusal's reason.
        if (answer.status === 500) {
          throw new Error(await textUpTo(answer.body, nativeResponseBytes));
        }
        // Unread: the client reads it up to its cap.
        return new Response(answer.body, {
          status: answer.status,
          headers: [...answer.headers],
        });
      },
      nativeResponseBytes,
      timeoutMs
    );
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
  };
  try {
    const workerd = new Miniflare(isolateOptions(entry, code));
    return await disposedAfter(workerd, withinTime(read(workerd), timeoutMs));
  } catch (error) {
    // Why, as one JSON string: it holds what the connector and workerd
    // said of it, none of which may start a line of CI's log. Hence no
    // `cause` either: Node prints an uncaught error's cause as it is.
    // oxlint-disable-next-line preserve-caught-error -- its text is in the message, quoted
    throw new Error(
      `${entry} didn't load and answer what it is in an isolate that reaches nothing, so the build can't read its manifest: ${quoted(reasonOf(error))}`
    );
  }
};

const entryId = "\0connector-entry";

/**
 * What a connector on the old kit is bundled by: the files of the old
 * kit's (`files`), which may import what they do, and the entries on it
 * that are declared connectors besides (`declared`), which must answer
 * what they declare. `theOldKit` is the release's; connect's tests hold
 * the rules to stand-ins of their own.
 */
export interface OldKit {
  readonly files: readonly string[];
  readonly declared: readonly string[];
}

/**
 * The release's old kit (`OldKit`). Its files are the code still written
 * with the old kit, Zod and the runtime, which may import what it does
 * until it moves to `sdkConnector` (GRA-2329), named file by file: the
 * sample connectors of connect's tests written with it, and Google
 * Workspace's and Microsoft 365's native syncs, with the entry that serves
 * them, until they are declared syncs (GRA-2311). Nothing a package says
 * of itself adds to it. Only these import each other: a declared tool's
 * file imports none of them (`importRefusal`), so none brings the runtime
 * or Zod into it. Those two entries are its declared ones, which serve
 * their native syncs (`withNativeSyncs`): each must answer what it
 * declares, or its tools would escape the mirror rule.
 */
const theOldKit: OldKit = {
  files: [
    ...[
      "index.ts",
      "drive-sync.ts",
      "google-sync.ts",
      "shared-drive-sync.ts",
    ].map((file) => path.join(packages, "google-workspace/src", file)),
    ...["index.ts", "graph-sync.ts", "onedrive-sync.ts"].map((file) =>
      path.join(packages, "microsoft-365/src", file)
    ),
    ...[
      "sample-connector.ts",
      "sample-sync-connector.ts",
      "sample-oauth-connector.ts",
    ].map((file) => path.join(root, "test/fixtures", file)),
  ],
  declared: ["google-workspace", "microsoft-365"].map((name) =>
    path.join(packages, name, "src/index.ts")
  ),
};

/**
 * `id` as a path of this platform's: Vite's ids use forward slashes on
 * Windows too, where a path's separator is a backslash.
 */
const pathOf = (id: string): string => path.resolve(id);

/**
 * Where `file` really is, as the operating system names it
 * (`realpathSync.native`): Node's own `realpathSync` keeps the case a
 * path was given in, which Windows doesn't tell apart.
 */
const realOf = (file: string): string => realpathSync.native(file);

/**
 * Whether `file` is `folder` or inside it; regardless of case on Windows,
 * whose file system doesn't tell `c:\` from `C:\`.
 */
const isWithin = (folder: string, file: string): boolean => {
  const [outer, inner] =
    process.platform === "win32"
      ? [folder.toLowerCase(), file.toLowerCase()]
      : [folder, file];
  return inner === outer || inner.startsWith(`${outer}${path.sep}`);
};

/**
 * Where each of `files` really is, as the build runs: one that doesn't
 * exist is refused, naming the list it is on.
 */
const realFilesOf = (files: readonly string[]): string[] =>
  files.map((file) => {
    if (!existsSync(file)) {
      throw new Error(
        `${file} is on the old kit's list (theOldKit in apps/connect/build.ts) and doesn't exist: take it off the list.`
      );
    }
    return realOf(file);
  });

/** Whether `file` is one of the old kit's `kitFiles`, where each really is. */
const onOldKit = (file: string, kitFiles: readonly string[]): boolean =>
  kitFiles.some((each) => isWithin(each, pathOf(file)));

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

/** The repo's installed packages. */
const installedPackages = path.join(root, "../../node_modules");

/** Whether `source` names a file by its path, relative or whole. */
const isPath = (source: string): boolean =>
  source.startsWith("./") ||
  source.startsWith("../") ||
  path.isAbsolute(source);

/**
 * Why the module `importer` may not import `source`, while a connector on
 * the old kit whose own files are in `folder` is bundled; `undefined` when
 * it may. One of its own files imports the SDK's entries (`sdkEntries`)
 * and its own files but those of the old kit (`kitFiles`), unless it is
 * on the old kit itself: Google Workspace's and Microsoft 365's declared
 * tools are held to what the `connector` target holds a connector to
 * while their native syncs keep them here (GRA-2311). Type-only imports
 * never get here: the transform erased them. `importer` is a Vite id or a
 * path, and `folder` and `kitFiles` where each really is (`realOf`). This
 * reads what an import names; `connectorImports` holds every import to
 * where it really leads besides.
 */
export const importRefusal = (
  folder: string,
  source: string,
  id: string,
  kitFiles: readonly string[] = realFilesOf(theOldKit.files),
  installed: string = realOf(installedPackages)
): string | undefined => {
  const importer = pathOf(id);
  if (
    !isWithin(folder, importer) ||
    // The repo's installed packages, where they really are: a folder named
    // node_modules inside a connector's is its own files as any other.
    isWithin(installed, importer) ||
    onOldKit(importer, kitFiles) ||
    sdkEntries.includes(source)
  ) {
    return undefined;
  }
  const file = isPath(source)
    ? path.resolve(path.dirname(importer), source)
    : undefined;
  if (
    file !== undefined &&
    isWithin(folder, file) &&
    !onOldKit(file, kitFiles)
  ) {
    return undefined;
  }
  return file !== undefined && onOldKit(file, kitFiles)
    ? `${quoted(importer)} imports ${quoted(source)}: only the old kit's own files import it, so a declared tool brings none of the runtime.`
    : importRefusalOf(importer, source);
};

/**
 * The platform's packages an old-kit connector is bundled with, as its
 * imports reach them: the runtime and the old kit it is written with, and
 * what they import of the platform's; any other of the repo's folders is
 * nothing a connector's bundle reads.
 */
const platformPackages = ["connector-kit", "runtime", "sdk", "shared"].map(
  (name) => path.join(root, "../../packages", name)
);

/** The extensions of a module a connector's bundle may hold: code, never data. */
const codeExtensions = new Set([
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
]);

/**
 * What of `import.meta` an old-kit bundle refuses, and why: each has Vite
 * read something of the build's into the module.
 */
const importMetaRefused = [
  {
    words: "import.meta.glob",
    why: "a connector imports modules by name, never files by a pattern.",
  },
  {
    words: "import.meta.url",
    why: "a connector imports modules by name, never a file by its address.",
  },
  {
    words: "import.meta.env",
    why: "a connector reads nothing of the build's environment.",
  },
];

/**
 * Refuses, while bundling a connector on the old kit whose own files are
 * in `ownFolder`, what `importRefusal` does, and every import, whoever
 * imports it, by where it really leads (`realOf`): only to a module of
 * code in the connector's own folder, the platform's packages it is
 * bundled with (`platformPackages`), or the repo's installed packages, so
 * no path, link or package reads a file from anywhere else into the
 * bundle. Of the connector's own files, one imports another only where
 * that really is in its folder and not the old kit's. From any module it
 * refuses what has Vite read a file rather than import a module: an
 * import with a query (`?raw`, `?url`, `?inline`).
 */
const connectorImports = (ownFolder: string, kit: OldKit): Plugin => {
  const folder = realOf(ownFolder);
  const kitFiles = realFilesOf(kit.files);
  const installed = realOf(installedPackages);
  const roots = [folder, ...platformPackages.map(realOf), installed];
  return {
    name: "connector-imports",
    // Before Vite's own resolver and its plugins, which would resolve the
    // import or read the glob first.
    enforce: "pre",
    async resolveId(source, importer, options) {
      if (importer === undefined || source.startsWith("\0")) {
        return null;
      }
      if (source.includes("?")) {
        throw new Error(
          `${quoted(pathOf(importer))} imports ${quoted(source)}: a connector imports modules, never a file read by a query.`
        );
      }
      const refusal = importRefusal(
        folder,
        source,
        importer,
        kitFiles,
        installed
      );
      if (refusal !== undefined) {
        throw new Error(refusal);
      }
      const resolved = await this.resolve(source, importer, {
        ...options,
        skipSelf: true,
      });
      if (
        resolved === null ||
        resolved.external !== false ||
        resolved.id.startsWith("\0")
      ) {
        return resolved;
      }
      const file = realOf(pathOf(resolved.id));
      const own =
        isWithin(folder, pathOf(importer)) &&
        !onOldKit(importer, kitFiles) &&
        isPath(source);
      if (own && (!isWithin(folder, file) || onOldKit(file, kitFiles))) {
        throw new Error(
          `${quoted(pathOf(importer))} imports ${quoted(source)}, which is ${quoted(file)}: a connector imports only its own files.`
        );
      }
      if (!roots.some((each) => isWithin(each, file))) {
        throw new Error(
          `${quoted(pathOf(importer))} imports ${quoted(source)}, which is ${quoted(file)}: a connector's bundle holds its own files, the platform's packages it is built with and installed packages, nothing else.`
        );
      }
      if (!codeExtensions.has(path.extname(file))) {
        throw new Error(
          `${quoted(pathOf(importer))} imports ${quoted(source)}, which is ${quoted(file)}: a connector imports modules of code, never a file of data.`
        );
      }
      return resolved;
    },
    // What has Vite read files or the build's env into a module, refused
    // by the text: a first refusal. A glob it misses is still read file by
    // file through `resolveId` above, which refuses any file outside the
    // roots; and Vite reads a file for `new URL(…, import.meta.url)`, and
    // fills `import.meta.env`, only where the code says so in these words.
    // A virtual module (`\0`) is a plugin's, Vite's own preload helper
    // among them, never a connector's file.
    transform(code, id) {
      if (id.startsWith("\0")) {
        return null;
      }
      const used = importMetaRefused.find(({ words }) => code.includes(words));
      if (used !== undefined) {
        throw new Error(
          `${quoted(pathOf(id))} uses ${used.words}: ${used.why}`
        );
      }
      return null;
    },
  };
};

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

const runnerEntry = path.join(root, "src/http-runner.ts");

/**
 * One module for the platform GET runner or a legacy connector entry.
 */
const isolateBundle = async (
  entry: string,
  plugins: Plugin[] = []
): Promise<string> => {
  const chunks = chunksOf(
    await build({
      configFile: false,
      root,
      // No `.env` file's values in `import.meta.env`.
      envDir: false,
      logLevel: "warn",
      mode: "production",
      plugins,
      resolve: { conditions: [...defaultClientConditions, isolateCondition] },
      build: {
        write: false,
        minify: true,
        target: "es2022",
        modulePreload: false,
        copyPublicDir: false,
        // A file named by `new URL(…, import.meta.url)` is never read
        // into the module.
        assetsInlineLimit: 0,
        rolldownOptions: {
          input: entry,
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
  if (entry === runnerEntry) {
    checkIsolateModules(chunks);
    if (importsAsItRuns(chunk.code)) {
      throw new Error(`${entry} doesn't build:\n${importsAsItRunsRefusal}`);
    }
  }
  return chunk.code;
};

/**
 * The files of the connector at `entry`, as the `connector` target reads
 * them: by path within its own folder (`ownFolderOf`), where each really
 * is, and nothing else.
 */
const ownFiles = (entry: string): ConnectorFiles => {
  const folder = ownFolderOf(entry);
  const real = realOf(folder);
  return {
    entry: path.relative(folder, entry).split(path.sep).join("/"),
    read: (file) => {
      const at = path.join(folder, ...file.split("/"));
      // Where it really is: a link inside the folder may lead out of it.
      const where = existsSync(at) ? realOf(at) : undefined;
      // Code alone, as the old kit's bundle holds it: never a file of data.
      return where !== undefined &&
        codeExtensions.has(path.extname(where)) &&
        isWithin(real, where) &&
        statSync(where).isFile()
        ? readFileSync(where, "utf-8")
        : undefined;
    },
  };
};

/** A connector as the build reads it, before the release's checks. */
interface ReadConnector {
  manifest: ConnectorManifest;
  /** What it declares besides, if it is declared (`declarationMethod`). */
  declared: DeclaredShapes | undefined;
  /** Its module, which connect loads into its isolate where it runs it. */
  code: string;
}

/** `value` read by `schema`, or a refusal saying what of `entry` isn't valid. */
const validOf = <Value>(
  entry: string,
  what: string,
  schema: z.ZodType<Value>,
  value: unknown
): Value => {
  const read = schema.safeParse(value);
  if (!read.success) {
    throw new Error(
      `${entry}: ${what} isn't valid:\n${z.prettifyError(read.error)}`,
      { cause: read.error }
    );
  }
  return read.data;
};

/**
 * The connector bundled from `entry` into `code`, as it answers what it is
 * in an isolate that reaches nothing (`answeredBy`) within `timeoutMs`:
 * its manifest, which must be valid, and what it declares, which must be
 * readable.
 */
const readBundle = async (
  entry: string,
  code: string,
  timeoutMs: number
): Promise<ReadConnector> => {
  const answered = await answeredBy(entry, code, timeoutMs);
  return {
    manifest: validOf(
      entry,
      "its manifest",
      connectorManifestSchema,
      answered.manifest
    ),
    declared:
      answered.declared === undefined
        ? undefined
        : validOf(
            entry,
            "what it declares",
            declaredShapesSchema,
            answered.declared
          ),
    code,
  };
};

/**
 * A connector on the old kit, bundled by its rules (`isolateBundle`, the
 * release's `theOldKit` unless a test gives `kit`) and read as any is
 * (`readBundle`) within `timeoutMs`. A declared one's module may import
 * nothing as it runs, as the `connector` target's may not
 * (`importsAsItRuns`): the runtime's `cloudflare:` modules the bundle
 * leaves out are the old kit's alone. One of the kit's declared entries
 * must answer what it declares.
 */
export const oldKitConnector = async (
  entry: string,
  {
    timeoutMs = callTimeoutMs,
    kit = theOldKit,
  }: { timeoutMs?: number; kit?: OldKit } = {}
): Promise<ReadConnector> => {
  const read = await readBundle(
    entry,
    await isolateBundle(entryId, [
      connectorImports(ownFolderOf(entry), kit),
      entryModule(entry),
    ]),
    timeoutMs
  );
  if (
    read.declared === undefined &&
    realFilesOf(kit.declared).some((each) => isWithin(each, realOf(entry)))
  ) {
    throw new Error(
      `${entry} doesn't answer what it declares (${declarationMethod}), so its tools can't be held to the mirror rule`
    );
  }
  if (read.declared !== undefined && importsAsItRuns(read.code)) {
    throw new Error(`${entry} doesn't build:\n${importsAsItRunsRefusal}`);
  }
  return read;
};

/**
 * The connector at `entry`: bundled first, then asked what it is in an
 * isolate that reaches nothing, and nothing of it run in Node, within
 * `timeoutMs` (`answeredBy`). One on the old kit is read as
 * `oldKitConnector` reads it; any other is built by the `connector` target
 * with `builder`, and must be declared.
 */
export const readConnector = async (
  builder: (files: ConnectorFiles) => Promise<ConnectorBuild>,
  entry: string,
  timeoutMs: number = callTimeoutMs
): Promise<ReadConnector> => {
  const vendor = vendorFiles.get(entry);
  if (
    vendor === undefined &&
    onOldKit(realOf(entry), realFilesOf(theOldKit.files))
  ) {
    // Google Workspace's and Microsoft 365's declared ones too, whose
    // entries serve the old kit's native syncs besides
    // (`withNativeSyncs`) until GRA-2311.
    return await oldKitConnector(entry, { timeoutMs });
  }
  const built = await builder(vendor ?? ownFiles(entry));
  if (!built.ok) {
    throw new Error(`${entry} doesn't build:\n${built.refusals.join("\n")}`);
  }
  const read = await readBundle(entry, built.code, timeoutMs);
  if (read.declared === undefined) {
    throw new Error(
      `${entry} exports no connector made with defineConnector from ${sdkConnector}`
    );
  }
  return read;
};

/**
 * What `work` gives for each of `entries`, all at once; if any fails, one
 * error with every failure, in the order of `entries`, whichever came
 * first.
 */
const eachOf = async <Value>(
  entries: readonly string[],
  work: (entry: string) => Promise<Value>
): Promise<Value[]> => {
  const settled = await Promise.allSettled(entries.map(work));
  const failures = settled.flatMap((each): unknown[] =>
    each.status === "rejected" ? [each.reason] : []
  );
  if (failures.length > 0) {
    throw new Error(
      failures
        .map((each) => (each instanceof Error ? each.message : String(each)))
        .join("\n\n"),
      { cause: failures }
    );
  }
  return settled.flatMap((each) =>
    each.status === "fulfilled" ? [each.value] : []
  );
};

/**
 * The manifest of each connector at `entries`, read as the build reads it
 * (`readConnector`), all at once.
 */
export const connectorManifests = async (
  entries: readonly string[]
): Promise<ConnectorManifest[]> => {
  const builder = await connectorBuilder();
  return await eachOf(entries, async (entry) => {
    const { manifest } = await readConnector(builder, entry);
    return manifest;
  });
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
 * is no event. Reads each manifest as buildConnectors does, in an isolate
 * that reaches nothing (`readConnector`). The type is the manifest's
 * name and an event's, which their schemas hold to lowercase words: no
 * line break, so no quoting.
 */
export const refuseUnwordedEvents = async (
  entries: readonly string[]
): Promise<void> => {
  const ownTypes: readonly string[] = ownEventTypes;
  const builder = await connectorBuilder();
  const reads = await eachOf(entries, async (entry) => {
    const { manifest } = await readConnector(builder, entry);
    return { entry, manifest };
  });
  for (const { entry, manifest } of reads) {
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

// Keep confirmation cards, including their input fields and structured previews.
// Descriptions, derived argument names and the executor can change independently.
const publishedAction = (action: ActionManifest) => {
  const {
    description: _description,
    http: _http,
    input: _argumentNames,
    ...published
  } = action;
  return published;
};

const sha256 = (text: string): string =>
  createHash("sha256").update(text).digest("hex");

export interface ContractBaseline {
  file: string;
  update?: boolean;
}

/** One line per public contract, so a change names exactly what to review. */
const checkContracts = (
  manifests: readonly ConnectorManifest[],
  { file, update = false }: ContractBaseline
): void => {
  const lines = new Map<string, string>();
  const add = (id: string, value: unknown): void => {
    lines.set(id, `${id} ${sha256(canonicalText(value))}`);
  };
  for (const {
    title: _title,
    catalog: _catalog,
    actions,
    events,
    syncs,
    ...connection
  } of manifests) {
    const { name } = connection;
    add(`${name}.connection`, connection);
    for (const [action, definition] of Object.entries(actions)) {
      add(`${name}.actions.${action}`, publishedAction(definition));
    }
    for (const [group, definitions] of Object.entries({ events, syncs })) {
      for (const [key, definition] of Object.entries(definitions ?? {})) {
        add(`${name}.${group}.${key}`, definition);
      }
    }
  }

  const current = `${[...lines.values()].toSorted().join("\n")}\n`;
  if (update) {
    writeFileSync(file, current);
    return;
  }
  const saved = existsSync(file) ? readFileSync(file, "utf-8") : "";
  if (saved === current) {
    return;
  }
  // Removing each reviewed identifier leaves only the additions.
  const changes: string[] = [];
  for (const line of saved.split("\n")) {
    const [id = ""] = line.split(" ", 1);
    if (id === "") {
      continue;
    }
    if (lines.get(id) !== line) {
      changes.push(`- ${id} ${lines.has(id) ? "changed" : "removed"}`);
    }
    lines.delete(id);
  }
  for (const id of lines.keys()) {
    changes.push(`- ${id} added`);
  }
  if (changes.length > 10) {
    changes.splice(10, changes.length, `… and ${changes.length - 10} more`);
  }
  throw new Error(
    `Review connector contract changes and run node apps/connect/build.ts --update-contracts to accept them:\n${changes.join("\n") || "contracts.txt is out of order or incorrectly formatted"}`
  );
};

/**
 * Builds the connectors at `entries` into `outFile`. Each one's manifest
 * comes from its bundled module, as it answers in an isolate that reaches
 * nothing (`readConnector`), so the manifest and the tools can't drift
 * apart and no connector's code runs with the build's access, and must be
 * valid; two connectors may not share a name. One with `fixtures.json`
 * beside its entry must replay it (`checkFixturesOf`), but for the one at
 * `recording`, whose cases a live run is recording. Each is read within
 * `timeoutMs`, the time connect waits for a connector unless a test says
 * otherwise. One that serves its vendor's MCP server is written without its
 * code, which connect never runs. Returns the manifests it wrote.
 */
export const buildConnectors = async (
  entries: readonly string[],
  outFile: string,
  {
    recording,
    contracts,
    timeoutMs = callTimeoutMs,
  }: {
    recording?: string;
    contracts?: ContractBaseline;
    timeoutMs?: number;
  } = {}
): Promise<ConnectorManifest[]> => {
  const connectors: { manifest: ConnectorManifest; code?: string }[] = [];
  const builder = await connectorBuilder();
  // Read together, each in an isolate of its own; checked one at a time.
  const reads = await eachOf(entries, async (entry) => ({
    entry,
    ...(await readConnector(builder, entry, timeoutMs)),
  }));
  for (const { entry, manifest, declared, code } of reads) {
    // A connector made from a URL or built by a client goes by its ID;
    // one of the release, by a name of its own, with a server inside no
    // one company's network. One that signs in with a registered client
    // (`registration: "client"`) takes the one each company's admin
    // enters, kept as its state: its manifest has no field for a client,
    // so none is written into it.
    if (
      isPlatformMadeName(manifest.name) ||
      manifest.mcp?.network !== undefined
    ) {
      throw new Error(
        `${entry} is named or reached as only a connector made from a URL or built by a client is`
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
      await checkFixturesOf(entry, manifest.name, code, fixtures, timeoutMs);
    }
    connectors.push(
      manifest.mcp === undefined ? { manifest, code } : { manifest }
    );
  }
  const manifests = connectors.map(({ manifest }) => manifest);
  const [shadowing] = shadowingConnectors(manifests);
  if (shadowing !== undefined) {
    throw new Error(
      `${shadowing} serves an MCP server under another connector's provider`
    );
  }
  const [shared] = sharedMcpServers(manifests);
  if (shared !== undefined) {
    throw new Error(`${shared.join(" and ")} serve one MCP server`);
  }
  const [recordless] = recordlessConnectors(manifests);
  if (recordless !== undefined) {
    throw new Error(
      `${recordless} carries no provider record, and no suite's signs in for it`
    );
  }
  if (contracts !== undefined) {
    checkContracts(manifests, contracts);
  }
  mkdirSync(path.dirname(outFile), { recursive: true });
  const runner = await isolateBundle(runnerEntry);
  const hash = sha256(runner);
  writeFileSync(
    outFile,
    `export default ${JSON.stringify(connectors)};\nexport const httpRunner = ${JSON.stringify({ code: runner, hash })};\n`
  );
  for (const { manifest, code } of connectors) {
    console.info(
      `Connector ${manifest.name}: ${code === undefined ? "its manifest alone" : `${(code.length / 1e3).toFixed(0)} kB`}`
    );
  }
  return manifests;
};

if (import.meta.main) {
  const { values } = parseArgs({
    options: { "update-contracts": { type: "boolean" } },
  });
  const entries = connectorEntries();
  await refuseUnwordedEvents(entries);
  await buildConnectors(entries, connectorsFile, {
    contracts: {
      file: path.join(root, "contracts.txt"),
      update: values["update-contracts"],
    },
  });
}
