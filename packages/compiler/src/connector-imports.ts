// What a connector imports besides its own files: the SDK's connector
// entries, and nothing else (GRA-1374). Apart from the `connector` target
// (connector.ts) so core can name them for a connector's type check
// (connector-check.ts) without the bundler.

/** What a connector is written with. */
export const sdkConnector = "@grasp-os/sdk/connector";

/**
 * The readers of standard formats a connector may import too (HTML, XML,
 * zip): an entry of its own, so only a connector that imports it carries
 * their parsers.
 */
export const sdkFormats = "@grasp-os/sdk/connector/formats";

/** What a connector imports, besides its own files. */
export const sdkEntries: readonly string[] = [sdkConnector, sdkFormats];

/** Why `importer`, a connector's file, may not import `source`. */
export const importRefusalOf = (importer: string, source: string): string =>
  `${importer} imports "${source}": a connector imports ${sdkEntries.join(" or ")} and its own files, nothing else.`;
