import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "savvycal",
  name: "SavvyCal",
  catalog: { category: "Email and calendar", tags: ["Scheduling"] },
  mcp: { url: "https://savvycal.com/mcp", registration: "dcr" },
});
