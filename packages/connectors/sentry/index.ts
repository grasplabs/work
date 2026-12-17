import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "sentry",
  name: "Sentry",
  catalog: { category: "Developer tools", tags: ["Error monitoring"] },
  mcp: { url: "https://mcp.sentry.dev/mcp", registration: "dcr" },
});
