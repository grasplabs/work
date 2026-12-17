import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "jam",
  name: "Jam",
  catalog: { category: "Developer tools", tags: ["Bug reporting"] },
  mcp: { url: "https://mcp.jam.dev/mcp", registration: "dcr" },
});
