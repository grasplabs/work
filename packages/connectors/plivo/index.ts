import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Plivo bills messages, calls and numbers, and its plivo_api_* tools
  // reach its whole API. Free are the shortcuts that only read, none of
  // which its docs mark as costing money, and its docs search.
  id: "plivo",
  name: "Plivo",
  catalog: {
    category: "Chat",
    tags: ["Customer messaging", "Business phone"],
  },
  mcp: {
    url: "https://mcp.plivo.com/mcp",
    registration: "dcr",
    paid: {
      except: [
        "get_account",
        "get_call",
        "get_message",
        "list_calls",
        "list_messages",
        "list_numbers",
        "search_docs",
        "search_numbers",
      ],
    },
  },
});
