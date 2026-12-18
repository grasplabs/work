import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Creating pages needs the Starter, Growth or Scale plan and spends its
  // document automation credits.
  id: "qwilr",
  name: "Qwilr",
  catalog: { category: "Files and documents", tags: ["Proposals"] },
  mcp: { url: "https://mcp.qwilr.com/", registration: "dcr" },
});
