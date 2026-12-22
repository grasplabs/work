import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "toggl-track",
  name: "Toggl Track",
  catalog: { category: "Projects and tasks" },
  domain: "toggl.com",
  mcp: { url: "https://app.eu.toggl.com/mcp", registration: "dcr" },
});
