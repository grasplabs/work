import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "typefully",
  name: "Typefully",
  catalog: { category: "Marketing", tags: ["Social media"] },
  mcp: { url: "https://mcp.typefully.com/mcp", registration: "dcr" },
});
