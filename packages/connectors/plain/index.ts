import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "plain",
  name: "Plain",
  catalog: { category: "Support", tags: ["Help desk"] },
  mcp: { url: "https://mcp.plain.com/mcp", registration: "dcr" },
});
