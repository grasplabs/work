import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // The EU data center's server: each of Zoho's data centers has its own, and
  // an entry holds one address. An account in another data center uses its
  // own.
  id: "zoho-projects",
  name: "Zoho Projects",
  catalog: { category: "Projects and tasks", region: "EU" },
  domain: "zoho.com",
  mcp: { url: "https://projects.zohomcp.eu/mcp/message", registration: "dcr" },
});
