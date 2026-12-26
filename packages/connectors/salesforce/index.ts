import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Every call spends the company's Salesforce API quota. The client is an
  // External Client App each company creates: Salesforce supports no
  // dynamic client registration for its hosted MCP servers, though its
  // metadata names a registration endpoint. The sign-in is pinned to
  // Salesforce's default login host, the one this address's metadata names.
  // So this entry serves production orgs that sign in there. An org that
  // allows sign-in only through its own domain, and a sandbox, cannot use
  // it: Salesforce serves those at other addresses, with other sign-ins.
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
