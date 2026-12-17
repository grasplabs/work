import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "amie",
  name: "Amie",
  catalog: {
    category: "Email and calendar",
    tags: ["Calendar", "Meeting notes"],
  },
  mcp: { url: "https://mcp.amie.so/", registration: "dcr" },
});
