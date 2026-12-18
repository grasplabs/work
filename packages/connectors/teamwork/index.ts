import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Teamwork.com sells AI credits and its pages don't say which of this
  // server's tools use them, or name the tools, so each one asks first.
  id: "teamwork",
  name: "Teamwork.com",
  catalog: {
    category: "Projects and tasks",
    tags: ["Project management"],
  },
  mcp: {
    url: "https://mcp.ai.teamwork.com/",
    registration: "dcr",
    paid: true,
  },
});
