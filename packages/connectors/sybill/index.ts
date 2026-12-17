import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "sybill",
  name: "Sybill",
  catalog: { category: "CRM", tags: ["Conversation intelligence"] },
  mcp: { url: "https://mcp.sybill.ai/mcp", registration: "dcr" },
});
