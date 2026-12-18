import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Stats and posts spend the workspace's MCP credits. Those named are the reads
  // its tools page marks as free.
  id: "sociality-io",
  name: "Sociality.io",
  catalog: { category: "Marketing", tags: ["Social media"] },
  mcp: {
    url: "https://api.sociality.io/mcp",
    registration: "dcr",
    paid: { except: ["social_accounts_list", "social_competitors_list"] },
  },
});
