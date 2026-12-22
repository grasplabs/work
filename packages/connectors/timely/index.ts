import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "timely",
  name: "Timely",
  catalog: { category: "Projects and tasks" },
  mcp: { url: "https://api.timelyapp.com/mcp", registration: "dcr" },
});
