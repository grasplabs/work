import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "vimcal",
  name: "Vimcal",
  catalog: {
    category: "Email and calendar",
    tags: ["Calendar", "Scheduling"],
  },
  mcp: { url: "https://mcp.vimcal.com/mcp", registration: "dcr" },
});
