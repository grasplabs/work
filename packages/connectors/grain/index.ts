import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "grain",
  name: "Grain",
  catalog: { category: "Files and documents", tags: ["Meeting notes"] },
  mcp: { url: "https://api.grain.com/_/mcp", registration: "dcr" },
});
