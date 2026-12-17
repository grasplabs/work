import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "buffer",
  name: "Buffer",
  catalog: { category: "Marketing", tags: ["Social media"] },
  mcp: { url: "https://mcp.buffer.com/mcp", registration: "dcr" },
});
