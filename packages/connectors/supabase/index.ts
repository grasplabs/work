import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Read-only: Supabase then runs SQL as a read-only Postgres user, lists
  // none of its tools that change anything, and asks for read scopes
  // alone. Only the tool groups that read a project's database, its logs
  // and advisors, and Supabase's docs: the others create, pause or bill
  // projects and branches, deploy functions or change storage.
  id: "supabase",
  name: "Supabase",
  catalog: { category: "Developer tools", tags: ["Databases"] },
  mcp: {
    url: "https://mcp.supabase.com/mcp",
    query: { features: "database,debugging,docs", read_only: "true" },
    registration: "dcr",
  },
});
