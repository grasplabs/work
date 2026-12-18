import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "basecamp",
  name: "Basecamp",
  catalog: {
    category: "Projects and tasks",
    tags: ["Project management"],
  },
  mcp: { url: "https://mcp.basecamp.com/mcp", registration: "dcr" },
});
