import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // An account admin turns MCP on first, and picks which tools it serves:
  // only reads by default. Only starting a brand review, which an admin adds,
  // is metered: its checks come from an allowance.
  id: "frontify",
  name: "Frontify",
  domain: "frontify.com",
  catalog: { category: "Design and media", tags: ["Brand assets"] },
  mcp: {
    url: "https://mcp.frontify-integrations.com/mcp",
    registration: "dcr",
  },
});
