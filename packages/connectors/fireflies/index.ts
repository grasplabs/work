import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "fireflies",
  name: "Fireflies",
  catalog: { category: "Files and documents", tags: ["Meeting notes"] },
  mcp: { url: "https://api.fireflies.ai/mcp", registration: "dcr" },
});
