import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "morgen",
  name: "Morgen",
  catalog: {
    category: "Email and calendar",
    tags: ["Calendar", "Task management"],
  },
  mcp: { url: "https://mcp.morgen.so/mcp", registration: "dcr" },
});
