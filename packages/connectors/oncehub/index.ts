import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "oncehub",
  name: "OnceHub",
  catalog: { category: "Email and calendar", tags: ["Scheduling"] },
  mcp: { url: "https://my-mcp.oncehub.com/", registration: "dcr" },
});
