import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Any paid Avaza plan has it. An Avaza admin sets what AI may read and
  // change.
  id: "avaza",
  name: "Avaza",
  catalog: {
    category: "Projects and tasks",
    tags: ["Project management", "Time tracking"],
  },
  mcp: { url: "https://mcp.avaza.com/mcp", registration: "dcr" },
});
