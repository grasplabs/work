/**
 * Derives the vendor's operation names of a connector written by hand
 * (`operations.json` beside its entry): for each route its tools are named
 * from, the name the vendor's own spec gives that operation, or null where
 * the spec has none. Connect's build names the tools by them (the mirror
 * rule, packages/compiler/src/tool-names.ts): where the vendor names an
 * operation by its route's last literal, that literal is the action, not a
 * collection.
 *
 * The specs are the vendor's published documents, read as served: OpenAPI
 * (JSON or YAML) and Google's discovery documents, each at a URL that
 * names one version of it where the vendor has one (Graph's OpenAPI at a
 * commit of microsoftgraph/msgraph-metadata, never a branch; Google's
 * discovery documents have none). The file keeps each URL with the
 * SHA-256 of the document read there, as JSON with its keys sorted (Google
 * serves one document's keys in a different order each time), so a run
 * without URLs reads the same ones again. Run it again after adding a tool or
 * changing a route: the build refuses names that don't cover every tool's
 * route, or cover one no tool has.
 *
 * With --check it derives the file again from the URLs it keeps and
 * changes nothing, saying what differs (a document whose hash changed, a
 * route named otherwise) and exiting non-zero where anything does. A
 * Google document can't be pinned, so a new revision of one fails the
 * check even where no name changed: derive the file again, and review
 * that no name did. CI doesn't run it, as the documents are large and the
 * vendor's to serve; a person does before a release, or a nightly job.
 * Behind a proxy that HTTPS_PROXY names, run it with NODE_USE_ENV_PROXY=1,
 * as Node's fetch ignores the variable otherwise:
 *
 *   node scripts/connector-operations.ts <connector entry> [<spec URL>...]
 *   node scripts/connector-operations.ts --check <connector entry>
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

import { isRecord } from "@grasp-os/shared/json";
import { parse } from "yaml";
import { z } from "zod";

import { readConnector } from "../apps/connect/build.ts";
import { connectorBuilder } from "../packages/compiler/build-connectors.ts";
import { quoted } from "../packages/compiler/src/connector-imports.ts";
import {
  mirrorToolsOf,
  operationNamesFile,
  operationNamesSchema,
  shapeOf,
} from "../packages/compiler/src/mirror.ts";
import {
  primaryRoute,
  readRoute,
} from "../packages/runtime/src/connector/names.ts";

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { check: { type: "boolean", default: false } },
});
const [entry, ...given] = positionals;
if (entry === undefined || (values.check && given.length > 0)) {
  throw new Error(
    "Usage: node scripts/connector-operations.ts <connector entry> [<spec URL>...], or --check <connector entry>"
  );
}
const file = path.join(path.dirname(entry), operationNamesFile);

if (given.length === 0 && !existsSync(file)) {
  throw new Error(`${file} doesn't exist: name the vendor's spec URLs.`);
}
const kept =
  given.length === 0
    ? operationNamesSchema.parse(JSON.parse(readFileSync(file, "utf-8")))
    : undefined;
const urls = kept === undefined ? given : kept.sources.map(({ url }) => url);

// Read as connect's build reads it, in an isolate that reaches nothing,
// never imported here: its hosts from its manifest, and its tools' routes
// as the build holds what it declares to its manifest (`mirrorToolsOf`).
const { manifest, declared } = await readConnector(
  await connectorBuilder(),
  path.resolve(entry)
);
if (declared === undefined) {
  throw new Error(`${entry} declares no tools: it is on the old kit.`);
}
const { tools, problems } = mirrorToolsOf(declared, manifest);
if (problems.length > 0) {
  const lines = problems.map(
    (problem) =>
      `${"tool" in problem ? problem.tool : quoted(problem.route)}: ${quoted(problem.message)}`
  );
  throw new Error(
    `${entry} declares what its manifest doesn't serve:\n${lines.join("\n")}`
  );
}

/** One operation of a spec: where it is, and the vendor's name for it. */
interface Operation {
  readonly method: string;
  readonly host: string;
  readonly path: string;
  readonly name: string;
}

// Only the operations' methods, paths and IDs are read here, of documents
// far larger than the compiler's reader takes (Graph's is 45 MB, its limit
// 16 MiB) and that it would validate and resolve whole: a small reader of
// its own, for OpenAPI and Google's discovery documents alike.
const openApiSchema = z.object({
  openapi: z.string(),
  servers: z.array(z.object({ url: z.url() })).min(1),
  paths: z.record(z.string(), z.record(z.string(), z.unknown())),
});

const operationIdSchema = z.object({ operationId: z.string() });

/** The keys of an OpenAPI path item that name an operation. */
const openApiMethods: ReadonlySet<string> = new Set([
  "get",
  "put",
  "post",
  "delete",
  "options",
  "head",
  "patch",
  "trace",
]);

/** The operations of an OpenAPI spec, on its first server. */
const openApiOperations = (
  spec: z.infer<typeof openApiSchema>
): Operation[] => {
  const [server] = spec.servers;
  const address = new URL(server?.url ?? "");
  const base = address.pathname.replace(/\/$/u, "");
  return Object.entries(spec.paths).flatMap(([key, item]) =>
    Object.entries(item).flatMap(([method, operation]) => {
      const named = operationIdSchema.safeParse(operation);
      return openApiMethods.has(method) && named.success
        ? [
            {
              method: method.toUpperCase(),
              host: address.host,
              path: `${base}${key}`,
              name: named.data.operationId,
            },
          ]
        : [];
    })
  );
};

interface DiscoveryResource {
  readonly methods?: Readonly<Record<string, unknown>>;
  readonly resources?: Readonly<Record<string, DiscoveryResource>>;
}

