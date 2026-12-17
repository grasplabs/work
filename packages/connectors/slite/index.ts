import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "slite",
  name: "Slite",
  catalog: {
    category: "Files and documents",
    tags: ["Documents", "Wiki"],
  },
  mcp: { url: "https://api.slite.com/mcp", registration: "dcr" },
});
