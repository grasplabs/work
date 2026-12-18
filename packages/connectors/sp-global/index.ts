import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Kensho, S&P Global's AI company, runs it. It only reads, and needs a
  // subscription to its LLM-ready API. Its docs don't say what a call costs, so
  // none is named as free.
  id: "sp-global",
  name: "S&P Global",
  domain: "spglobal.com",
  catalog: {
    category: "Finance and accounting",
    tags: ["Market data", "Financial research"],
  },
  mcp: {
    url: "https://kfinance.kensho.com/integrations/mcp",
    registration: "dcr",
    paid: true,
  },
});
