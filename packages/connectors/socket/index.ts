import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "socket",
  name: "Socket",
  catalog: {
    category: "Developer tools",
    tags: ["Supply chain security"],
  },
  mcp: { url: "https://mcp.socket.dev/", registration: "dcr" },
});
