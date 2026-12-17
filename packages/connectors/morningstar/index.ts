import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // It only reads, and needs a licensed Morningstar account. Its developer docs
  // don't say what a call costs, so none is named as free.
  id: "morningstar",
  name: "Morningstar",
  catalog: {
    category: "Finance and accounting",
    tags: ["Market data", "Financial research"],
  },
  mcp: {
    url: "https://mcp.morningstar.com/mcp",
    registration: "dcr",
    paid: true,
  },
});
