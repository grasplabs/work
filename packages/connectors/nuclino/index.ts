import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "nuclino",
  name: "Nuclino",
  catalog: {
    category: "Files and documents",
    tags: ["Documents", "Wiki"],
  },
  mcp: { url: "https://api.nuclino.com/mcp", registration: "dcr" },
});
