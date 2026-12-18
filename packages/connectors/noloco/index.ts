import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Needs a plan with API access. Three tools spend the team's AI credits
  // (sections, manage_canvas, edit_workflow), by Noloco's MCP page, and all
  // three change the app.
  id: "noloco",
  name: "Noloco",
  catalog: { category: "Projects and tasks", tags: ["App builder"] },
  mcp: { url: "https://api.core.noloco.io/mcp", registration: "dcr" },
});
