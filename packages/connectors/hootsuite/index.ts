import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // The server of Perch, its publishing product; its inbox, listening and
  // employee advocacy each have their own. Plans hold AI credits (its plans
  // page), and its pages don't say whether calls use them.
  id: "hootsuite",
  name: "Hootsuite",
  catalog: { category: "Marketing", tags: ["Social media"] },
  mcp: {
    url: "https://mcp.hootsuite.com/perch",
    registration: "dcr",
    paid: true,
  },
});
