import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // It wraps well over a hundred API methods, and its pages don't name every
  // tool. Sends use the company's plan, and checking an address is billed, by
  // its price page, so none is named as free.
  id: "sendpulse",
  name: "SendPulse",
  catalog: {
    category: "Marketing",
    tags: ["Email marketing", "Chatbots"],
  },
  mcp: {
    url: "https://mcp.sendpulse.com/mcp",
    registration: "dcr",
    paid: true,
  },
});
