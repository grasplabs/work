import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Starting a chat and sending it a message, both changes, spend v0 credits.
  // The tools that read generate nothing.
  id: "v0",
  name: "v0",
  catalog: { category: "Developer tools", tags: ["App builder"] },
  mcp: { url: "https://v0.app/api/mcp", registration: "dcr" },
});
