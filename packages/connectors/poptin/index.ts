import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Its email tools need email turned on for the account. Its guide names no
  // charge for a tool.
  id: "poptin",
  domain: "poptin.com",
  name: "Poptin",
  catalog: { category: "Marketing", tags: ["Popups", "Email marketing"] },
  mcp: { url: "https://mcp.popt.in/mcp", registration: "dcr" },
});
