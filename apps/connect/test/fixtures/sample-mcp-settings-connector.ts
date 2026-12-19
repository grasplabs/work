/**
 * A built-in serving its vendor's MCP server whose release fixes settings
 * in the server's address (`mcp.query`), as connect's tests load it: a
 * server that signs in with OAuth and registers clients itself. Its
 * settings are declared out of name order. Its server is a test's own
 * (mcp-address-settings.test.ts).
 */
import { defineConnector } from "@grasp-os/sdk/connector";

/** Where its server is. */
export const sampleLedgerOrigin = "https://mcp.sample-ledger.test";

/** Its server's address, its settings in name order. */
export const sampleLedgerAddress = `${sampleLedgerOrigin}/mcp?features=docs,issues&mode=tools&read_only=true`;

export default defineConnector({
  id: "sample-ledger",
  name: "Sample ledger",
  mcp: {
    url: `${sampleLedgerOrigin}/mcp`,
    query: { read_only: "true", mode: "tools", features: "docs,issues" },
    registration: "dcr",
  },
});
