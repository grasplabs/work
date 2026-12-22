import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "aircall",
  name: "Aircall",
  catalog: { category: "Chat" },
  mcp: { url: "https://mcp.aircall.io/mcp", registration: "dcr" },
});
