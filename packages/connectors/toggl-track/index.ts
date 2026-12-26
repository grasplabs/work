import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // The server of EU organizations. US organizations have their own,
  // app.toggl.com/mcp, and an entry holds one address: an organization in
  // the other region uses its own.
  id: "toggl-track",
  name: "Toggl Track",
  catalog: { category: "Projects and tasks", region: "EU" },
  mcp: { url: "https://app.eu.toggl.com/mcp", registration: "dcr" },
});
