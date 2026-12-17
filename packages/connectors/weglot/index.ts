import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Weglot's plans are metered by translated words, and its pages list the
  // tools without saying which are free, so none is named as such.
  id: "weglot",
  name: "Weglot",
  catalog: { category: "Other", tags: ["Website translation"] },
  mcp: {
    url: "https://mcp.weglot.com/",
    registration: "dcr",
    paid: true,
  },
});
