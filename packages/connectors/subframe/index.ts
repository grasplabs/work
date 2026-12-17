import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Changing designs needs an editor seat. Tools that generate designs or
  // images use Subframe Agent credits (its plans page). Those named only list
  // what is there.
  id: "subframe",
  name: "Subframe",
  catalog: { category: "Design and media", tags: ["Interface design"] },
  mcp: {
    url: "https://mcp.subframe.com/mcp",
    registration: "dcr",
    paid: {
      except: [
        "list_canvases",
        "list_components",
        "list_pages",
        "list_snippets",
      ],
    },
  },
});
