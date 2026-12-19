import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Every call spends the company's Salesforce API quota. The client is an
  // External Client App each company creates: Salesforce supports no
  // dynamic client registration for its hosted MCP servers, though its
  // metadata names a registration endpoint. At this address every
  // company's sign-in is Salesforce's own login host, as the server's
  // metadata names it; an org that blocks that host is served at an
  // address of its own, which this entry is not.
  id: "salesforce",
  name: "Salesforce",
  catalog: { category: "CRM", tags: ["CRM"] },
  mcp: {
    url: "https://api.salesforce.com/platform/mcp/v1/platform/sobject-reads",
    registration: "client",
    paid: true,
    oauth: {
      issuer: "https://login.salesforce.com",
      authorizationEndpoint:
        "https://login.salesforce.com/services/oauth2/authorize",
      tokenEndpoint: "https://login.salesforce.com/services/oauth2/token",
      revocationEndpoint: "https://login.salesforce.com/services/oauth2/revoke",
    },
  },
});
