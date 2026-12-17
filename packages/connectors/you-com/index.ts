import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Every search, page read and research request is billed, on You.com's
  // pricing page. Its docs don't say which tools of this address are free, so
  // none is named as such.
  id: "you-com",
  name: "You.com",
  catalog: { category: "Data and analytics", tags: ["Web search"] },
  mcp: { url: "https://api.you.com/mcp", registration: "dcr", paid: true },
});
