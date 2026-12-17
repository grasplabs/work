import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "shortcut",
  name: "Shortcut",
  catalog: { category: "Projects and tasks", tags: ["Issue tracking"] },
  mcp: { url: "https://mcp.shortcut.com/mcp", registration: "dcr" },
});
