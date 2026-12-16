// The native connectors of this release, generated into dist/ by build.ts:
// each one's manifest, and its MCP server bundled into one ES module. One
// that serves its vendor's own MCP server has no code here: connect calls
// the vendor's server, and runs nothing of the connector's.

declare const connectors: readonly {
  manifest: unknown;
  code?: string;
  /** Full SHA-256 of the compiled module for an audited, retained built-in. */
  retainedHash?: string;
}[];
export default connectors;
export declare const httpRunner: { code: string; hash: string };
