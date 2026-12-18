import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Needs a paid plan: the free one only reads, a few requests a week.
  id: "superhuman-docs",
  name: "Superhuman Docs",
  catalog: { category: "Files and documents", tags: ["Documents"] },
  mcp: { url: "https://docs.superhuman.com/apis/mcp", registration: "dcr" },
});
