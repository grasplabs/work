/**
 * The `connector` target (src/connector.ts) as it runs in Node: for
 * connect's build, which builds the release's connectors with it, and for
 * the bundler's build (build-bundler.ts), which carries
 * the SDK modules it builds connectors with in core.
 */
import { build, defaultClientConditions } from "vite-plus";
import type { Rolldown } from "vite-plus";

import { sdkEntries } from "./src/connector-imports.ts";
import { buildConnector } from "./src/connector.ts";
import type {
  ConnectorBuild,
  ConnectorFiles,
  SdkModules,
} from "./src/connector.ts";
import { esbuildInNode } from "./src/esbuild-node.ts";

const root = import.meta.dirname;

/** The build's input of each of the SDK's entries, by the module it re-exports. */
const inputOf = (entry: string): string => `\0connector-sdk:${entry}`;

/**
 * The condition a connector is built for its isolate under: the runtime's
 * modules that only connect and its build need there take an isolate's
 * form under it (the runtime's `#connector-manifest`).
 */
export const isolateCondition = "connector-isolate";

/** Part of the path of each of Zod's modules. */
const zodModule = /[\\/]node_modules[\\/]zod[\\/]/u;

/** The SDK and Grasp's GET runner both use the lightweight isolate build. */
export const checkIsolateModules = (
  chunks: readonly Rolldown.OutputChunk[]
): void => {
  if (
    chunks.some(({ modules }) =>
      Object.keys(modules).some((id) => zodModule.test(id))
    )
  ) {
    throw new Error(
      "The connector SDK would load Zod in a connector's isolate"
    );
  }
};

/**
 * The SDK's entries a connector imports (`sdkEntries`), built together for
 * its isolate: a module of each entry, and one of what they share, so
 * `ToolError` is one class whichever entry throws it, and a connector
 * carries only the modules of the entries it imports. None may load Zod:
 * an isolate evaluates its whole module each time it loads, once per call,
 * and Zod with the schemas made with it took most of a call's time.
 */
export const buildConnectorSdk = async (): Promise<SdkModules> => {
  const inputs = new Map(sdkEntries.map((entry) => [inputOf(entry), entry]));
  const result = await build({
    configFile: false,
    root,
    logLevel: "warn",
    mode: "production",
    plugins: [
      {
        name: "connector-sdk",
        resolveId: (id) => (inputs.has(id) ? id : null),
        load: (id) => {
          const entry = inputs.get(id);
          return entry === undefined
            ? null
            : `export * from ${JSON.stringify(entry)};`;
        },
      },
    ],
    resolve: { conditions: [...defaultClientConditions, isolateCondition] },
    build: {
      write: false,
      minify: true,
      target: "es2022",
      modulePreload: false,
      copyPublicDir: false,
      rolldownOptions: {
        input: [...inputs.keys()],
        preserveEntrySignatures: "strict",
        // The runtime's own modules, which an isolate refuses anyway: it
        // gets no env and no bindings to import.
        external: [/^cloudflare:/u],
        output: {
          format: "es",
          entryFileNames: "entry-[hash].js",
          chunkFileNames: "shared-[hash].js",
        },
      },
    },
  });
  const chunks: Rolldown.OutputChunk[] = [result]
    .flat()
    .flatMap((output) => ("output" in output ? output.output : []))
    .filter((file) => file.type === "chunk");
  checkIsolateModules(chunks);
  const entries = Object.fromEntries(
    chunks.flatMap(({ facadeModuleId, fileName }) => {
      const entry =
        facadeModuleId === null ? undefined : inputs.get(facadeModuleId);
      return entry === undefined ? [] : [[entry, fileName]];
    })
  );
  const missing = sdkEntries.filter((entry) => !Object.hasOwn(entries, entry));
  if (missing.length > 0) {
    throw new Error(`${missing.join(", ")} didn't build into a module`);
  }
  return {
    entries,
    files: Object.fromEntries(
      chunks.map(({ fileName, code }) => [fileName, code])
    ),
  };
};

/**
 * The `connector` target in Node, with the SDK's modules built once for
 * every connector it builds.
 */
export const connectorBuilder = async (): Promise<
  (files: ConnectorFiles) => Promise<ConnectorBuild>
> => {
  const sdkModules = await buildConnectorSdk();
  return async (files) =>
    await buildConnector(files, sdkModules, esbuildInNode);
};
