import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Needs a Maze plan with its AI features, by its pricing page.
  id: "maze",
  name: "Maze",
  catalog: { category: "Data and analytics", tags: ["User research"] },
  mcp: { url: "https://connect.maze.co/mcp", registration: "dcr" },
});
