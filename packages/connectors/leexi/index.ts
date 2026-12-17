import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "leexi",
  name: "Leexi",
  catalog: { category: "Files and documents", tags: ["Meeting notes"] },
  mcp: { url: "https://api.leexi.ai/mcp", registration: "dcr" },
});
