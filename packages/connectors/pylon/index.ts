import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // For Pylon's US workspaces: its EU ones have a server of their own.
  id: "pylon",
  name: "Pylon",
  catalog: { category: "Support", tags: ["Help desk"], region: "US" },
  mcp: { url: "https://mcp.usepylon.com/", registration: "dcr" },
});
