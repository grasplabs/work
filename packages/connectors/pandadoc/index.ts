import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // The server of accounts on app.pandadoc.com. Those on app.pandadoc.eu
  // have their own, mcp.pandadoc.eu, and an entry holds one address.
  id: "pandadoc",
  name: "PandaDoc",
  catalog: {
    category: "Signing",
    tags: ["Documents", "E-signature"],
    region: "US",
  },
  mcp: { url: "https://mcp.pandadoc.com/v1/mcp", registration: "dcr" },
});
