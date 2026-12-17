import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "uptimerobot",
  name: "UptimeRobot",
  catalog: { category: "Developer tools", tags: ["Uptime monitoring"] },
  mcp: { url: "https://mcp.uptimerobot.com/mcp", registration: "dcr" },
});
