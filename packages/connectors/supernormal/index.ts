import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "supernormal",
  name: "Supernormal",
  catalog: { category: "Files and documents", tags: ["Meeting notes"] },
  mcp: { url: "https://api.supernormal.com/mcp", registration: "dcr" },
});
