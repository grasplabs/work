import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Needs a paid plan or the trial. An Enterprise admin can turn it off.
  id: "sunsama",
  name: "Sunsama",
  catalog: {
    category: "Projects and tasks",
    tags: ["Calendar", "Task management"],
  },
  mcp: { url: "https://api.sunsama.com/mcp", registration: "dcr" },
});
