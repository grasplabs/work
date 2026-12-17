import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "tana",
  name: "Tana",
  catalog: {
    category: "Files and documents",
    tags: ["Documents", "Meeting notes"],
  },
  mcp: { url: "https://home.tana.inc/mcp", registration: "dcr" },
});
