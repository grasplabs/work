import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Timely's main address; api.timelyapp.com/mcp serves older connections.
  id: "timely",
  name: "Timely",
  catalog: { category: "Projects and tasks" },
  mcp: { url: "https://api.timely.com/mcp", registration: "dcr" },
});
