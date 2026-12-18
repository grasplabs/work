/**
 * A built-in serving its vendor's MCP server whose every tool but one costs
 * money, as connect's tests load it (`mcp.paid`'s `except`): its server is
 * a test's own (paid-tools.test.ts).
 */
import { defineConnector } from "@grasp-os/sdk/connector";

/** Where its server is. */
export const sampleOutreachOrigin = "https://mcp.sample-outreach.test";

export default defineConnector({
  id: "sample-outreach",
  name: "Sample outreach",
  mcp: {
    url: `${sampleOutreachOrigin}/mcp`,
    registration: { header: "X-Api-Key" },
    paid: { except: ["list_campaigns"] },
  },
});
