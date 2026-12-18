import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // This address only reads, the default in Attentive's docs. Writing takes a
  // parameter in the address.
  id: "attentive",
  name: "Attentive",
  domain: "attentive.com",
  catalog: {
    category: "Marketing",
    tags: ["SMS marketing", "Email marketing"],
  },
  mcp: {
    url: "https://attentive-ui-mcp.attentivemobile.com/mcp",
    registration: "dcr",
  },
});
