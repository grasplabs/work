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
 * (JSON or YAML) and Google's discovery documents. The file keeps their
 * URLs, so a run without any reads the same ones again. Run it again after
 * adding a tool or changing a route: the build refuses names that don't
 * cover every tool's route, or cover one no tool has.
 *
 *   node scripts/connector-operations.ts <connector entry> [<spec URL>...]
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { parse } from "yaml";
import { z } from "zod";

import {
  primaryRoute,
  readRoute,
} from "../packages/compiler/src/tool-names.ts";

const [entry, ...given] = process.argv.slice(2);
if (entry === undefined) {
  throw new Error(
    "Usage: node scripts/connector-operations.ts <connector entry> [<spec URL>...]"
  );
}
const file = path.join(path.dirname(entry), "operations.json");

const namesSchema = z.object({ sources: z.array(z.url()).min(1) });

if (given.length === 0 && !existsSync(file)) {
  throw new Error(`${file} doesn't exist: name the vendor's spec URLs.`);
}
const sources =
  given.length > 0
    ? given
    : namesSchema.parse(JSON.parse(readFileSync(file, "utf-8"))).sources;

const connectorSchema = z.object({
  default: z.object({
    declaration: z.object({
      hosts: z.array(z.string()),
      base: z.string().optional(),
      tools: z.record(z.string(), z.object({ routes: z.array(z.string()) })),
    }),
  }),
});

const { declaration } = connectorSchema.parse(
  await import(pathToFileURL(path.resolve(entry)).href)
).default;

/** One operation of a spec: where it is, and the vendor's name for it. */
interface Operation {
  readonly method: string;
  readonly host: string;
  readonly path: string;
  readonly name: string;
}

/** A path's shape: its parameters' names left out, as the vendor's differ. */
const shapeOf = (route: string): string =>
  route.replaceAll(/\{[^{}]*\}/gu, "{}");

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

/** The operations of the spec at `url`, as the vendor serves it. */
const operationsAt = async (url: string): Promise<Operation[]> => {
  const response = await fetch(url, { redirect: "error" });
  if (!response.ok) {
    throw new Error(`${url} answered ${response.status}.`);
  }
  const document: unknown = parse(await response.text());
  const discovery = discoverySchema.safeParse(document);
  if (discovery.success) {
    return discoveryOperations(discovery.data);
  }
  const openApi = openApiSchema.safeParse(document);
  if (openApi.success) {
    return openApiOperations(openApi.data);
  }
  throw new Error(`${url} is neither OpenAPI nor a Google discovery document.`);
};

/** Each operation's names, by its method, host and path's shape. */
const byRoute = new Map<string, Set<string>>();
for (const url of sources) {
  // oxlint-disable-next-line no-await-in-loop -- one large spec at a time
  for (const { method, host, path: route, name } of await operationsAt(url)) {
    const key = `${method} ${host}${shapeOf(route)}`;
    byRoute.set(key, (byRoute.get(key) ?? new Set()).add(name));
  }
}

const [onlyHost] = declaration.hosts;
const operations: Record<string, string | null> = {};
for (const [tool, { routes }] of Object.entries(declaration.tools)) {
  const text = primaryRoute(routes);
  const route = text === undefined ? undefined : readRoute(text);
  const host = route?.host ?? onlyHost;
  if (text === undefined || route === undefined || host === undefined) {
    throw new Error(`${tool} declares no route it is named from.`);
  }
  const key = `${route.method} ${host}${shapeOf(`${declaration.base ?? ""}${route.path}`)}`;
  const names = [...(byRoute.get(key) ?? [])];
  if (names.length > 1) {
    throw new Error(`The specs name ${text} ${names.join(" and ")}.`);
  }
  operations[text] = names[0] ?? null;
}

const sorted = Object.fromEntries(
  Object.entries(operations).toSorted(([a], [b]) => a.localeCompare(b, "en"))
);
writeFileSync(
  file,
  `${JSON.stringify({ sources, operations: sorted }, null, 2)}\n`
);
process.stdout.write(
  `${Object.values(sorted).filter((name) => name !== null).length} of ${Object.keys(sorted).length} routes named by the vendor's specs.\n`
);
