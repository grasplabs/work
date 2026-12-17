import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // GitLab.com. An owner of the top-level group allows access to the MCP
  // server first. Only writes cost: pipelines use compute minutes, and GitLab
  // Duo sessions use GitLab credits.
  id: "gitlab",
  name: "GitLab",
  catalog: {
    category: "Developer tools",
    tags: ["Source control", "Issue tracking"],
  },
  mcp: { url: "https://gitlab.com/api/v4/mcp", registration: "dcr" },
});
