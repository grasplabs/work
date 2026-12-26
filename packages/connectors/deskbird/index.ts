import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // It only reads. Companies hosted in deskbird's US environment have their
  // own server, connect.us.deskbird.com/mcp, and an entry holds one address.
  id: "deskbird",
  name: "deskbird",
  catalog: { category: "Other", region: "EU" },
  mcp: { url: "https://connect.deskbird.com/mcp", registration: "dcr" },
});
