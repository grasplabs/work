import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "softr",
  name: "Softr",
  catalog: { category: "Projects and tasks" },
  mcp: { url: "https://mcp.softr.io/mcp", registration: "dcr" },
});
