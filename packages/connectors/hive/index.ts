import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Hive sells AI credits and its pages don't say which of this server's
  // tools use them, or name the tools, so each one asks first.
  id: "hive",
  name: "Hive",
  catalog: {
    category: "Projects and tasks",
    tags: ["Project management"],
  },
  mcp: {
    url: "https://hive-mind.hive.com/mcp",
    registration: "dcr",
    paid: true,
  },
});
