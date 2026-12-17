import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "harvest",
  name: "Harvest",
  catalog: { category: "Projects and tasks", tags: ["Time tracking"] },
  mcp: { url: "https://api.harvestapp.com/mcp", registration: "dcr" },
});
