/**
 * A built-in serving its vendor's MCP server whose every tool costs money,
 * as connect's tests load it (`mcp.paid: true`): its server is a test's own
 * (paid-tools.test.ts).
 */
import { defineConnector } from "@grasp-os/sdk/connector";

/** Where its server is. */
export const sampleLookupOrigin = "https://mcp.sample-lookup.test";

export default defineConnector({
  name: "sample-lookup",
  title: "Sample lookup",
  mcp: {
    url: `${sampleLookupOrigin}/mcp`,
    registration: { header: "X-Api-Key" },
    paid: true,
  },
});
