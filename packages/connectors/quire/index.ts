import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "quire",
  name: "Quire",
  catalog: { category: "Projects and tasks", tags: ["Task management"] },
  mcp: { url: "https://mcp.quire.app/mcp", registration: "dcr" },
});
