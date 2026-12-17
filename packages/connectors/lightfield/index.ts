import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "lightfield",
  name: "Lightfield",
  domain: "lightfield.com",
  catalog: { category: "CRM", tags: ["CRM"] },
  mcp: { url: "https://mcp.lightfield.app/mcp", registration: "dcr" },
});