const discoveryResourceSchema: z.ZodType<DiscoveryResource> = z.lazy(() =>
  z.object({
    methods: z.record(z.string(), z.unknown()).optional(),
    resources: z.record(z.string(), discoveryResourceSchema).optional(),
  })
);

const discoverySchema = z.object({
  discoveryVersion: z.string(),
  rootUrl: z.url(),
  servicePath: z.string(),
  methods: z.record(z.string(), z.unknown()).optional(),
  resources: z.record(z.string(), discoveryResourceSchema).optional(),
});

const discoveryMethodSchema = z.object({
  id: z.string(),
  httpMethod: z.string(),
  path: z.string(),
  flatPath: z.string().optional(),
  mediaUpload: z
    .object({
      protocols: z.record(z.string(), z.object({ path: z.string() })),
    })
    .optional(),
});

/**
 * The operations of a Google discovery document: each method at its path
 * (its flat path, where its path expands a parameter over segments) under
 * the service's, and at each path it takes an upload at.
 */
const discoveryOperations = (
  document: z.infer<typeof discoverySchema>
): Operation[] => {
  const root = new URL(document.rootUrl);
  const methods: unknown[] = [];
  const pending: DiscoveryResource[] = [document];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    methods.push(...Object.values(next.methods ?? {}));
    pending.push(...Object.values(next.resources ?? {}));
  }
  return methods.flatMap((each) => {
    const method = discoveryMethodSchema.parse(each);
    const paths = [
      `${root.pathname}${document.servicePath}${method.flatPath ?? method.path}`,
      ...Object.values(method.mediaUpload?.protocols ?? {}).map(
        (protocol) => protocol.path
      ),
    ];
    return paths.map((route) => ({
      method: method.httpMethod,
      host: root.host,
      path: route,
      name: method.id,
    }));
  });
};

/** `document` as JSON, each object's keys sorted: the same however served. */
const canonicalOf = (document: unknown): string =>
  JSON.stringify(document, (_key, value: unknown) =>
    isRecord(value)
      ? Object.fromEntries(
          Object.entries(value).toSorted(([a], [b]) => (a < b ? -1 : 1))
        )
      : value
  );

/**
 * The spec at `url` as the vendor serves it: the SHA-256 of its content
 * (`canonicalOf`), and its operations.
 */
const specAt = async (
  url: string
): Promise<{ sha256: string; operations: Operation[] }> => {
  const response = await fetch(url, { redirect: "error" });
  if (!response.ok) {
    throw new Error(`${url} answered ${response.status}.`);
  }
  const document: unknown = parse(await response.text());
  const sha256 = createHash("sha256")
    .update(canonicalOf(document))
    .digest("hex");
  const discovery = discoverySchema.safeParse(document);
  if (discovery.success) {
    return { sha256, operations: discoveryOperations(discovery.data) };
  }
  const openApi = openApiSchema.safeParse(document);
  if (openApi.success) {
    return { sha256, operations: openApiOperations(openApi.data) };
  }
  throw new Error(`${url} is neither OpenAPI nor a Google discovery document.`);
};

/** Each operation's names, by its method, host and path's shape. */
const byRoute = new Map<string, Set<string>>();
const sources: { url: string; sha256: string }[] = [];
for (const url of urls) {
  // oxlint-disable-next-line no-await-in-loop -- one large spec at a time
  const { sha256, operations } = await specAt(url);
  sources.push({ url, sha256 });
  for (const { method, host, path: route, name } of operations) {
    const key = `${method} ${host}${shapeOf(route)}`;
    byRoute.set(key, (byRoute.get(key) ?? new Set()).add(name));
  }
}

const [onlyHost] = manifest.hosts;
const operations: Record<string, string | null> = {};
for (const { name: tool, routes } of tools) {
  const text = primaryRoute(routes);
  const route = text === undefined ? undefined : readRoute(text);
  const host = route?.host ?? onlyHost;
  if (text === undefined || route === undefined || host === undefined) {
    throw new Error(`${tool} declares no route it is named from.`);
  }
  const key = `${route.method} ${host}${shapeOf(`${declared.base ?? ""}${route.path}`)}`;
  const names = [...(byRoute.get(key) ?? [])];
  if (names.length > 1) {
    throw new Error(`The specs name ${text} ${names.join(" and ")}.`);
  }
  operations[text] = names[0] ?? null;
}

const sorted = Object.fromEntries(
  Object.entries(operations).toSorted(([a], [b]) => a.localeCompare(b, "en"))
);
const derived = operationNamesSchema.parse({ sources, operations: sorted });
if (values.check && kept !== undefined) {
  const hashes = new Map(kept.sources.map(({ url, sha256 }) => [url, sha256]));
  const changed = [
    ...sources
      .filter(({ url, sha256 }) => hashes.get(url) !== sha256)
      .map(({ url }) => `${url}: the document's hash changed`),
    ...[
      ...new Set([
        ...Object.keys(kept.operations),
        ...Object.keys(derived.operations),
      ]),
    ]
      .filter((route) => kept.operations[route] !== derived.operations[route])
      .map(
        (route) =>
          `${route}: ${String(kept.operations[route])} -> ${String(derived.operations[route])}`
      ),
  ];
  if (changed.length > 0) {
    process.stderr.write(
      `${file} isn't what the vendor's documents give now: derive it again, and review the difference.\n${changed.join("\n")}\n`
    );
    process.exitCode = 1;
  }
} else {
  writeFileSync(file, `${JSON.stringify(derived, null, 2)}\n`);
  process.stdout.write(
    `${Object.values(sorted).filter((name) => name !== null).length} of ${Object.keys(sorted).length} routes named by the vendor's specs.\n`
  );
}
