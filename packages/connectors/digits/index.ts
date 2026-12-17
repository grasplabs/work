import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // It pays no bill and sends no invoice. Every Digits plan includes it, by
  // its pricing page.
  id: "digits",
  name: "Digits",
  catalog: { category: "Finance and accounting", tags: ["Accounting"] },
  mcp: { url: "https://api.digits.com/mcp", registration: "dcr" },
});
