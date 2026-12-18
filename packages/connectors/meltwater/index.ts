import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Needs a Meltwater MCP package in the subscription. API packages meter
  // documents and searches (its usage limits page), which doesn't say whether
  // the server's calls count.
  id: "meltwater",
  name: "Meltwater",
  catalog: { category: "Marketing", tags: ["Media monitoring"] },
  mcp: {
    url: "https://api.meltwater.com/v2/mcp",
    registration: "dcr",
    paid: true,
  },
});
