/**
 * A built-in serving its vendor's MCP server of which one tool costs
 * money, as connect's tests load it (`mcp.paid` by name): its server is a
 * test's own (paid-tools.test.ts).
 */
import { defineConnector } from "@grasp-os/sdk/connector";

/** Where its server is. */
export const sampleOutreachOrigin = "https://mcp.sample-outreach.test";

export default defineConnector({
  name: "sample-outreach",
  title: "Sample outreach",
  mcp: {
    url: `${sampleOutreachOrigin}/mcp`,
    registration: { header: "X-Api-Key" },
    paid: ["find_phone"],
  },
});
