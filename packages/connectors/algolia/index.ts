import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Each person turns on Productivity MCP in their Algolia dashboard first.
  // It only reads: algolia_call_read_tool runs a fixed list of reads its docs
  // name. Plans meter search requests, and Algolia's pages don't say whether
  // these count.
  id: "algolia",
  name: "Algolia",
  catalog: { category: "Developer tools", tags: ["Search"] },
  mcp: {
    url: "https://mcp.algolia.com/mcp",
    registration: "dcr",
    paid: true,
  },
});
