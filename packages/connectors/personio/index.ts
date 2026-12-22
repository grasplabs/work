import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "personio",
  name: "Personio",
  catalog: { category: "HR" },
  mcp: { url: "https://app.personio.com/mcp", registration: "dcr" },
});
