import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "framer",
  name: "Framer",
  catalog: { category: "Design and media", tags: ["Website builder"] },
  mcp: { url: "https://mcp.framer.com/mcp", registration: "dcr" },
});
