/**
 * A built-in serving its vendor's MCP server whose release fixes a
 * setting in the server's address (`mcp.query`), as connect's tests load
 * it: a server that takes a person's key in a header. Its server is a
 * test's own (mcp-address-settings.test.ts).
 */
import { defineConnector } from "@grasp-os/sdk/connector";

/** Where its server is. */
export const sampleAlmanacOrigin = "https://mcp.sample-almanac.test";

/** Its server's address, with its setting. */
export const sampleAlmanacAddress = `${sampleAlmanacOrigin}/mcp?readonly=1`;

export default defineConnector({
  id: "sample-almanac",
  name: "Sample almanac",
  mcp: {
    url: `${sampleAlmanacOrigin}/mcp`,
    query: { readonly: "1" },
    registration: { header: "X-Api-Key" },
  },
});
