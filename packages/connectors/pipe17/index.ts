import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "pipe17",
  name: "Pipe17",
  catalog: { category: "Commerce", tags: ["Order management"] },
  mcp: { url: "https://mcp.pipe17.com/mcp", registration: "dcr" },
});
