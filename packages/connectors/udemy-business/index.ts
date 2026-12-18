import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Needs the Enterprise plan with the AI Connectors add-on.
  id: "udemy-business",
  name: "Udemy Business",
  catalog: { category: "Files and documents", tags: ["Training"] },
  mcp: { url: "https://api.udemy.com/mcp", registration: "dcr" },
});
