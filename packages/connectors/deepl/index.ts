import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Text and documents it translates count against the characters and files
  // of the company's DeepL plan. DeepL's pages don't say which tools cost
  // nothing, so none is named as such.
  id: "deepl",
  name: "DeepL",
  catalog: { category: "Other", tags: ["Translation"] },
  mcp: {
    url: "https://mcp.deepl.com/v1/mcp",
    registration: "dcr",
    paid: true,
  },
});
