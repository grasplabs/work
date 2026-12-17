import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Avoma's Organization and Enterprise plans have it, others with the API add-on.
  id: "avoma",
  name: "Avoma",
  catalog: { category: "Files and documents", tags: ["Meeting notes"] },
  mcp: { url: "https://mcp.avoma.com/mcp", registration: "dcr" },
});
