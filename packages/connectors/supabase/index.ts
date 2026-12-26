import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Read-only: Supabase then runs SQL as a read-only Postgres user and
  // lists none of its tools that change anything. Only the tool groups that
  // read a project's database, its logs and advisors, and Supabase's docs:
  // the others create, pause or bill projects and branches, deploy
  // functions or change storage.
  //
  // The sign-in asks for two scopes. `database:read` runs read-only SQL
  // (which is how the tables and extensions are listed too) and reads the
  // migrations and the security and performance advisors; `analytics:read`
  // reads the logs. The docs search needs none. In read-only mode the server
  // also offers scopes no tool here uses, `secrets:read` among them, so
  // they are left out. Supabase names no revocation endpoint, so a
  // disconnect or a refused grant drops the token here and cannot end it
  // there.
  id: "supabase",
  name: "Supabase",
  catalog: { category: "Developer tools", tags: ["Databases"] },
  mcp: {
    url: "https://mcp.supabase.com/mcp",
    query: { features: "database,debugging,docs", read_only: "true" },
    registration: "dcr",
    scopes: ["database:read", "analytics:read"],
  },
});
