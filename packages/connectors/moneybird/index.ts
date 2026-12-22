import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "moneybird",
  name: "Moneybird",
  catalog: { category: "Finance and accounting" },
  mcp: { url: "https://moneybird.com/mcp/v1/read_write", registration: "dcr" },
});
