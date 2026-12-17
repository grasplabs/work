import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Works for a workspace's Admins and Creators only.
  id: "supademo",
  name: "Supademo",
  catalog: { category: "Marketing", tags: ["Product demos"] },
  mcp: { url: "https://mcp.supademo.com/mcp", registration: "dcr" },
});
