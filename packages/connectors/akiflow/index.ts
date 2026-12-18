import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Every paid plan has it, and the free trial.
  id: "akiflow",
  name: "Akiflow",
  catalog: {
    category: "Projects and tasks",
    tags: ["Calendar", "Task management"],
  },
  mcp: { url: "https://mcp.akiflow.com/mcp", registration: "dcr" },
});
