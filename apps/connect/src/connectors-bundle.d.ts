// The native connectors of this release, generated into dist/ by build.ts:
// each one's manifest, and its MCP server bundled into one ES module; and
// the vendor a replay of a client's draft runs against
// (src/recorded-vendor-isolate.ts), bundled into one ES module too.

declare const connectors: readonly { manifest: unknown; code: string }[];
export default connectors;

export declare const recordedVendor: string;
