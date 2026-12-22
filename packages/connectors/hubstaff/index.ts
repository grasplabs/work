import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "hubstaff",
  name: "Hubstaff",
  catalog: { category: "Projects and tasks" },
  mcp: { url: "https://mcp.hubstaff.com/", registration: "dcr" },
});
