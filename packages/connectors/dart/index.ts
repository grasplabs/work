import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "dart",
  name: "Dart",
  catalog: { category: "Projects and tasks", tags: ["Task management"] },
  mcp: { url: "https://mcp.dartai.com/mcp", registration: "dcr" },
});
