import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "zoho-projects",
  name: "Zoho Projects",
  catalog: { category: "Projects and tasks" },
  domain: "zoho.com",
  mcp: { url: "https://projects.zohomcp.eu/mcp/message", registration: "dcr" },
});
