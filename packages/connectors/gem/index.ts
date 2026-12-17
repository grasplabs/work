import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "gem",
  name: "Gem",
  catalog: { category: "HR", tags: ["Recruiting"] },
  mcp: { url: "https://mcp.gem.com/mcp", registration: "dcr" },
});
