import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Translating and detecting a language use characters of the company's plan.
  // Lara's pricing page charges only for the text handed over, and those named
  // read lists and take none.
  id: "lara-translate",
  name: "Lara Translate",
  catalog: { category: "Other", tags: ["Translation"] },
  mcp: {
    url: "https://mcp.laratranslate.com/v1",
    registration: "dcr",
    paid: {
      except: [
        "check_glossary_import_status",
        "check_import_status",
        "get_glossary",
        "get_glossary_counts",
        "list_glossaries",
        "list_languages",
        "list_memories",
      ],
    },
  },
});
