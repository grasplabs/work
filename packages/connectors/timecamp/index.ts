import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "timecamp",
  name: "TimeCamp",
  catalog: { category: "Projects and tasks", tags: ["Time tracking"] },
  mcp: { url: "https://mcp.timecamp.com/mcp", registration: "dcr" },
});
