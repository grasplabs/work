import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "everhour",
  name: "Everhour",
  catalog: { category: "Projects and tasks", tags: ["Time tracking"] },
  mcp: { url: "https://api.everhour.com/mcp", registration: "dcr" },
});
