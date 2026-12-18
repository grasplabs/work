import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "linear",
  name: "Linear",
  catalog: { category: "Projects and tasks", tags: ["Issue tracking"] },
  mcp: { url: "https://mcp.linear.app/mcp", registration: "dcr" },
});
