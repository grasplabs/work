import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "aweber",
  name: "AWeber",
  catalog: { category: "Marketing", tags: ["Email marketing"] },
  mcp: { url: "https://mcp.aweber.com/mcp", registration: "dcr" },
});
