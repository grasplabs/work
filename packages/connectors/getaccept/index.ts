import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "getaccept",
  name: "GetAccept",
  catalog: {
    category: "Signing",
    tags: ["Digital sales rooms", "E-signature"],
  },
  mcp: { url: "https://mcp.getaccept.com/mcp", registration: "dcr" },
});
