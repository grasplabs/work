import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // The EU data center's server: each of Zoho's data centers has its own, and
  // an entry holds one address. An account in another data center uses its
  // own.
  id: "zoho-crm",
  name: "Zoho CRM",
  catalog: { category: "CRM", region: "EU" },
  domain: "zoho.com",
  mcp: { url: "https://crm.zohomcp.eu/mcp/message", registration: "dcr" },
});
