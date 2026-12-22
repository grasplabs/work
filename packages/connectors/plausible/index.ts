import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "plausible",
  name: "Plausible",
  catalog: { category: "Data and analytics" },
  mcp: { url: "https://plausible.io/mcp", registration: "dcr" },
});
