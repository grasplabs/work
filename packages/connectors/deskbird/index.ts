import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "deskbird",
  name: "deskbird",
  catalog: { category: "Other" },
  mcp: { url: "https://connect.deskbird.com/mcp", registration: "dcr" },
});
