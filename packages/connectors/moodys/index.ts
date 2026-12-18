import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // It only reads, and Moody's gives the company its access first. Its MCP page
  // doesn't say what a call costs, so none is named as free.
  id: "moodys",
  name: "Moody's",
  catalog: {
    category: "Finance and accounting",
    tags: ["Credit ratings"],
  },
  mcp: {
    url: "https://api.moodys.com/genai-ready-data/m1/mcp",
    registration: "dcr",
    paid: true,
  },
});
