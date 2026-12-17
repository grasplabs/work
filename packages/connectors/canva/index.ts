import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // The client is a Canva integration's with Canva MCP turned on.
  id: "canva",
  name: "Canva",
  catalog: { category: "Design and media", tags: ["Design"] },
  mcp: {
    url: "https://api.canva.com/connect/v1/mcp",
    registration: "client",
  },
});
