import type {
  CatalogDeclaration,
  ConnectorDeclaration,
  McpDeclaration,
} from "@grasp-os/runtime/connector";

/**
 * A built-in that only serves its vendor's own MCP server: what
 * `defineConnector` takes for one, with its place in the catalog. Data
 * alone, which build.ts makes the connector's one-call module of.
 */
export type VendorServer = Extract<
  ConnectorDeclaration,
  { mcp: McpDeclaration }
> & { catalog: CatalogDeclaration };

/**
 * The release's built-ins that only serve their vendor's own MCP server, in
 * the catalog's order, by name: every tool comes from the server's
 * tools/list, classed by the rules. With `registration: "dcr"` the server
 * registers Grasp itself, so no Grasp OAuth app is needed; with `"client"`
 * each company's admin enters the client of an app they registered at the
 * vendor. `name` is the connector's ID, which its connections and
 * permissions are kept by: it never changes.
 *
 * Adding a vendor is adding it here, and its tagline in the web's
 * connections/descriptions.ts. A connector with tools of its own is a
 * package in packages/connectors instead.
 */
export const vendorServers: readonly VendorServer[] = [
  {
    name: "agentmail",
    title: "AgentMail",
    catalog: { group: "Email and calendar", categories: ["Email"] },
    mcp: { url: "https://mcp.agentmail.to/mcp", registration: "dcr" },
  },
  {
    name: "amie",
    title: "Amie",
    catalog: {
      group: "Email and calendar",
      categories: ["Calendar", "Meeting notes"],
    },
    mcp: { url: "https://mcp.amie.so/", registration: "dcr" },
  },
  {
    name: "attio",
    title: "Attio",
    catalog: { group: "CRM", categories: ["CRM"] },
    mcp: { url: "https://mcp.attio.com/mcp", registration: "dcr" },
  },
  {
    name: "better-proposals",
    title: "Better Proposals",
    catalog: { group: "Files and documents", categories: ["Proposals"] },
    mcp: { url: "https://mcp.betterproposals.io/mcp", registration: "dcr" },
  },
  {
    // Bird bills what it sends, and each phone number or email address it
    // looks up (lookup_phone_number, lookup_email), which only reads. Its
    // docs don't say which tools are free, so none is named as such.
    name: "bird",
    title: "Bird",
    catalog: { group: "Chat", categories: ["Customer messaging"] },
    mcp: {
      url: "https://mcp.bird.com/",
      registration: "dcr",
      paid: true,
    },
  },
  {
    // Every lookup spends records of the company's Blitz plan.
    name: "blitz",
    title: "Blitz API",
    catalog: { group: "CRM", categories: ["Sales intelligence"] },
    mcp: { url: "https://api.blitz-api.ai/mcp", registration: "dcr" },
  },
  {
    name: "cal-com",
    title: "Cal.com",
    catalog: { group: "Email and calendar", categories: ["Scheduling"] },
    mcp: { url: "https://mcp.cal.com/mcp", registration: "dcr" },
  },
  {
    name: "calendly",
    title: "Calendly",
    catalog: { group: "Email and calendar", categories: ["Scheduling"] },
    mcp: { url: "https://mcp.calendly.com/", registration: "dcr" },
  },
  {
    // The client is a Canva integration's with Canva MCP turned on.
    name: "canva",
    title: "Canva",
    catalog: { group: "Design and media", categories: ["Design"] },
    mcp: {
      url: "https://api.canva.com/connect/v1/mcp",
      registration: "client",
    },
  },
  {
    // The US region's server. The EU region has its own, mcp-eu.craft.io, and
    // an entry holds one address.
    name: "craft-io",
    title: "Craft.io",
    catalog: {
      group: "Projects and tasks",
      categories: ["Product management"],
    },
    mcp: { url: "https://mcp.craft.io/mcp", registration: "dcr" },
  },
  {
    // Needs the Standard plan or higher, with MCP on in DocSend's company
    // settings (AI use).
    name: "docsend",
    title: "DocSend",
    catalog: { group: "Files and documents", categories: ["Document sharing"] },
    mcp: { url: "https://docsend.com/mcp", registration: "dcr" },
  },
  {
    // Which tools it serves depends on the company's Egnyte plan and AI add-
    // on.
    name: "egnyte",
    title: "Egnyte",
    catalog: { group: "Files and documents", categories: ["File storage"] },
    mcp: { url: "https://mcp-server.egnyte.com/mcp", registration: "dcr" },
  },
  {
    name: "fastmail",
    title: "Fastmail",
    catalog: { group: "Email and calendar", categories: ["Email", "Calendar"] },
    mcp: { url: "https://api.fastmail.com/mcp", registration: "dcr" },
  },
  {
    name: "getaccept",
    title: "GetAccept",
    catalog: {
      group: "Signing",
      categories: ["Digital sales rooms", "E-signature"],
    },
    mcp: { url: "https://mcp.getaccept.com/mcp", registration: "dcr" },
  },
  {
    name: "granola",
    title: "Granola",
    catalog: { group: "Files and documents", categories: ["Meeting notes"] },
    mcp: { url: "https://mcp.granola.ai/mcp", registration: "dcr" },
  },
  {
    // Messages it sends are billed to the company's Infobip account.
    name: "infobip",
    title: "Infobip",
    catalog: { group: "Chat", categories: ["Customer messaging"] },
    mcp: { url: "https://mcp.infobip.com/message", registration: "dcr" },
  },
  {
    name: "lemlist",
    title: "lemlist",
    catalog: { group: "CRM", categories: ["Sales engagement"] },
    mcp: { url: "https://app.lemlist.com/mcp", registration: "dcr" },
  },
  {
    name: "linear",
    title: "Linear",
    catalog: { group: "Projects and tasks", categories: ["Issue tracking"] },
    mcp: { url: "https://mcp.linear.app/mcp", registration: "dcr" },
  },
  {
    // On Team and Enterprise plans a Lucid admin turns MCP on first.
    name: "lucid",
    title: "Lucid",
    catalog: {
      group: "Design and media",
      categories: ["Diagrams", "Whiteboard"],
    },
    mcp: { url: "https://mcp.lucid.app/mcp", registration: "dcr" },
  },
  {
    // On Enterprise plans a company admin turns MCP on at Miro first.
    name: "miro",
    title: "Miro",
    catalog: { group: "Design and media", categories: ["Whiteboard"] },
    mcp: { url: "https://mcp.miro.com/", registration: "dcr" },
  },
  {
    name: "morgen",
    title: "Morgen",
    catalog: {
      group: "Email and calendar",
      categories: ["Calendar", "Task management"],
    },
    mcp: { url: "https://mcp.morgen.so/mcp", registration: "dcr" },
  },
  {
    name: "notion",
    title: "Notion",
    catalog: {
      group: "Files and documents",
      categories: ["Documents", "Wiki"],
    },
    mcp: { url: "https://mcp.notion.com/mcp", registration: "dcr" },
  },
  {
    name: "nuclino",
    title: "Nuclino",
    catalog: {
      group: "Files and documents",
      categories: ["Documents", "Wiki"],
    },
    mcp: { url: "https://api.nuclino.com/mcp", registration: "dcr" },
  },
  {
    // The US region's server. The EU region has its own, mcp.eu.nylas.com, and
    // an entry holds one address.
    name: "nylas",
    title: "Nylas",
    catalog: { group: "Email and calendar", categories: ["Email", "Calendar"] },
    mcp: { url: "https://mcp.us.nylas.com/", registration: "dcr" },
  },
  {
    // The server of accounts on app.pandadoc.com. Those on app.pandadoc.eu
    // have their own, mcp.pandadoc.eu, and an entry holds one address.
    name: "pandadoc",
    title: "PandaDoc",
    catalog: { group: "Signing", categories: ["Documents", "E-signature"] },
    mcp: { url: "https://mcp.pandadoc.com/v1/mcp", registration: "dcr" },
  },
  {
    // Plivo bills messages, calls and numbers, and its plivo_api_* tools
    // reach its whole API. Free are the shortcuts that only read, none of
    // which its docs mark as costing money, and its docs search.
    name: "plivo",
    title: "Plivo",
    catalog: {
      group: "Chat",
      categories: ["Customer messaging", "Business phone"],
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
  },
  {
    name: "process-street",
    title: "Process Street",
    catalog: {
      group: "Projects and tasks",
      categories: ["Process management"],
    },
    mcp: { url: "https://mcp.process.st/", registration: "dcr" },
  },
  {
    // Texts and calls it sends spend the company's Quo credits; reading is
    // free.
    name: "quo",
    title: "Quo",
    catalog: { group: "Chat", categories: ["Business phone"] },
    mcp: { url: "https://mcp.quo.com/mcp", registration: "dcr" },
  },
  {
    // Creating pages needs the Starter, Growth or Scale plan and spends its
    // document automation credits.
    name: "qwilr",
    title: "Qwilr",
    catalog: { group: "Files and documents", categories: ["Proposals"] },
    mcp: { url: "https://mcp.qwilr.com/", registration: "dcr" },
  },
  {
    name: "readwise",
    title: "Readwise",
    catalog: { group: "Files and documents", categories: ["Reading"] },
    mcp: { url: "https://mcp2.readwise.io/mcp", registration: "dcr" },
  },
  {
    // RingCentral calls this server a preview. The versioned address is the
    // one its setup guide gives, and its changelog says the server moved to.
    name: "ringcentral-chat",
    title: "RingCentral Chat",
    catalog: { group: "Chat", categories: ["Team chat"] },
    mcp: {
      url: "https://mcp.labs.ringcentral.com/ringex/v1.1.0/team-chat",
      registration: "dcr",
    },
  },
  {
    // RingCentral calls this server a preview.
    name: "ringcentral-phone",
    title: "RingCentral Phone",
    catalog: { group: "Chat", categories: ["Business phone"] },
    mcp: {
      url: "https://mcp.labs.ringcentral.com/ringex/phone",
      registration: "dcr",
    },
  },
  {
    name: "savvycal",
    title: "SavvyCal",
    catalog: { group: "Email and calendar", categories: ["Scheduling"] },
    mcp: { url: "https://savvycal.com/mcp", registration: "dcr" },
  },
  {
    name: "sentry",
    title: "Sentry",
    catalog: { group: "Developer tools", categories: ["Error monitoring"] },
    mcp: { url: "https://mcp.sentry.dev/mcp", registration: "dcr" },
  },
  {
    name: "slite",
    title: "Slite",
    catalog: {
      group: "Files and documents",
      categories: ["Documents", "Wiki"],
    },
    mcp: { url: "https://api.slite.com/mcp", registration: "dcr" },
  },
  {
    // Works for a workspace's Admins and Creators only.
    name: "supademo",
    title: "Supademo",
    catalog: { group: "Marketing", categories: ["Product demos"] },
    mcp: { url: "https://mcp.supademo.com/mcp", registration: "dcr" },
  },
  {
    // Needs a paid plan: the free one only reads, a few requests a week.
    name: "superhuman-docs",
    title: "Superhuman Docs",
    catalog: { group: "Files and documents", categories: ["Documents"] },
    mcp: { url: "https://docs.superhuman.com/apis/mcp", registration: "dcr" },
  },
  {
    // Needs the Business plan or higher; on Enterprise it is off until the
    // company asks Superhuman to turn it on.
    name: "superhuman-mail",
    title: "Superhuman Mail",
    catalog: { group: "Email and calendar", categories: ["Email", "Calendar"] },
    mcp: { url: "https://mcp.mail.superhuman.com/mcp", registration: "dcr" },
  },
  {
    name: "tana",
    title: "Tana",
    catalog: {
      group: "Files and documents",
      categories: ["Documents", "Meeting notes"],
    },
    mcp: { url: "https://home.tana.inc/mcp", registration: "dcr" },
  },
  {
    // Needs the Premium or Enterprise plan.
    name: "trainual",
    title: "Trainual",
    catalog: { group: "Files and documents", categories: ["Training"] },
    mcp: { url: "https://mcp.trainual.com/", registration: "dcr" },
  },
  {
    name: "vimcal",
    title: "Vimcal",
    catalog: {
      group: "Email and calendar",
      categories: ["Calendar", "Scheduling"],
    },
    mcp: { url: "https://mcp.vimcal.com/mcp", registration: "dcr" },
  },
];
