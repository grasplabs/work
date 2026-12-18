import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Databox's help centre: every request draws from the account's shared pool
  // of AI credits.
  id: "databox",
  name: "Databox",
  catalog: { category: "Data and analytics", tags: ["Dashboards"] },
  mcp: {
    url: "https://mcp.databox.com/mcp",
    registration: "dcr",
    paid: true,
  },
});
