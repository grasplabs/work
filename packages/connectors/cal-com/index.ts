import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "cal-com",
  name: "Cal.com",
  catalog: { category: "Email and calendar", tags: ["Scheduling"] },
  mcp: { url: "https://mcp.cal.com/mcp", registration: "dcr" },
});
