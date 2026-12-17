import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "unthread",
  name: "Unthread",
  catalog: { category: "Support", tags: ["Help desk"] },
  mcp: { url: "https://app.unthread.io/api/mcp", registration: "dcr" },
});
