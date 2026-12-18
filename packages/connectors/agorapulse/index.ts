import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Comes with every current plan, not with the legacy ones.
  id: "agorapulse",
  name: "Agorapulse",
  catalog: { category: "Marketing", tags: ["Social media"] },
  mcp: { url: "https://mcp.agorapulse.com/mcp", registration: "dcr" },
});
