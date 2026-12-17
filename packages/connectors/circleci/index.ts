import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Only a rerun spends credits, and a rerun is a write.
  id: "circleci",
  name: "CircleCI",
  catalog: { category: "Developer tools", tags: ["CI/CD"] },
  mcp: { url: "https://mcp.circleci.com/v1/mcp", registration: "dcr" },
});
