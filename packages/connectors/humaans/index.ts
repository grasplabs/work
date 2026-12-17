import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "humaans",
  name: "Humaans",
  catalog: { category: "HR", tags: ["HR"] },
  mcp: { url: "https://mcp.humaans.ai/mcp", registration: "dcr" },
});
