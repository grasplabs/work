import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // The first to connect is an owner of the company's Canny; then anyone can.
  id: "canny",
  name: "Canny",
  catalog: { category: "Support", tags: ["Product feedback"] },
  mcp: { url: "https://api.canny.io/api/mcp/v1", registration: "dcr" },
});
