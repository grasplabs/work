import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // The free plan only reads, Lite also edits, and Pro and Enterprise also
  // schedule and send. Its plans hold AI credits (its pricing page), and its
  // MCP page doesn't say whether calls use them.
  id: "beehiiv",
  name: "beehiiv",
  catalog: { category: "Marketing", tags: ["Newsletters"] },
  mcp: {
    url: "https://mcp.beehiiv.com/mcp",
    registration: "dcr",
    paid: true,
  },
});
