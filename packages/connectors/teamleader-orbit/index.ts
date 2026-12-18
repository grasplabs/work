import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // A Teamleader Orbit admin first gives the person's role the MCP read
  // right, and MCP write for changes.
  id: "teamleader-orbit",
  name: "Teamleader Orbit",
  catalog: {
    category: "Projects and tasks",
    tags: ["Project management", "Time tracking"],
  },
  mcp: { url: "https://api.orbit.teamleader.eu/mcp", registration: "dcr" },
});
