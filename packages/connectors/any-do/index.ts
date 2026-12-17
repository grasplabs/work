import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "any-do",
  name: "Any.do",
  catalog: { category: "Projects and tasks", tags: ["Task management"] },
  mcp: { url: "https://mcp.any.do/mcp", registration: "dcr" },
});
