import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "readwise",
  name: "Readwise",
  catalog: { category: "Files and documents", tags: ["Reading"] },
  mcp: { url: "https://mcp2.readwise.io/mcp", registration: "dcr" },
});
