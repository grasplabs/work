import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Every call counts toward the plan's API calls, and paid plans charge for
  // more than they include (its plans page).
  id: "context7",
  name: "Context7",
  catalog: { category: "Developer tools", tags: ["Documentation"] },
  mcp: {
    url: "https://mcp.context7.com/mcp/oauth",
    registration: "dcr",
    paid: true,
  },
});
