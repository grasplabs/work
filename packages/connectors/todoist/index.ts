import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "todoist",
  name: "Todoist",
  domain: "todoist.com",
  catalog: { category: "Projects and tasks", tags: ["Task management"] },
  mcp: { url: "https://ai.todoist.net/mcp", registration: "dcr" },
});
