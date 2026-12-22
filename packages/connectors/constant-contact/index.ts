import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "constant-contact",
  name: "Constant Contact",
  catalog: { category: "Marketing" },
  mcp: {
    url: "https://mcp.apps.constantcontact.com/cc_public_api/mcp",
    registration: "dcr",
  },
});
