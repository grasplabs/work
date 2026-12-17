import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Every call spends the company's Salesforce API quota.
  id: "salesforce",
  name: "Salesforce",
  catalog: { category: "CRM", tags: ["CRM"] },
  mcp: {
    url: "https://api.salesforce.com/platform/mcp/v1/platform/sobject-reads",
    registration: "client",
    paid: true,
  },
});
