import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "noota",
  name: "Noota",
  catalog: { category: "Files and documents", tags: ["Meeting notes"] },
  mcp: { url: "https://mcp.noota.io/mcp", registration: "dcr" },
});
