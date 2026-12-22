import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // This address only reads, where Moneybird's docs say to start. Its
  // read_write address creates and updates records too.
  id: "moneybird",
  name: "Moneybird",
  catalog: { category: "Finance and accounting" },
  mcp: { url: "https://moneybird.com/mcp/v1/read_only", registration: "dcr" },
});
