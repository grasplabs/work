import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Its tools that change something (beta) stay off until a Spendesk admin or
  // account owner turns them on for the connection.
  id: "spendesk",
  name: "Spendesk",
  catalog: { category: "Finance and accounting", tags: ["Expenses"] },
  mcp: { url: "https://public-api.spendesk.com/v1/mcp", registration: "dcr" },
});
