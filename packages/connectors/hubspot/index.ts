import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Grasp's app there is an MCP connector, which names no scopes: each person
  // picks what it may do as they sign in, within their own permissions in
  // HubSpot. HubSpot's metadata names no revocation endpoint.
  id: "hubspot",
  name: "HubSpot",
  catalog: { category: "CRM", tags: ["CRM"] },
  mcp: {
    url: "https://mcp.hubspot.com/",
    registration: "grasp",
    oauth: {
      issuer: "https://mcp.hubspot.com",
      authorizationEndpoint: "https://mcp.hubspot.com/oauth/authorize/user",
      tokenEndpoint: "https://mcp.hubspot.com/oauth/v3/token",
    },
  },
});
