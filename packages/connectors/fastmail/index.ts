import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "fastmail",
  name: "Fastmail",
  catalog: { category: "Email and calendar", tags: ["Email", "Calendar"] },
  mcp: { url: "https://api.fastmail.com/mcp", registration: "dcr" },
});
