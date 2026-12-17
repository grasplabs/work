import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Needs the Premium or Enterprise plan.
  id: "trainual",
  name: "Trainual",
  catalog: { category: "Files and documents", tags: ["Training"] },
  mcp: { url: "https://mcp.trainual.com/", registration: "dcr" },
});
