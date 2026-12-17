import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "process-street",
  name: "Process Street",
  catalog: {
    category: "Projects and tasks",
    tags: ["Process management"],
  },
  mcp: { url: "https://mcp.process.st/", registration: "dcr" },
});
