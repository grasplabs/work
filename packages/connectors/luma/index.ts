import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "luma",
  name: "Luma",
  catalog: { category: "Other" },
  mcp: { url: "https://mcp.luma.com/", registration: "dcr" },
});
