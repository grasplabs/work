import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Moz calls this server a beta, for account owners only. Needs a Moz Data API
  // plan, whose monthly rows nearly every method uses, by its API docs.
  id: "moz-data",
  name: "Moz Data",
  catalog: { category: "Marketing", tags: ["SEO"] },
  mcp: {
    url: "https://api.moz.com/mcp/v1/data",
    registration: "dcr",
    paid: true,
  },
});
