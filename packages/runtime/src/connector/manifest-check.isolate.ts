import type { ConnectorManifest } from "./manifest.ts";

/**
 * A connector's manifest, as its isolate has it: unchecked, and built only
 * when something reads it. Connect's build bundles a connector for its
 * isolate under the `connector-isolate` condition, which puts this in place
 * of manifest-check.ts. The build asks this very module's isolate for the
 * manifest (`manifestMethod`) and checks the answer itself, and connect
 * decides only by that copy, never by what an isolate holds. What
 * `defineConnector` throws for a tool that breaks the contract, it throws
 * here as the manifest is built, and the build fails with it. The isolate
 * answers MCP requests: checking again, or building every tool's part of
 * the manifest, would evaluate the manifest's schemas and each tool's JSON
 * Schemas at each load of each call's isolate, which reads only the tool
 * it calls.
 */
export const checkedManifest = (
  build: () => unknown
): (() => ConnectorManifest) => {
  let manifest: ConnectorManifest | undefined;
  // SAFETY: checked by connect's build, which bundled this module (above).
  // Unparsed here, so without the schema's defaults.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  return () => (manifest ??= build() as ConnectorManifest);
};

/**
 * A part of a connector's manifest (a tool), built when first read: the
 * isolate's call reads only the tool it calls (above).
 */
export const builtOnce = <Value>(build: () => Value): (() => Value) => {
  let value: { built: Value } | undefined;
  return () => (value ??= { built: build() }).built;
};
