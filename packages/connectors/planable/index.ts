import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "planable",
  name: "Planable",
  catalog: { category: "Marketing", tags: ["Social media"] },
  mcp: { url: "https://mcp.planable.io/mcp", registration: "dcr" },
});
