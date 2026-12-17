import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // New links count toward the plan's monthly limit (its pricing page).
  id: "bitly",
  name: "Bitly",
  catalog: { category: "Marketing", tags: ["Link management"] },
  mcp: { url: "https://api-ssl.bitly.com/v4/mcp", registration: "dcr" },
});
