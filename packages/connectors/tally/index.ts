import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "tally",
  name: "Tally",
  catalog: { category: "Forms and surveys", tags: ["Forms"] },
  mcp: { url: "https://api.tally.so/mcp", registration: "dcr" },
});
