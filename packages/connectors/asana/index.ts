import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Grasp's app there is an MCP app, which needs no scopes: it reaches what the
  // person can in Asana. Which workspaces may use it is set where it is
  // registered, and a workspace's admin can block it.
  id: "asana",
  name: "Asana",
  catalog: {
    category: "Projects and tasks",
    tags: ["Project management", "Task management"],
  },
  mcp: {
    url: "https://mcp.asana.com/v2/mcp",
    registration: "grasp",
    oauth: {
      issuer: "https://app.asana.com",
      authorizationEndpoint: "https://app.asana.com/-/oauth_authorize",
      tokenEndpoint: "https://app.asana.com/-/oauth_token",
      revocationEndpoint: "https://app.asana.com/-/oauth_revoke",
    },
  },
});
