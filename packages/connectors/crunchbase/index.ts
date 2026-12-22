import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Retrieving data spends data tokens of the account's allowance, by its
  // page on data tokens. Its free tools (saved lists, the token balance) are
  // named by what they do, not by name, so none is named as free.
  id: "crunchbase",
  name: "Crunchbase",
  catalog: { category: "Data and analytics" },
  mcp: {
    url: "https://mcp.crunchbase.com/",
    registration: "dcr",
    paid: true,
  },
});
