import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "monday-com",
  name: "monday.com",
  catalog: { category: "Projects and tasks" },
  mcp: { url: "https://mcp.monday.com/mcp", registration: "dcr" },
});
