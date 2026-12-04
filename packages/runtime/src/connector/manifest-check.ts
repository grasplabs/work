import { connectorManifestSchema } from "./manifest.ts";
import type { ConnectorManifest } from "./manifest.ts";

/**
 * A connector's manifest, built and checked now: throws if it isn't valid.
 * In a connector's isolate this is manifest-check.isolate.ts instead.
 */
export const checkedManifest = (
  build: () => unknown
): (() => ConnectorManifest) => {
  const manifest = connectorManifestSchema.parse(build());
  return () => manifest;
};

/**
 * A part of a connector's manifest (a tool), built now, so that what is
 * wrong with it throws where the connector is defined. In a connector's
 * isolate it is built when first read instead.
 */
export const builtOnce = <Value>(build: () => Value): (() => Value) => {
  const value = build();
  return () => value;
};
