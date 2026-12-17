import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "calendly",
  name: "Calendly",
  catalog: { category: "Email and calendar", tags: ["Scheduling"] },
  mcp: { url: "https://mcp.calendly.com/", registration: "dcr" },
});
