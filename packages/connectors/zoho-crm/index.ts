import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "zoho-crm",
  name: "Zoho CRM",
  catalog: { category: "CRM" },
  domain: "zoho.com",
  mcp: { url: "https://crm.zohomcp.com/mcp/message", registration: "dcr" },
});
