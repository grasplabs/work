import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Needs a paid plan, Creator or Pro. A send is confirmed in Kit itself.
  id: "kit",
  name: "Kit",
  catalog: {
    category: "Marketing",
    tags: ["Email marketing", "Newsletters"],
  },
  mcp: { url: "https://app.kit.com/mcp", registration: "dcr" },
});
