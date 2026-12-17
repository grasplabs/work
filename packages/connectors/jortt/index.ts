import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Needs the jortt MKB or Plus plan, and who connects is an administrator or
  // bookkeeper there.
  id: "jortt",
  name: "Jortt",
  catalog: { category: "Finance and accounting", tags: ["Accounting"] },
  mcp: { url: "https://mcp.jortt.nl/mcp", registration: "dcr" },
});
