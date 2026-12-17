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
    // Comes with every current plan, not with the legacy ones.
    name: "agorapulse",
    title: "Agorapulse",
    catalog: { group: "Marketing", categories: ["Social media"] },
    mcp: { url: "https://mcp.agorapulse.com/mcp", registration: "dcr" },
  },
  {
    // Needs a paid workspace. Runs and answers use the workspace's tasks and
    // credits (its usage and billing pages), which its pages don't split by
    // tool.
    name: "airops",
    title: "AirOps",
    catalog: { group: "Marketing", categories: ["Content", "AI search"] },
    mcp: {
      url: "https://app.airops.com/mcp",
      registration: "dcr",
      paid: true,
    },
  },
  {
    // Every paid plan has it, and the free trial.
    name: "akiflow",
    title: "Akiflow",
    catalog: {
      group: "Projects and tasks",
      categories: ["Calendar", "Task management"],
    },
    mcp: { url: "https://mcp.akiflow.com/mcp", registration: "dcr" },
  },
  {
    // Each person turns on Productivity MCP in their Algolia dashboard first.
    // It only reads: algolia_call_read_tool runs a fixed list of reads its docs
    // name. Plans meter search requests, and Algolia's pages don't say whether
    // these count.
    name: "algolia",
    title: "Algolia",
    catalog: { group: "Developer tools", categories: ["Search"] },
    mcp: {
      url: "https://mcp.algolia.com/mcp",
      registration: "dcr",
      paid: true,
    },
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
    name: "any-do",
    title: "Any.do",
    catalog: { group: "Projects and tasks", categories: ["Task management"] },
    mcp: { url: "https://mcp.any.do/mcp", registration: "dcr" },
  },
  {
    // Enrichment and company search spend the company's Apollo credits. Those
    // named cost 0 credits on Apollo's own pages for them, and its plugin calls
    // the organization lookup free.
    name: "apollo",
    title: "Apollo.io",
    catalog: { group: "CRM", categories: ["Sales intelligence"] },
    mcp: {
      url: "https://mcp.apollo.io/mcp",
      registration: "dcr",
      paid: {
        except: [
          "apollo_users_api_profile",
          "apollo_mixed_people_api_search",
          "apollo_organizations_lookup",
          "apollo_contacts_search",
          "apollo_contacts_create",
          "apollo_contacts_bulk_create",
          "apollo_contact_stages_index",
          "apollo_account_stages_index",
          "apollo_email_accounts_index",
          "apollo_emailer_campaigns_search",
          "apollo_emailer_campaigns_approve",
          "apollo_emailer_campaigns_add_contact_ids",
          "apollo_emailer_campaigns_remove_or_stop_contact_ids",
        ],
      },
    },
  },
  {
    // An Ashby admin turns on MCP Server first, among its opt-in features.
    name: "ashby",
    title: "Ashby",
    catalog: { group: "HR", categories: ["Recruiting"] },
    mcp: { url: "https://mcp.ashbyhq.com/mcp/v1", registration: "dcr" },
  },
  {
    // This address only reads, the default in Attentive's docs. Writing takes a
    // parameter in the address.
    name: "attentive",
    title: "Attentive",
    catalog: {
      group: "Marketing",
      categories: ["SMS marketing", "Email marketing"],
    },
    mcp: {
      url: "https://attentive-ui-mcp.attentivemobile.com/mcp",
      registration: "dcr",
    },
  },
  {
    name: "attio",
    title: "Attio",
    catalog: { group: "CRM", categories: ["CRM"] },
    mcp: { url: "https://mcp.attio.com/mcp", registration: "dcr" },
  },
  {
    // Any paid Avaza plan has it. An Avaza admin sets what AI may read and
    // change.
    name: "avaza",
    title: "Avaza",
    catalog: {
      group: "Projects and tasks",
      categories: ["Project management", "Time tracking"],
    },
    mcp: { url: "https://mcp.avaza.com/mcp", registration: "dcr" },
  },
  {
    // Avoma's Organization and Enterprise plans have it, others with the API add-on.
    name: "avoma",
    title: "Avoma",
    catalog: { group: "Files and documents", categories: ["Meeting notes"] },
    mcp: { url: "https://mcp.avoma.com/mcp", registration: "dcr" },
  },
  {
    name: "aweber",
    title: "AWeber",
    catalog: { group: "Marketing", categories: ["Email marketing"] },
    mcp: { url: "https://mcp.aweber.com/mcp", registration: "dcr" },
  },
  {
    // The US server, Axiom's default, which serves organizations in the EU too.
    // Queries spend the plan's query compute: its usage page has a line for
    // MCP, and its docs name no tool as free.
    name: "axiom",
    title: "Axiom",
    catalog: { group: "Developer tools", categories: ["Observability"] },
    mcp: { url: "https://mcp.axiom.co/mcp", registration: "dcr", paid: true },
  },
  {
    name: "baremetrics",
    title: "Baremetrics",
    catalog: {
      group: "Finance and accounting",
      categories: ["Subscription analytics"],
    },
    mcp: { url: "https://app.baremetrics.com/mcp", registration: "dcr" },
  },
  {
    name: "basecamp",
    title: "Basecamp",
    catalog: {
      group: "Projects and tasks",
      categories: ["Project management"],
    },
    mcp: { url: "https://mcp.basecamp.com/mcp", registration: "dcr" },
  },
  {
    // Only automations spend Baserow's credits, one for each action a run
    // completes, by its page on automation credits. The sign-in grants only
    // tools that read until the person picks more.
    name: "baserow",
    title: "Baserow",
    catalog: { group: "Projects and tasks", categories: ["Database"] },
    mcp: { url: "https://api.baserow.io/mcp", registration: "dcr" },
  },
  {
    // The free plan only reads, Lite also edits, and Pro and Enterprise also
    // schedule and send. Its plans hold AI credits (its pricing page), and its
    // MCP page doesn't say whether calls use them.
    name: "beehiiv",
    title: "beehiiv",
    catalog: { group: "Marketing", categories: ["Newsletters"] },
    mcp: {
      url: "https://mcp.beehiiv.com/mcp",
      registration: "dcr",
      paid: true,
    },
  },
  {
    name: "better-proposals",
    title: "Better Proposals",
    catalog: { group: "Files and documents", categories: ["Proposals"] },
    mcp: { url: "https://mcp.betterproposals.io/mcp", registration: "dcr" },
  },
  {
    // The store's owner turns on its Management MCP first, and an
    // administrator chooses what each person may reach with it.
    name: "bigcommerce",
    title: "BigCommerce",
    catalog: { group: "Commerce", categories: ["Online store"] },
    mcp: { url: "https://api.bigcommerce.com/mcp", registration: "dcr" },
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
    // New links count toward the plan's monthly limit (its pricing page).
    name: "bitly",
    title: "Bitly",
    catalog: { group: "Marketing", categories: ["Link management"] },
    mcp: { url: "https://api-ssl.bitly.com/v4/mcp", registration: "dcr" },
  },
  {
    // Every lookup spends records of the company's Blitz plan.
    name: "blitz",
    title: "Blitz API",
    catalog: { group: "CRM", categories: ["Sales intelligence"] },
    mcp: {
      url: "https://api.blitz-api.ai/mcp",
      registration: "dcr",
      paid: true,
    },
  },
  {
    // Lookups draw on the company's Brand API quota, billed beyond it (its
    // limits and billing page). Only the tool named makes no API call, by its
    // MCP page.
    name: "brandfetch",
    title: "Brandfetch",
    catalog: { group: "Design and media", categories: ["Brand assets"] },
    mcp: {
      url: "https://mcp.brandfetch.io/mcp",
      registration: "dcr",
      paid: { except: ["build_logo_urls"] },
    },
  },
  {
    // Requests past the free monthly allowance and collected records are billed,
    // on Bright Data's pricing page. Its docs don't say which tools are always
    // free, so none is named as such.
    name: "bright-data",
    title: "Bright Data",
    catalog: { group: "Data and analytics", categories: ["Web data"] },
    mcp: {
      url: "https://mcp.brightdata.com/mcp",
      registration: "dcr",
      paid: true,
    },
  },
  {
    // The company asks its Brightcove account team to turn MCP on first.
    name: "brightcove",
    title: "Brightcove",
    catalog: { group: "Design and media", categories: ["Video"] },
    mcp: { url: "https://mcp.brightcove.com/mcp", registration: "dcr" },
  },
  {
    name: "buffer",
    title: "Buffer",
    catalog: { group: "Marketing", categories: ["Social media"] },
    mcp: { url: "https://mcp.buffer.com/mcp", registration: "dcr" },
  },
  {
    // Only writes cost: a build it starts or retries runs on the company's
    // agents.
    name: "buildkite",
    title: "Buildkite",
    catalog: { group: "Developer tools", categories: ["CI/CD"] },
    mcp: { url: "https://mcp.buildkite.com/mcp", registration: "dcr" },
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
    // The first to connect is an owner of the company's Canny; then anyone can.
    name: "canny",
    title: "Canny",
    catalog: { group: "Support", categories: ["Product feedback"] },
    mcp: { url: "https://api.canny.io/api/mcp/v1", registration: "dcr" },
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
    // Needs a CB Insights subscription. Its docs price data requests in credits
    // and don't say what its MCP tools cost, so none is named as free.
    name: "cb-insights",
    title: "CB Insights",
    catalog: { group: "Data and analytics", categories: ["Market research"] },
    mcp: {
      url: "https://mcp.cbinsights.com/",
      registration: "dcr",
      paid: true,
    },
  },
  {
    // It only reads. A ChartMogul admin can turn MCP off for the whole company.
    name: "chartmogul",
    title: "ChartMogul",
    catalog: {
      group: "Finance and accounting",
      categories: ["Subscription analytics"],
    },
    mcp: { url: "https://mcp.chartmogul.com/", registration: "dcr" },
  },
  {
    // Needs a paid Chatbase plan. Of the tools in its MCP server's reference,
    // only `chatbase_chat`, a message to one of the company's agents, uses its
    // message credits. Those Grasp never runs, such as its deletes, aren't named.
    name: "chatbase",
    title: "Chatbase",
    catalog: { group: "Support", categories: ["AI support agents"] },
    mcp: {
      url: "https://mcp.chatbase.co/api/mcp",
      registration: "dcr",
      paid: {
        except: [
          "chatbase_clone_agent",
          "chatbase_create_action",
          "chatbase_create_agent",
          "chatbase_create_procedure",
          "chatbase_create_source",
          "chatbase_create_ticket",
          "chatbase_create_ticket_message",
          "chatbase_create_widget",
          "chatbase_export_conversations",
          "chatbase_get_action",
          "chatbase_get_agent",
          "chatbase_get_agent_analytics",
          "chatbase_get_deployment",
          "chatbase_get_onboarding",
          "chatbase_get_procedure",
          "chatbase_get_product_report",
          "chatbase_get_source",
          "chatbase_get_sources_summary",
          "chatbase_get_ticket",
          "chatbase_get_widget",
          "chatbase_get_widget_reference",
          "chatbase_list_actions",
          "chatbase_list_activity_segments",
          "chatbase_list_agents",
          "chatbase_list_analytics",
          "chatbase_list_attendance_rows",
          "chatbase_list_collected_data",
          "chatbase_list_deployments",
          "chatbase_list_helpdesk_teams",
          "chatbase_list_integrations",
          "chatbase_list_procedures",
          "chatbase_list_sources",
          "chatbase_list_ticket_messages",
          "chatbase_list_ticket_statuses",
          "chatbase_list_tickets",
          "chatbase_list_widgets",
          "chatbase_search_conversations",
          "chatbase_search_tickets",
          "chatbase_test_action_endpoint",
          "chatbase_update_action",
          "chatbase_update_agent",
          "chatbase_update_agent_auto_retrain",
          "chatbase_update_agent_styles",
          "chatbase_update_conversation",
          "chatbase_update_procedure",
          "chatbase_update_product_finding",
          "chatbase_update_source",
          "chatbase_update_ticket",
          "chatbase_update_widget",
          "chatbase_whoami",
        ],
      },
    },
  },
  {
    // Only a rerun spends credits, and a rerun is a write.
    name: "circleci",
    title: "CircleCI",
    catalog: { group: "Developer tools", categories: ["CI/CD"] },
    mcp: { url: "https://mcp.circleci.com/v1/mcp", registration: "dcr" },
  },
  {
    name: "clarify",
    title: "Clarify",
    catalog: { group: "CRM", categories: ["CRM"] },
    mcp: { url: "https://api.clarify.ai/mcp", registration: "dcr" },
  },
  {
    // Enrichments and functions spend the company's Clay credits. Its searches
    // are free, but Clay doesn't publish its tools' names. A Clay admin must
    // leave "Unknown" on under Allowed MCP clients.
    name: "clay",
    title: "Clay",
    catalog: { group: "CRM", categories: ["Sales intelligence"] },
    mcp: {
      url: "https://api.clay.com/v3/mcp",
      registration: "dcr",
      paid: true,
    },
  },
  {
    // Someone turns on MCP for each service in the ClickHouse Cloud console
    // first. Its docs call every tool read-only, the two that take SQL
    // included: they run SELECT alone. Queries use metered compute, and no tool
    // is named as free.
    name: "clickhouse",
    title: "ClickHouse",
    catalog: { group: "Data and analytics", categories: ["Databases"] },
    mcp: {
      url: "https://mcp.clickhouse.cloud/mcp",
      registration: "dcr",
      paid: true,
    },
  },
  {
    // Uses no AI credits, by ClickUp's help pages. Each person has a daily
    // number of calls, set by the plan.
    name: "clickup",
    title: "ClickUp",
    catalog: { group: "Projects and tasks", categories: ["Task management"] },
    mcp: { url: "https://mcp.clickup.com/mcp", registration: "dcr" },
  },
  {
    name: "close",
    title: "Close",
    catalog: { group: "CRM", categories: ["CRM"] },
    mcp: { url: "https://mcp.close.com/mcp", registration: "dcr" },
  },
  {
    // Its sign-in page asks for the API key of the company's paid CoinDesk Data
    // plan. Its API docs limit calls by plan and don't say what a call costs, so
    // none is named as free.
    name: "coindesk",
    title: "CoinDesk",
    catalog: { group: "Finance and accounting", categories: ["Market data"] },
    mcp: {
      url: "https://mcp.coindesk.com/mcp",
      registration: "dcr",
      paid: true,
    },
  },
  {
    // A Common Room admin can turn MCP off for the whole company.
    name: "common-room",
    title: "Common Room",
    catalog: { group: "CRM", categories: ["Sales intelligence"] },
    mcp: { url: "https://mcp.commonroom.io/mcp", registration: "dcr" },
  },
  {
    // Needs Comscore's MCP Access subscription, beside one for its data. Its MCP
    // page doesn't say whether queries are metered, so none is named as free.
    name: "comscore",
    title: "Comscore",
    catalog: { group: "Data and analytics", categories: ["Audience data"] },
    mcp: {
      url: "https://mcp.comscore.com/mcp",
      registration: "dcr",
      paid: true,
    },
  },
  {
    // The company installs the Contentful MCP app in each space and environment
    // first. The vendor's default address; its EU data residency has another.
    // AI actions use AI Consumption Units, billed beyond the plan's (its usage
    // limits page). Its docs don't say which tools are free, so none is named
    // as such.
    name: "contentful",
    title: "Contentful",
    catalog: { group: "Design and media", categories: ["Content management"] },
    mcp: {
      url: "https://mcp.contentful.com/mcp",
      registration: "dcr",
      paid: true,
    },
  },
  {
    // A Contentsquare Customer Admin sets it up first, under Connected apps in
    // the account settings. Calls that answer analytics use an allowance the
    // whole account shares, and more can be bought, by its help pages. They
    // don't name the tools that don't count, so none is named as free.
    name: "contentsquare",
    title: "Contentsquare",
    catalog: { group: "Data and analytics", categories: ["Product analytics"] },
    mcp: {
      url: "https://api.contentsquare.com/mcp",
      registration: "dcr",
      paid: true,
    },
  },
  {
    // Every call counts toward the plan's API calls, and paid plans charge for
    // more than they include (its plans page).
    name: "context7",
    title: "Context7",
    catalog: { group: "Developer tools", categories: ["Documentation"] },
    mcp: {
      url: "https://mcp.context7.com/mcp/oauth",
      registration: "dcr",
      paid: true,
    },
  },
  {
    // A connection reaches the one Craft space its person picks.
    name: "craft",
    title: "Craft",
    catalog: { group: "Files and documents", categories: ["Documents"] },
    mcp: { url: "https://mcp.craft.do/my/mcp", registration: "dcr" },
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
    // Needs Dagster+. The US region's server: the EU region has its own,
    // mcp.agent.eu.dagster.cloud, and an entry holds one address. Runs it
    // launches spend Dagster+ credits; reading doesn't, by its pricing page.
    name: "dagster",
    title: "Dagster+",
    catalog: { group: "Data and analytics", categories: ["Data pipelines"] },
    mcp: { url: "https://mcp.agent.dagster.cloud/mcp", registration: "dcr" },
  },
  {
    name: "dart",
    title: "Dart",
    catalog: { group: "Projects and tasks", categories: ["Task management"] },
    mcp: { url: "https://mcp.dartai.com/mcp", registration: "dcr" },
  },
  {
    // Databox's help centre: every request draws from the account's shared pool
    // of AI credits.
    name: "databox",
    title: "Databox",
    catalog: { group: "Data and analytics", categories: ["Dashboards"] },
    mcp: {
      url: "https://mcp.databox.com/mcp",
      registration: "dcr",
      paid: true,
    },
  },
  {
    // Every page it reads and every search spends requests of the company's
    // Decodo plan.
    name: "decodo",
    title: "Decodo",
    catalog: { group: "Data and analytics", categories: ["Web data"] },
    mcp: { url: "https://mcp.decodo.com/mcp", registration: "dcr", paid: true },
  },
  {
    // Text and documents it translates count against the characters and files
    // of the company's DeepL plan. DeepL's pages don't say which tools cost
    // nothing, so none is named as such.
    name: "deepl",
    title: "DeepL",
    catalog: { group: "Other", categories: ["Translation"] },
    mcp: {
      url: "https://mcp.deepl.com/v1/mcp",
      registration: "dcr",
      paid: true,
    },
  },
  {
    // Imports use media minutes and AI edits use AI credits (its MCP page). It
    // publishes no full list of tools, so none is named as free.
    name: "descript",
    title: "Descript",
    catalog: { group: "Design and media", categories: ["Video", "Audio"] },
    mcp: {
      url: "https://api.descript.com/v2/mcp",
      registration: "dcr",
      paid: true,
    },
  },
  {
    // It pays no bill and sends no invoice. Every Digits plan includes it, by
    // its pricing page.
    name: "digits",
    title: "Digits",
    catalog: { group: "Finance and accounting", categories: ["Accounting"] },
    mcp: { url: "https://api.digits.com/mcp", registration: "dcr" },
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
    // The server for links. Dub's other one, dub-partners, runs partner
    // programs and their commissions.
    name: "dub",
    title: "Dub",
    catalog: { group: "Marketing", categories: ["Link management"] },
    mcp: { url: "https://mcp.dub.sh/mcp/dub-links", registration: "dcr" },
  },
  {
    // Which tools it serves depends on the company's Egnyte plan and AI
    // add-on.
    name: "egnyte",
    title: "Egnyte",
    catalog: { group: "Files and documents", categories: ["File storage"] },
    mcp: { url: "https://mcp-server.egnyte.com/mcp", registration: "dcr" },
  },
  {
    // Only sending costs money, on Elastic Email's pricing page. Campaigns and
    // contacts need one of its marketing plans, not an Email API plan.
    name: "elastic-email",
    title: "Elastic Email",
    catalog: { group: "Marketing", categories: ["Email marketing"] },
    mcp: { url: "https://mcp.elasticemail.com/", registration: "dcr" },
  },
  {
    name: "enterpret",
    title: "Enterpret",
    catalog: { group: "Support", categories: ["Product feedback"] },
    mcp: {
      url: "https://wisdom-api.enterpret.com/server/mcp",
      registration: "dcr",
    },
  },
  {
    name: "everhour",
    title: "Everhour",
    catalog: { group: "Projects and tasks", categories: ["Time tracking"] },
    mcp: { url: "https://api.everhour.com/mcp", registration: "dcr" },
  },
  {
    // It only reads, with one search tool.
    name: "expensify",
    title: "Expensify",
    catalog: { group: "Finance and accounting", categories: ["Expenses"] },
    mcp: { url: "https://www.expensify.com/mcp", registration: "dcr" },
  },
  {
    // A question handed to Factorial One, its AI assistant, spends the company's
    // credits. Its other tools cost nothing, but Factorial publishes no names.
    name: "factorial",
    title: "Factorial",
    catalog: { group: "HR", categories: ["HR"] },
    mcp: {
      url: "https://mcp.factorialhr.com/",
      registration: "dcr",
      paid: true,
    },
  },
  {
    // It only reads, and needs a FactSet licence. Its product page names every
    // tool but no cost, so none is named as free.
    name: "factset",
    title: "FactSet",
    catalog: {
      group: "Finance and accounting",
      categories: ["Market data", "Financial research"],
    },
    mcp: {
      url: "https://mcp.factset.com/content/v1",
      registration: "dcr",
      paid: true,
    },
  },
  {
    name: "fastmail",
    title: "Fastmail",
    catalog: { group: "Email and calendar", categories: ["Email", "Calendar"] },
    mcp: { url: "https://api.fastmail.com/mcp", registration: "dcr" },
  },
  {
    name: "fathom",
    title: "Fathom",
    catalog: { group: "Files and documents", categories: ["Meeting notes"] },
    mcp: { url: "https://api.fathom.ai/mcp", registration: "dcr" },
  },
  {
    // Needs a paid Featurebase plan, and the right to manage its API keys.
    name: "featurebase",
    title: "Featurebase",
    catalog: { group: "Support", categories: ["Product feedback"] },
    mcp: { url: "https://mcp.featurebase.app/", registration: "dcr" },
  },
  {
    // A Fellow admin turns MCP on first, in the workspace's settings.
    name: "fellow",
    title: "Fellow",
    catalog: { group: "Files and documents", categories: ["Meeting notes"] },
    mcp: { url: "https://fellow.app/mcp", registration: "dcr" },
  },
  {
    // Every request counts against the company's plan or prepaid requests, by its
    // pricing page, which licenses only the Professional plan and up for business
    // use.
    name: "financial-datasets",
    title: "Financial Datasets",
    catalog: { group: "Finance and accounting", categories: ["Market data"] },
    mcp: {
      url: "https://mcp.financialdatasets.ai/",
      registration: "dcr",
      paid: true,
    },
  },
  {
    name: "fireflies",
    title: "Fireflies",
    catalog: { group: "Files and documents", categories: ["Meeting notes"] },
    mcp: { url: "https://api.fireflies.ai/mcp", registration: "dcr" },
  },
  {
    // Every Flourish plan includes it, and it uses no Flourish AI credits, by its
    // product page.
    name: "flourish",
    title: "Flourish",
    catalog: {
      group: "Data and analytics",
      categories: ["Data visualization"],
    },
    mcp: { url: "https://app.flourish.studio/mcp", registration: "dcr" },
  },
  {
    name: "folk",
    title: "folk",
    catalog: { group: "CRM", categories: ["CRM"] },
    mcp: { url: "https://mcp.folk.app/mcp", registration: "dcr" },
  },
  {
    name: "framer",
    title: "Framer",
    catalog: { group: "Design and media", categories: ["Website builder"] },
    mcp: { url: "https://mcp.framer.com/mcp", registration: "dcr" },
  },
  {
    // Heavy operations use the plan's monthly budget (its pricing page);
    // routine reads are free, but its pages don't say which tools are which.
    name: "frase",
    title: "Frase",
    catalog: { group: "Marketing", categories: ["SEO", "Content"] },
    mcp: {
      url: "https://next.frase.io/api/mcp",
      registration: "dcr",
      paid: true,
    },
  },
  {
    // An account admin turns MCP on first, and picks which tools it serves:
    // only reads by default. Only starting a brand review, which an admin adds,
    // is metered: its checks come from an allowance.
    name: "frontify",
    title: "Frontify",
    catalog: { group: "Design and media", categories: ["Brand assets"] },
    mcp: {
      url: "https://mcp.frontify-integrations.com/mcp",
      registration: "dcr",
    },
  },
  {
    // Enrichments and exports spend the company's FullEnrich credits, and a
    // search is free only within a preview limit. FullEnrich says only of the
    // credit balance that reading it is always free.
    name: "fullenrich",
    title: "FullEnrich",
    catalog: { group: "CRM", categories: ["Sales intelligence"] },
    mcp: {
      url: "https://mcp.fullenrich.com/mcp",
      registration: "dcr",
      paid: {
        except: ["get_credits"],
      },
    },
  },
  {
    name: "gem",
    title: "Gem",
    catalog: { group: "HR", categories: ["Recruiting"] },
    mcp: { url: "https://mcp.gem.com/mcp", registration: "dcr" },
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
    // Free on every plan. It saves drafts and never sends or publishes (its MCP
    // page).
    name: "getresponse",
    title: "GetResponse",
    catalog: { group: "Marketing", categories: ["Email marketing"] },
    mcp: { url: "https://mcp.getresponse.com/", registration: "dcr" },
  },
  {
    // GitLab.com. An owner of the top-level group allows access to the MCP
    // server first. Only writes cost: pipelines use compute minutes, and GitLab
    // Duo sessions use GitLab credits.
    name: "gitlab",
    title: "GitLab",
    catalog: {
      group: "Developer tools",
      categories: ["Source control", "Issue tracking"],
    },
    mcp: { url: "https://gitlab.com/api/v4/mcp", registration: "dcr" },
  },
  {
    // Each test above the free hourly number costs a credit, on Globalping's
    // page on credits. Those named run no test. Anyone with a measurement's ID
    // can read its result.
    name: "globalping",
    title: "Globalping",
    catalog: { group: "Developer tools", categories: ["Network monitoring"] },
    mcp: {
      url: "https://mcp.globalping.dev/mcp",
      registration: "dcr",
      paid: {
        except: [
          "locations",
          "limits",
          "getMeasurement",
          "compareLocations",
          "authStatus",
        ],
      },
    },
  },
  {
    name: "grain",
    title: "Grain",
    catalog: { group: "Files and documents", categories: ["Meeting notes"] },
    mcp: { url: "https://api.grain.com/_/mcp", registration: "dcr" },
  },
  {
    name: "granola",
    title: "Granola",
    catalog: { group: "Files and documents", categories: ["Meeting notes"] },
    mcp: { url: "https://mcp.granola.ai/mcp", registration: "dcr" },
  },
  {
    // Calls count against each person's daily quota in their Harmonic plan,
    // not against the company's API credits.
    name: "harmonic",
    title: "Harmonic",
    catalog: { group: "CRM", categories: ["Sales intelligence"] },
    mcp: { url: "https://mcp.api.harmonic.ai/", registration: "dcr" },
  },
  {
    name: "harvest",
    title: "Harvest",
    catalog: { group: "Projects and tasks", categories: ["Time tracking"] },
    mcp: { url: "https://api.harvestapp.com/mcp", registration: "dcr" },
  },
  {
    // It only reads, and only Help Scout's plans with API access have it.
    name: "help-scout",
    title: "Help Scout",
    catalog: { group: "Support", categories: ["Help desk"] },
    mcp: { url: "https://mcp.helpscout.net/mcp", registration: "dcr" },
  },
  {
    // Hive sells AI credits and its pages don't say which of this server's
    // tools use them, or name the tools, so each one asks first.
    name: "hive",
    title: "Hive",
    catalog: {
      group: "Projects and tasks",
      categories: ["Project management"],
    },
    mcp: {
      url: "https://hive-mind.hive.com/mcp",
      registration: "dcr",
      paid: true,
    },
  },
  {
    // Every call, a read too, uses a request of the monthly API quota of the
    // company's Holded plan, by its pricing page, and what goes over is billed.
    name: "holded",
    title: "Holded",
    catalog: {
      group: "Finance and accounting",
      categories: ["Accounting", "ERP"],
    },
    mcp: {
      url: "https://mcp.holded.com/mcp",
      registration: "dcr",
      paid: true,
    },
  },
  {
    // The US region's server. The EU region has its own, eu-mcp.honeybadger.io,
    // and an entry holds one address.
    name: "honeybadger",
    title: "Honeybadger",
    catalog: { group: "Developer tools", categories: ["Error monitoring"] },
    mcp: { url: "https://mcp.honeybadger.io/mcp", registration: "dcr" },
  },
  {
    // The US region's server; the EU region has its own, mcp.eu1.honeycomb.io.
    // A team owner turns on Honeycomb Intelligence first. Its pricing page
    // calls querying unlimited and names no charge for the server.
    name: "honeycomb",
    title: "Honeycomb",
    catalog: { group: "Developer tools", categories: ["Observability"] },
    mcp: { url: "https://mcp.honeycomb.io/mcp", registration: "dcr" },
  },
  {
    // The server of Perch, its publishing product; its inbox, listening and
    // employee advocacy each have their own. Plans hold AI credits (its plans
    // page), and its pages don't say whether calls use them.
    name: "hootsuite",
    title: "Hootsuite",
    catalog: { group: "Marketing", categories: ["Social media"] },
    mcp: {
      url: "https://mcp.hootsuite.com/perch",
      registration: "dcr",
      paid: true,
    },
  },
  {
    name: "humaans",
    title: "Humaans",
    catalog: { group: "HR", categories: ["HR"] },
    mcp: { url: "https://mcp.humaans.ai/mcp", registration: "dcr" },
  },
  {
    // Its web tools alone, each of which spends the company's credits. Its full
    // server, at /mcp, also runs any code in sandboxes.
    name: "hyperbrowser",
    title: "Hyperbrowser",
    catalog: { group: "Developer tools", categories: ["Web data"] },
    mcp: {
      url: "https://mcp.hyperbrowser.ai/mcp/web",
      registration: "dcr",
      paid: true,
    },
  },
  {
    // It only reads, and the company's IBISWorld licence must include MCP. Its FAQ
    // says the price depends on expected use, so none of its tools is named as
    // free.
    name: "ibisworld",
    title: "IBISWorld",
    catalog: { group: "Data and analytics", categories: ["Market research"] },
    mcp: { url: "https://mcp.ibisworld.com/", registration: "dcr", paid: true },
  },
  {
    // Each person turns on MCP access in their Inbox Zero account settings.
    name: "inbox-zero",
    title: "Inbox Zero",
    catalog: { group: "Email and calendar", categories: ["Email"] },
    mcp: { url: "https://www.getinboxzero.com/mcp", registration: "dcr" },
  },
  {
    // Messages it sends are billed to the company's Infobip account.
    name: "infobip",
    title: "Infobip",
    catalog: { group: "Chat", categories: ["Customer messaging"] },
    mcp: { url: "https://mcp.infobip.com/message", registration: "dcr" },
  },
  {
    // What it can create depends on the company's iubenda plan. Its help page
    // names no charge for a tool.
    name: "iubenda",
    title: "iubenda",
    catalog: { group: "Other", categories: ["Privacy compliance"] },
    mcp: { url: "https://mcp-server.iubenda.com/mcp", registration: "dcr" },
  },
  {
    name: "jam",
    title: "Jam",
    catalog: { group: "Developer tools", categories: ["Bug reporting"] },
    mcp: { url: "https://mcp.jam.dev/mcp", registration: "dcr" },
  },
  {
    // Jamie's Pro, Team and Enterprise plans have it.
    name: "jamie",
    title: "Jamie",
    catalog: { group: "Files and documents", categories: ["Meeting notes"] },
    mcp: { url: "https://mcp.meetjamie.ai/mcp", registration: "dcr" },
  },
  {
    // Agents run on the company's credits, taken per action (its pricing page),
    // and its pages don't call any tool free.
    name: "jasper",
    title: "Jasper",
    catalog: { group: "Marketing", categories: ["Content"] },
    mcp: {
      url: "https://mcp.jasper.ai/",
      registration: "dcr",
      paid: true,
    },
  },
  {
    // Needs the jortt MKB or Plus plan, and who connects is an administrator or
    // bookkeeper there.
    name: "jortt",
    title: "Jortt",
    catalog: { group: "Finance and accounting", categories: ["Accounting"] },
    mcp: { url: "https://mcp.jortt.nl/mcp", registration: "dcr" },
  },
  {
    name: "jotform",
    title: "Jotform",
    catalog: { group: "Forms and surveys", categories: ["Forms"] },
    mcp: { url: "https://mcp.jotform.com/", registration: "dcr" },
  },
  {
    // Needs a paid Juicebox plan. Leads its agents find, full profiles and
    // contact details each use up that plan's credits. Named as free are the
    // tools that return none of them and start nothing.
    name: "juicebox",
    title: "Juicebox",
    catalog: { group: "HR", categories: ["Recruiting"] },
    mcp: {
      url: "https://mcp.juicebox.ai/v1",
      registration: "dcr",
      paid: {
        except: [
          "get_agent_schema",
          "get_network",
          "get_schema",
          "get_sequence",
          "list_candidate_labels",
          "list_sequence_runs",
          "list_sequences",
          "preview_enrollment_cost",
        ],
      },
    },
  },
  {
    // Analyzing a page for test ideas, a change, uses an idea credit on the
    // free plan, by its page for that tool.
    name: "kameleoon",
    title: "Kameleoon",
    catalog: { group: "Data and analytics", categories: ["A/B testing"] },
    mcp: { url: "https://mcp.kameleoon.com/mcp", registration: "dcr" },
  },
  {
    // Needs a paid plan, Creator or Pro. A send is confirmed in Kit itself.
    name: "kit",
    title: "Kit",
    catalog: {
      group: "Marketing",
      categories: ["Email marketing", "Newsletters"],
    },
    mcp: { url: "https://app.kit.com/mcp", registration: "dcr" },
  },
  {
    // Klaviyo bills AI credits, one of its tools answers analytics questions,
    // and no page of its own says calls through the server are free.
    name: "klaviyo",
    title: "Klaviyo",
    catalog: {
      group: "Marketing",
      categories: ["Email marketing", "SMS marketing"],
    },
    mcp: {
      url: "https://mcp.klaviyo.com/mcp",
      registration: "dcr",
      paid: true,
    },
  },
  {
    // The server for accounts on kling.ai. Those on klingai.com, for China, have
    // their own, and an entry holds one address. Generating spends the account's
    // Kling credits. Those named are the connection check, which its plugin's
    // guide says uses none.
    name: "kling-ai",
    title: "Kling AI",
    catalog: {
      group: "Design and media",
      categories: ["Video generation", "Image generation"],
    },
    mcp: {
      url: "https://kling.ai/mcp/plugin",
      registration: "dcr",
      paid: { except: ["query_membership_and_credits", "who_am_i"] },
    },
  },
  {
    // Enriching leads spends the company's credits, also when a lead enters or
    // a campaign starts with enrichment on. Those named only read, and La
    // Growth Machine lists spending among what its write tools do.
    name: "la-growth-machine",
    title: "La Growth Machine",
    catalog: { group: "CRM", categories: ["Sales engagement"] },
    mcp: {
      url: "https://mcp.lagrowthmachine.com/",
      registration: "dcr",
      paid: {
        except: [
          "ask_your_outbound",
          "get_audience",
          "get_audience_leads",
          "get_bigquery_logs_guide",
          "get_campaign",
          "get_campaign_by_code",
          "get_campaign_leads_stats",
          "get_campaign_messages",
          "get_campaign_sequence",
          "get_campaign_stats",
          "get_campaign_steps",
          "get_conversation_messages",
          "get_conversations_to_reply",
          "get_credits",
          "get_enrich_result",
          "get_favourite_conversations",
          "get_lead_conversations",
          "get_lead_logs",
          "get_lead_message",
          "get_public_campaign_sequence",
          "get_sequence_graph_guide",
          "get_shared_campaign_sequence",
          "get_unread_conversations",
          "list_audiences",
          "list_campaigns",
          "list_identities",
          "list_identity_email_addresses",
          "list_lead_messages",
          "list_manual_tasks",
          "list_members",
          "list_public_campaigns",
          "list_workspaces",
          "preview_campaign_sequence",
          "search_conversations",
          "search_lead",
          "validate_campaign_sequence",
        ],
      },
    },
  },
  {
    // Translating and detecting a language use characters of the company's plan.
    // Lara's pricing page charges only for the text handed over, and those named
    // read lists and take none.
    name: "lara-translate",
    title: "Lara Translate",
    catalog: { group: "AI", categories: ["Translation"] },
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
  },
  {
    // Not for LaunchDarkly's EU or federal instances. Only starting an AI
    // evaluation costs, as AI runs (its pricing page), and that is no read.
    name: "launchdarkly",
    title: "LaunchDarkly",
    catalog: { group: "Developer tools", categories: ["Feature flags"] },
    mcp: { url: "https://mcp.launchdarkly.com/mcp", registration: "dcr" },
  },
  {
    // Full details, signals, financials and enrichment spend the company's
    // Leadfeeder credits; those named are the ones its help centre or plugin
    // says use none. Who connects needs Leadfeeder's right "Manage API keys
    // and use API".
    name: "leadfeeder",
    title: "Leadfeeder",
    catalog: { group: "CRM", categories: ["Sales intelligence"] },
    mcp: {
      url: "https://mcp.leadfeeder.com/mcp",
      registration: "dcr",
      paid: {
        except: [
          "get_account_info",
          "search_companies",
          "search_contacts",
          "search_web_visits",
          "get_icps",
          "get_buyer_personas",
          "get_company_icp_matches",
          "get_tags",
          "create_tag",
          "assign_tags_to_company",
          "get_lists",
          "add_company_to_lists",
        ],
      },
    },
  },
  {
    // AI page building and URL imports use AI credits (its pricing page), and
    // its tool pages don't say whether calls do.
    name: "leadpages",
    title: "Leadpages",
    catalog: { group: "Marketing", categories: ["Landing pages"] },
    mcp: {
      url: "https://mcp.leadpages.com/mcp",
      registration: "dcr",
      paid: true,
    },
  },
  {
    // A Leapsome admin turns MCP (beta) on first, and says who may connect.
    name: "leapsome",
    title: "Leapsome",
    catalog: { group: "HR", categories: ["HR"] },
    mcp: { url: "https://www.leapsome.com/mcp", registration: "dcr" },
  },
  {
    name: "leexi",
    title: "Leexi",
    catalog: { group: "Files and documents", categories: ["Meeting notes"] },
    mcp: { url: "https://api.leexi.ai/mcp", registration: "dcr" },
  },
  {
    name: "lemlist",
    title: "lemlist",
    catalog: { group: "CRM", categories: ["Sales engagement"] },
    mcp: { url: "https://app.lemlist.com/mcp", registration: "dcr" },
  },
  {
    name: "lightfield",
    title: "Lightfield",
    catalog: { group: "CRM", categories: ["CRM"] },
    mcp: { url: "https://mcp.lightfield.app/mcp", registration: "dcr" },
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
    // Lookups and searches spend the company's Lusha credits; those named are
    // the ones Lusha says are free.
    name: "lusha",
    title: "Lusha",
    catalog: { group: "CRM", categories: ["Sales intelligence"] },
    mcp: {
      url: "https://mcp.lusha.com/",
      registration: "dcr",
      paid: {
        except: [
          "prospecting_contact_filters",
          "prospecting_company_filters",
          "saved_searches_list",
          "lookalike_contact_filters",
          "lookalike_company_filters",
          "signals_contact_filters",
          "signals_company_filters",
          "recommendations_contacts_filters",
          "recommendations_companies_filters",
          "icp_filters_get",
          "icp_profiles_get",
          "icp_profile_create",
          "icp_profile_update",
          "icp_profile_status_set",
          "icp_profile_delete",
          "icp_suggestion_dismiss",
          "table_columns_catalog",
          "waterfall_status_get",
          "waterfall_settings_update",
          "account_usage",
        ],
      },
    },
  },
  {
    // Reads by default. In older workspaces an admin turns on creating and
    // editing studies.
    name: "lyssna",
    title: "Lyssna",
    catalog: { group: "Data and analytics", categories: ["User research"] },
    mcp: { url: "https://mcp.lyssna.com/mcp", registration: "dcr" },
  },
  {
    // Mapbox bills a company per API request, by its pricing page. Those named
    // work offline and send none, by its MCP server's page.
    name: "mapbox",
    title: "Mapbox",
    catalog: { group: "Developer tools", categories: ["Maps"] },
    mcp: {
      url: "https://mcp.mapbox.com/mcp",
      registration: "dcr",
      paid: {
        except: [
          "area_tool",
          "bbox_tool",
          "bearing_tool",
          "buffer_tool",
          "centroid_tool",
          "convex_tool",
          "destination_tool",
          "difference_tool",
          "distance_tool",
          "intersect_tool",
          "length_tool",
          "midpoint_tool",
          "nearest_point_on_line_tool",
          "nearest_point_tool",
          "points_within_polygon_tool",
          "simplify_tool",
          "union_tool",
        ],
      },
    },
  },
  {
    name: "marker-io",
    title: "Marker.io",
    catalog: { group: "Projects and tasks", categories: ["Bug reporting"] },
    mcp: { url: "https://connect.marker.io/mcp", registration: "dcr" },
  },
  {
    // Needs a Maze plan with its AI features, by its pricing page.
    name: "maze",
    title: "Maze",
    catalog: { group: "Data and analytics", categories: ["User research"] },
    mcp: { url: "https://connect.maze.co/mcp", registration: "dcr" },
  },
  {
    name: "meetgeek",
    title: "MeetGeek",
    catalog: { group: "Files and documents", categories: ["Meeting notes"] },
    mcp: { url: "https://mcp.meetgeek.ai/mcp", registration: "dcr" },
  },
  {
    // Needs a Meltwater MCP package in the subscription. API packages meter
    // documents and searches (its usage limits page), which doesn't say whether
    // the server's calls count.
    name: "meltwater",
    title: "Meltwater",
    catalog: { group: "Marketing", categories: ["Media monitoring"] },
    mcp: {
      url: "https://api.meltwater.com/v2/mcp",
      registration: "dcr",
      paid: true,
    },
  },
  {
    // Its AI features use AI credits (its account page), and its MCP page
    // doesn't say whether titles and summaries of diagrams do, so no tool is
    // named as free.
    name: "mermaid",
    title: "Mermaid",
    catalog: { group: "Design and media", categories: ["Diagrams"] },
    mcp: { url: "https://mcp.mermaid.ai/mcp", registration: "dcr", paid: true },
  },
  {
    // On every plan. Its AI credits are for the assistant and alt texts in its
    // app (its pricing page), neither of them a tool of the server's.
    name: "metricool",
    title: "Metricool",
    catalog: { group: "Marketing", categories: ["Social media"] },
    mcp: { url: "https://ai.metricool.com/mcp", registration: "dcr" },
  },
  {
    // On Enterprise plans a company admin turns MCP on at Miro first.
    name: "miro",
    title: "Miro",
    catalog: { group: "Design and media", categories: ["Whiteboard"] },
    mcp: { url: "https://mcp.miro.com/", registration: "dcr" },
  },
  {
    // The US region's server: the EU and India have their own, and an entry
    // holds one address. An organization admin turns MCP on for accounts from
    // before August 2026.
    name: "mixpanel",
    title: "Mixpanel",
    catalog: { group: "Data and analytics", categories: ["Product analytics"] },
    mcp: { url: "https://mcp.mixpanel.com/mcp", registration: "dcr" },
  },
  {
    // Needs a paid Mobbin plan.
    name: "mobbin",
    title: "Mobbin",
    catalog: { group: "Design and media", categories: ["Design inspiration"] },
    mcp: { url: "https://api.mobbin.com/mcp", registration: "dcr" },
  },
  {
    // Its docs: the server itself isn't metered, but having its agent triage or
    // troubleshoot an alert uses credits. Those named only read.
    name: "monte-carlo",
    title: "Monte Carlo",
    catalog: { group: "Data and analytics", categories: ["Data quality"] },
    mcp: {
      url: "https://mcp.getmontecarlo.com/mcp",
      registration: "dcr",
      paid: {
        except: [
          "get_agent_metadata",
          "get_agent_trace",
          "get_alerts",
          "get_asset_lineage",
          "get_monitors",
          "get_table",
          "get_use_case_tables",
          "search",
        ],
      },
    },
  },
  {
    // It only reads, and Moody's gives the company its access first. Its MCP page
    // doesn't say what a call costs, so none is named as free.
    name: "moodys",
    title: "Moody's",
    catalog: {
      group: "Finance and accounting",
      categories: ["Credit ratings"],
    },
    mcp: {
      url: "https://api.moodys.com/genai-ready-data/m1/mcp",
      registration: "dcr",
      paid: true,
    },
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
    // It only reads, and needs a licensed Morningstar account. Its developer docs
    // don't say what a call costs, so none is named as free.
    name: "morningstar",
    title: "Morningstar",
    catalog: {
      group: "Finance and accounting",
      categories: ["Market data", "Financial research"],
    },
    mcp: {
      url: "https://mcp.morningstar.com/mcp",
      registration: "dcr",
      paid: true,
    },
  },
  {
    // Moz calls this server a beta, for account owners only. Needs a Moz Data API
    // plan, whose monthly rows nearly every method uses, by its API docs.
    name: "moz-data",
    title: "Moz Data",
    catalog: { group: "Marketing", categories: ["SEO"] },
    mcp: {
      url: "https://api.moz.com/mcp/v1/data",
      registration: "dcr",
      paid: true,
    },
  },
  {
    // Needs Navattic's Startup plan or above.
    name: "navattic",
    title: "Navattic",
    catalog: { group: "Marketing", categories: ["Product demos"] },
    mcp: { url: "https://app.navattic.com/api/mcp", registration: "dcr" },
  },
  {
    // The US region's server; the EU region has its own, mcp.eu.newrelic.com. A
    // New Relic admin keeps New Relic MCP Server on, and each person's role
    // needs the right to read it. Its tool reference says most tools are
    // metered as compute, and doesn't say which aren't.
    name: "new-relic",
    title: "New Relic",
    catalog: { group: "Developer tools", categories: ["Observability"] },
    mcp: {
      url: "https://mcp.newrelic.com/mcp/",
      registration: "dcr",
      paid: true,
    },
  },
  {
    // Needs a plan with API access. Three tools spend the team's AI credits
    // (sections, manage_canvas, edit_workflow), by Noloco's MCP page, and all
    // three change the app.
    name: "noloco",
    title: "Noloco",
    catalog: { group: "Projects and tasks", categories: ["App builder"] },
    mcp: { url: "https://api.core.noloco.io/mcp", registration: "dcr" },
  },
  {
    name: "noota",
    title: "Noota",
    catalog: { group: "Files and documents", categories: ["Meeting notes"] },
    mcp: { url: "https://mcp.noota.io/mcp", registration: "dcr" },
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
    name: "oncehub",
    title: "OnceHub",
    catalog: { group: "Email and calendar", categories: ["Scheduling"] },
    mcp: { url: "https://my-mcp.oncehub.com/", registration: "dcr" },
  },
  {
    // The server of Opik Cloud. A company that hosts Opik has an address of its own.
    name: "opik",
    title: "Opik",
    catalog: { group: "Developer tools", categories: ["AI observability"] },
    mcp: { url: "https://www.comet.com/opik/api/v1/mcp", registration: "dcr" },
  },
  {
    // Its search server, for every O'Reilly member. The Expert server is an
    // add-on with an address of its own.
    name: "oreilly",
    title: "O'Reilly",
    catalog: { group: "Files and documents", categories: ["Training"] },
    mcp: {
      url: "https://api.oreilly.com/api/search/v1/mcp",
      registration: "dcr",
    },
  },
  {
    // The company's Outreach instance must have its MCP server enabled.
    name: "outreach",
    title: "Outreach",
    catalog: { group: "CRM", categories: ["Sales engagement"] },
    mcp: { url: "https://api.outreach.io/mcp", registration: "dcr" },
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
    // New prompts and projects draw on the plan's credits, and suggesting
    // topics or prompts on an hourly allowance (its tools page), which calls no
    // tool free.
    name: "peec-ai",
    title: "Peec AI",
    catalog: { group: "Marketing", categories: ["AI search"] },
    mcp: {
      url: "https://api.peec.ai/mcp",
      registration: "dcr",
      paid: true,
    },
  },
  {
    // It only reads. A company needs the Essentiel plan or above.
    name: "pennylane",
    title: "Pennylane",
    catalog: { group: "Finance and accounting", categories: ["Accounting"] },
    mcp: { url: "https://mcp.pennylane.com/mcp", registration: "dcr" },
  },
  {
    // Making media spends the account's Picsart credits. Its public pages don't
    // name its tools, so none is named as free.
    name: "picsart",
    title: "Picsart",
    catalog: {
      group: "Design and media",
      categories: ["Image generation", "Video generation"],
    },
    mcp: {
      url: "https://api.picsart.com/gen-ai/mcp",
      registration: "dcr",
      paid: true,
    },
  },
  {
    name: "pipe17",
    title: "Pipe17",
    catalog: { group: "Commerce", categories: ["Order management"] },
    mcp: { url: "https://mcp.pipe17.com/mcp", registration: "dcr" },
  },
  {
    name: "pipedrive",
    title: "Pipedrive",
    catalog: { group: "CRM", categories: ["CRM"] },
    mcp: { url: "https://mcp.pipedrive.ai/mcp", registration: "dcr" },
  },
  {
    name: "plain",
    title: "Plain",
    catalog: { group: "Support", categories: ["Help desk"] },
    mcp: { url: "https://mcp.plain.com/mcp", registration: "dcr" },
  },
  {
    name: "planable",
    title: "Planable",
    catalog: { group: "Marketing", categories: ["Social media"] },
    mcp: { url: "https://mcp.planable.io/mcp", registration: "dcr" },
  },
  {
    // PlanetScale's own address for insights alone. Its main server runs any
    // SQL on a database, which Grasp couldn't see inside.
    name: "planetscale",
    title: "PlanetScale",
    catalog: { group: "Developer tools", categories: ["Databases"] },
    mcp: {
      url: "https://mcp.pscale.dev/mcp/planetscale-insights-only",
      registration: "dcr",
    },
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
    // Needs a Pro, Team, or Max plan. Creating and revising a deck uses the
    // company's AI credits. Its MCP page doesn't say which tools are free, so
    // none is named as such.
    name: "plus-ai",
    title: "Plus AI",
    catalog: { group: "Design and media", categories: ["Presentations"] },
    mcp: { url: "https://mcp.plusai.com/", registration: "dcr", paid: true },
  },
  {
    // Its email tools need email turned on for the account. Its guide names no
    // charge for a tool.
    name: "poptin",
    title: "Poptin",
    catalog: { group: "Marketing", categories: ["Popups", "Email marketing"] },
    mcp: { url: "https://mcp.popt.in/mcp", registration: "dcr" },
  },
  {
    // The server's Code set, which only reads. The Minimal and Full sets can
    // run a collection, which sends any request to any address. Postman's EU
    // server takes only API keys. Plans meter API calls and AI credits, and its
    // pages don't say whether these count.
    name: "postman",
    title: "Postman",
    catalog: { group: "Developer tools", categories: ["API development"] },
    mcp: {
      url: "https://mcp.postman.com/code",
      registration: "dcr",
      paid: true,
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
    // No tool spends Spark credits, by Productboard's MCP docs. A Productboard
    // admin turns each group's tools that read and that write on or off.
    name: "productboard",
    title: "Productboard",
    catalog: {
      group: "Projects and tasks",
      categories: ["Product management"],
    },
    mcp: { url: "https://mcp.productboard.com/", registration: "dcr" },
  },
  {
    // Needs the Business or Enterprise plan. Their AI prompts are unlimited
    // (its pricing page).
    name: "publer",
    title: "Publer",
    catalog: { group: "Marketing", categories: ["Social media"] },
    mcp: { url: "https://mcp.publer.com/", registration: "dcr" },
  },
  {
    // For Pylon's US workspaces: its EU ones have a server of their own.
    name: "pylon",
    title: "Pylon",
    catalog: { group: "Support", categories: ["Help desk"] },
    mcp: { url: "https://mcp.usepylon.com/", registration: "dcr" },
  },
  {
    name: "quire",
    title: "Quire",
    catalog: { group: "Projects and tasks", categories: ["Task management"] },
    mcp: { url: "https://mcp.quire.app/mcp", registration: "dcr" },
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
    // In a Read AI workspace, an admin allows downloads of reports first.
    name: "read-ai",
    title: "Read AI",
    catalog: { group: "Files and documents", categories: ["Meeting notes"] },
    mcp: { url: "https://api.read.ai/mcp", registration: "dcr" },
  },
  {
    name: "readwise",
    title: "Readwise",
    catalog: { group: "Files and documents", categories: ["Reading"] },
    mcp: { url: "https://mcp2.readwise.io/mcp", registration: "dcr" },
  },
  {
    // Every search and every page it reads spends the company's Ref credits.
    name: "ref",
    title: "Ref",
    catalog: { group: "Developer tools", categories: ["Documentation search"] },
    mcp: { url: "https://api.ref.tools/mcp", registration: "dcr", paid: true },
  },
  {
    // Only creating a clips project, a change, uses something metered: the
    // Clips add-on's monthly allowance (its help center).
    name: "restream",
    title: "Restream",
    catalog: { group: "Design and media", categories: ["Live streaming"] },
    mcp: { url: "https://mcp.restream.io/mcp", registration: "dcr" },
  },
  {
    name: "richpanel",
    title: "Richpanel",
    catalog: { group: "Support", categories: ["Help desk"] },
    mcp: { url: "https://mcp.richpanel.com/mcp", registration: "dcr" },
  },
  {
    name: "rillet",
    title: "Rillet",
    catalog: { group: "Finance and accounting", categories: ["Accounting"] },
    mcp: { url: "https://api.rillet.com/mcp", registration: "dcr" },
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
    // Needs Riverside's Grow plan or higher, at no extra cost.
    name: "riverside",
    title: "Riverside",
    catalog: { group: "Design and media", categories: ["Video", "Audio"] },
    mcp: { url: "https://mcp.riverside.com/mcp", registration: "dcr" },
  },
  {
    // What it generates uses the plan's credits (its MCP page). It publishes no
    // list of tools, so none is named as free.
    name: "runway",
    title: "Runway",
    catalog: {
      group: "Design and media",
      categories: ["Image generation", "Video generation"],
    },
    mcp: {
      url: "https://mcp.runwayml.com/mcp",
      registration: "dcr",
      paid: true,
    },
  },
  {
    // The US region's server. The EU and Canada have their own, and an entry
    // holds one address. Every call draws on the organization's AI credits
    // from 1 February 2027, and questions to Samsara Assistant do already, by
    // the help center's Samsara MCP page.
    name: "samsara",
    title: "Samsara",
    catalog: { group: "Other", categories: ["Fleet management"] },
    mcp: {
      url: "https://mcp.samsara.com/v2/mcp",
      registration: "dcr",
      paid: true,
    },
  },
  {
    // Generating and transforming an image use AI credits, and no other tool
    // does, by its MCP page. Those named are its tools that only read. Those
    // Grasp never runs, by their names, aren't listed.
    name: "sanity",
    title: "Sanity",
    catalog: { group: "Design and media", categories: ["Content management"] },
    mcp: {
      url: "https://mcp.sanity.io/",
      registration: "dcr",
      paid: {
        except: [
          "assets_upload_status",
          "cors_origins_list",
          "documents_validate",
          "get_document",
          "get_project_studios",
          "get_schema",
          "list_datasets",
          "list_embeddings_indices",
          "list_organizations",
          "list_projects",
          "list_releases",
          "list_workspace_schemas",
          "media_library_get_document",
          "media_library_get_schema",
          "media_library_list",
          "media_library_list_asset_references",
          "media_library_query_documents",
          "query_documents",
          "read_docs",
          "schema_type_get",
          "search_docs",
          "usage_history_get",
          "usage_snapshot_get",
        ],
      },
    },
  },
  {
    name: "savvycal",
    title: "SavvyCal",
    catalog: { group: "Email and calendar", categories: ["Scheduling"] },
    mcp: { url: "https://savvycal.com/mcp", registration: "dcr" },
  },
  {
    // Each screenshot it renders counts towards the plan's quota, and nothing
    // else does, on ScreenshotOne's pricing page.
    name: "screenshotone",
    title: "ScreenshotOne",
    catalog: { group: "Developer tools", categories: ["Screenshots"] },
    mcp: {
      url: "https://mcp.screenshotone.com/",
      registration: "dcr",
      paid: { except: ["get-usage"] },
    },
  },
  {
    // Needs a plan with API units, which its reports spend (its MCP and API
    // units page). A few reports cost none, but one tool runs them all.
    name: "semrush",
    title: "Semrush",
    catalog: { group: "Marketing", categories: ["SEO"] },
    mcp: {
      url: "https://mcp.semrush.com/v2/mcp",
      registration: "dcr",
      paid: true,
    },
  },
  {
    // It wraps well over a hundred API methods, and its pages don't name every
    // tool. Sends use the company's plan, and checking an address is billed, by
    // its price page, so none is named as free.
    name: "sendpulse",
    title: "SendPulse",
    catalog: {
      group: "Marketing",
      categories: ["Email marketing", "Chatbots"],
    },
    mcp: {
      url: "https://mcp.sendpulse.com/mcp",
      registration: "dcr",
      paid: true,
    },
  },
  {
    name: "sentry",
    title: "Sentry",
    catalog: { group: "Developer tools", categories: ["Error monitoring"] },
    mcp: { url: "https://mcp.sentry.dev/mcp", registration: "dcr" },
  },
  {
    // A ShipBob admin gives each person its MCP permissions first. The server
    // is free by ShipBob's own FAQ; what costs is fulfilling the orders
    // created with it.
    name: "shipbob",
    title: "ShipBob",
    catalog: { group: "Commerce", categories: ["Order fulfillment"] },
    mcp: {
      url: "https://api.shipbob.com/developer-api/mcp",
      registration: "dcr",
    },
  },
  {
    name: "shortcut",
    title: "Shortcut",
    catalog: { group: "Projects and tasks", categories: ["Issue tracking"] },
    mcp: { url: "https://mcp.shortcut.com/mcp", registration: "dcr" },
  },
  {
    // Needs a subscription with API access. Calls spend the same data credits
    // as its API (its MCP page).
    name: "similarweb",
    title: "Similarweb",
    catalog: { group: "Data and analytics", categories: ["Market research"] },
    mcp: {
      url: "https://mcp.similarweb.com/",
      registration: "dcr",
      paid: true,
    },
  },
  {
    // Sleekplan's paid plans have it.
    name: "sleekplan",
    title: "Sleekplan",
    catalog: { group: "Support", categories: ["Product feedback"] },
    mcp: { url: "https://mcp.sleekplan.com/mcp", registration: "dcr" },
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
    // Needs a paid Smartlead plan. Fetching or finding emails of prospects,
    // and delivery tests, spend the company's credits. Those named are marked
    // "Read-only" on Smartlead's tools page, which marks spending apart; it says
    // the blacklist check and the spam score use no credits.
    name: "smartlead",
    title: "Smartlead",
    catalog: { group: "CRM", categories: ["Sales engagement"] },
    mcp: {
      url: "https://mcp.smartlead.ai/mcp",
      registration: "dcr",
      paid: {
        except: [
          "analyse_campaign_copy",
          "analyse_campaign_mailboxes",
          "bulk_fetch_email_messages",
          "check_campaign_blank_variables",
          "check_campaign_bounce_or_lead_quality",
          "check_email_accounts_dns",
          "check_mailbox_domain_deliverability",
          "check_signature_missing",
          "check_webhook_status",
          "check_whitelabel_domain_cname",
          "debug_email_account",
          "export_campaign_leads",
          "export_domain_block_list",
          "fetch_email_messages",
          "fetch_master_inbox_archived_emails",
          "fetch_master_inbox_assigned_me",
          "fetch_master_inbox_custom_view_emails",
          "fetch_master_inbox_important_emails",
          "fetch_master_inbox_reminders_emails",
          "fetch_master_inbox_replies",
          "fetch_master_inbox_scheduled_emails",
          "fetch_master_inbox_sent_emails",
          "fetch_master_inbox_snoozed_emails",
          "fetch_master_inbox_unread_replies",
          "fetch_master_inbox_untracked_replies",
          "get_all_clients",
          "get_all_leads",
          "get_analytics_campaign_list",
          "get_analytics_client_list",
          "get_campaign_analytics",
          "get_campaign_analytics_by_date",
          "get_campaign_by_id",
          "get_campaign_diagnostics",
          "get_campaign_email_accounts",
          "get_campaign_follow_up_reply_rate",
          "get_campaign_lead_message_history",
          "get_campaign_lead_overview",
          "get_campaign_lead_statistics",
          "get_campaign_lead_to_reply_time",
          "get_campaign_leads",
          "get_campaign_leads_before_first_reply",
          "get_campaign_leads_history",
          "get_campaign_mailbox_statistics",
          "get_campaign_overall_stats",
          "get_campaign_response_stats",
          "get_campaign_sending_volume_audit",
          "get_campaign_sequence_analytics",
          "get_campaign_sequences",
          "get_campaign_stats",
          "get_campaign_status_stats",
          "get_campaign_top_level_analytics_by_date",
          "get_campaign_variant_statistics",
          "get_campaign_webhook_summary",
          "get_campaign_webhooks",
          "get_campaigns",
          "get_campaigns_by_lead_id",
          "get_client_month_wise_count",
          "get_client_overall_stats",
          "get_current_account",
          "get_day_wise_overall_stats",
          "get_day_wise_overall_stats_by_sent_time",
          "get_day_wise_positive_reply_stats",
          "get_day_wise_positive_reply_stats_by_sent_time",
          "get_domain_block_list",
          "get_email_account_by_id",
          "get_email_accounts",
          "get_email_warmup_stats",
          "get_email_warmup_stats_batch",
          "get_global_leads",
          "get_key_info",
          "get_lead_by_email",
          "get_lead_categories",
          "get_lead_category_wise_response",
          "get_lead_list_leads",
          "get_lead_list_stats",
          "get_lead_overall_stats",
          "get_lead_sequence_details",
          "get_mailbox_domain_wise_health_metrics",
          "get_mailbox_name_wise_health_metrics",
          "get_mailbox_overall_stats",
          "get_mailbox_provider_wise_performance",
          "get_master_inbox_by_id",
          "get_master_inbox_unread_count",
          "get_overall_stats_v2",
          "get_team_board_overall_stats",
          "get_webhook",
          "investigate_lead",
          "list_webhook_deliveries",
          "list_webhook_event_types",
          "list_webhooks",
          "sd_check_blacklist",
          "sd_estimate_test",
          "sd_get_email_headers",
          "sd_get_email_trace",
          "sd_get_limits",
          "sd_get_report_summary",
          "sd_get_run",
          "sd_get_run_placement",
          "sd_get_run_report",
          "sd_get_test",
          "sd_get_test_history",
          "sd_list_folders",
          "sd_list_providers",
          "sd_list_run_emails",
          "sd_list_run_seeds",
          "sd_list_tests",
          "sd_spam_score",
          "sp_fetch_contacts_estimate",
          "sp_get_cities",
          "sp_get_company_autocomplete",
          "sp_get_contacts",
          "sp_get_countries",
          "sp_get_credit_ledger",
          "sp_get_credit_usage",
          "sp_get_credits",
          "sp_get_departments",
          "sp_get_domain_autocomplete",
          "sp_get_fetched_leads",
          "sp_get_head_counts",
          "sp_get_industries",
          "sp_get_job_title_autocomplete",
          "sp_get_keywords_autocomplete",
          "sp_get_levels",
          "sp_get_pending_count",
          "sp_get_recent_searches",
          "sp_get_reply_analytics",
          "sp_get_revenue_ranges",
          "sp_get_saved_searches",
          "sp_get_search_analytics",
          "sp_get_states",
          "sp_get_sub_industries",
          "sp_get_technologies",
          "sp_search_contacts",
          "ss_check_domains",
          "ss_get_order",
          "ss_get_vendors",
          "ss_search_domains",
          "ss_similar_domains",
          "sv_get_campaign_servers",
          "sv_get_server_health",
          "sv_list_servers",
        ],
      },
    },
  },
  {
    // A workspace starts read-only: a SmartSuite administrator sets MCP Access
    // to Read & Write before anything can be changed. Each person sets up
    // multi-factor authentication there first.
    name: "smartsuite",
    title: "SmartSuite",
    catalog: {
      group: "Projects and tasks",
      categories: ["Project management", "Database"],
    },
    mcp: { url: "https://app.smartsuite.com/v1/mcp", registration: "dcr" },
  },
  {
    // Snyk's default US region; its other regions have servers of their own.
    // Snyk turns on Evo for the company first. No call costs: its plans page
    // charges Evo per contributor, machine or assessment.
    name: "snyk-evo",
    title: "Evo by Snyk",
    catalog: { group: "Developer tools", categories: ["Security"] },
    mcp: { url: "https://evo.snyk.io/mcp", registration: "dcr" },
  },
  {
    // Stats and posts spend the workspace's MCP credits. Those named are the reads
    // its tools page marks as free.
    name: "sociality-io",
    title: "Sociality.io",
    catalog: { group: "Marketing", categories: ["Social media"] },
    mcp: {
      url: "https://api.sociality.io/mcp",
      registration: "dcr",
      paid: { except: ["social_accounts_list", "social_competitors_list"] },
    },
  },
  {
    name: "socket",
    title: "Socket",
    catalog: {
      group: "Developer tools",
      categories: ["Supply chain security"],
    },
    mcp: { url: "https://mcp.socket.dev/", registration: "dcr" },
  },
  {
    // Kensho, S&P Global's AI company, runs it. It only reads, and needs a
    // subscription to its LLM-ready API. Its docs don't say what a call costs, so
    // none is named as free.
    name: "sp-global",
    title: "S&P Global",
    catalog: {
      group: "Finance and accounting",
      categories: ["Market data", "Financial research"],
    },
    mcp: {
      url: "https://kfinance.kensho.com/integrations/mcp",
      registration: "dcr",
      paid: true,
    },
  },
  {
    // Its tools that change something (beta) stay off until a Spendesk admin or
    // account owner turns them on for the connection.
    name: "spendesk",
    title: "Spendesk",
    catalog: { group: "Finance and accounting", categories: ["Expenses"] },
    mcp: { url: "https://public-api.spendesk.com/v1/mcp", registration: "dcr" },
  },
  {
    // Needs Storylane's Starter plan or above.
    name: "storylane",
    title: "Storylane",
    catalog: { group: "Marketing", categories: ["Product demos"] },
    mcp: { url: "https://mcp.storylane.io/mcp", registration: "dcr" },
  },
  {
    // Needs Streak's Pro plan or above.
    name: "streak",
    title: "Streak",
    catalog: { group: "CRM", categories: ["CRM"] },
    mcp: { url: "https://api.streak.com/mcp", registration: "dcr" },
  },
  {
    // Changing designs needs an editor seat. Tools that generate designs or
    // images use Subframe Agent credits (its plans page). Those named only list
    // what is there.
    name: "subframe",
    title: "Subframe",
    catalog: { group: "Design and media", categories: ["Interface design"] },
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
  },
  {
    // Needs a paid plan or the trial. An Enterprise admin can turn it off.
    name: "sunsama",
    title: "Sunsama",
    catalog: {
      group: "Projects and tasks",
      categories: ["Calendar", "Task management"],
    },
    mcp: { url: "https://api.sunsama.com/mcp", registration: "dcr" },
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
    name: "supernormal",
    title: "Supernormal",
    catalog: { group: "Files and documents", categories: ["Meeting notes"] },
    mcp: { url: "https://api.supernormal.com/mcp", registration: "dcr" },
  },
  {
    // Enrichment and full profiles spend the company's Surfe credits, and
    // searches do past its allowance. Those named have the cost "Free" on
    // Surfe's tools page, the two that resolve a person or company included.
    name: "surfe",
    title: "Surfe",
    catalog: { group: "CRM", categories: ["Sales intelligence"] },
    mcp: {
      url: "https://mcp.surfe.com/v2/mcp",
      registration: "dcr",
      paid: {
        except: [
          "people_filters",
          "people_resolve",
          "people_enrich_get",
          "people_enrich_organization_list",
          "companies_filters",
          "companies_resolve",
          "lists_browse",
          "lists_get",
          "lists_create",
          "lists_query",
          "lists_update",
          "lists_lifecycle",
          "lists_copy",
          "lists_exceptions_get",
          "lists_exceptions_put",
          "lists_exceptions_remove",
          "lists_selection_get",
          "lists_rows_add",
          "lists_contacts_add",
          "lists_companies_add",
          "lists_contact_update",
          "account_status",
          "account_whoami",
        ],
      },
    },
  },
  {
    // Needs the AI Search Analytics, Pro, Peace of Mind or Enterprise plan.
    // What creates or generates content counts toward the plan's limits;
    // reading doesn't (its help article, which lists the tools): those named
    // only read.
    name: "surfer",
    title: "Surfer",
    catalog: { group: "Marketing", categories: ["SEO", "Content"] },
    mcp: {
      url: "https://mcp.surferseo.com/mcp",
      registration: "dcr",
      paid: {
        except: [
          "content_editor__get",
          "content_editor__list",
          "content__get",
          "content_score__get",
          "outline__get",
          "permalink__list",
          "seo_guidelines__get",
          "seo_guidelines__get_terms_coverage",
          "ai_search_guidelines__get",
          "ai_search_guidelines__list_facts",
          "ai_article__get",
          "ai_article__list",
          "ai_article__get_outline",
          "auto_optimize__get",
          "ai_tracker__list",
          "ai_tracker__get",
          "ai_tracker__get_summary",
          "ai_tracker__get_time_series",
          "ai_tracker__list_prompts",
          "ai_tracker__list_sources",
          "ai_tracker__list_brands",
          "ai_tracker__get_mention_gap",
          "recommendation__list",
          "workspace__list",
          "workspace__get",
          "brand__get",
          "custom_voice__list",
          "custom_voice__get",
          "content_template__list",
          "content_template__get",
        ],
      },
    },
  },
  {
    name: "sybill",
    title: "Sybill",
    catalog: { group: "CRM", categories: ["Conversation intelligence"] },
    mcp: { url: "https://mcp.sybill.ai/mcp", registration: "dcr" },
  },
  {
    // Rendering a draft, and creating or editing a Syren video, use credits;
    // its MCP page marks each tool that does. Those named are its tools that
    // only read.
    name: "synthesia",
    title: "Synthesia",
    catalog: { group: "Design and media", categories: ["Video generation"] },
    mcp: {
      url: "https://mcp.synthesia.io/mcp",
      registration: "dcr",
      paid: {
        except: [
          "get_brand_context",
          "get_video",
          "get_video_draft_status",
          "get_video_generation_status",
          "list_brand_kits",
          "list_styles",
          "list_templates",
          "search_videos",
          "syren_get_export_status",
          "syren_get_frame",
          "syren_get_publish_status",
          "syren_get_status",
          "syren_list_videos",
          "syren_show_video",
          "whoami",
        ],
      },
    },
  },
  {
    // Without Tactiq's Team plan it only lists and searches meetings.
    name: "tactiq",
    title: "Tactiq",
    catalog: { group: "Files and documents", categories: ["Meeting notes"] },
    mcp: { url: "https://mcp.tactiq.io/", registration: "dcr" },
  },
  {
    name: "tally",
    title: "Tally",
    catalog: { group: "Forms and surveys", categories: ["Forms"] },
    mcp: { url: "https://api.tally.so/mcp", registration: "dcr" },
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
    // Searching, reading, crawling, mapping and researching each spend API
    // credits, by Tavily's credits page.
    name: "tavily",
    title: "Tavily",
    catalog: { group: "AI", categories: ["Web search"] },
    mcp: {
      url: "https://mcp.tavily.com/mcp",
      registration: "dcr",
      paid: true,
    },
  },
  {
    // A Teamleader Orbit admin first gives the person's role the MCP read
    // right, and MCP write for changes.
    name: "teamleader-orbit",
    title: "Teamleader Orbit",
    catalog: {
      group: "Projects and tasks",
      categories: ["Project management", "Time tracking"],
    },
    mcp: { url: "https://api.orbit.teamleader.eu/mcp", registration: "dcr" },
  },
  {
    // A Teamtailor company admin turns MCP on first, among its add-on features.
    name: "teamtailor",
    title: "Teamtailor",
    catalog: { group: "HR", categories: ["Recruiting"] },
    mcp: { url: "https://mcp.teamtailor.com/mcp", registration: "dcr" },
  },
  {
    // Teamwork.com sells AI credits and its pages don't say which of this
    // server's tools use them, or name the tools, so each one asks first.
    name: "teamwork",
    title: "Teamwork.com",
    catalog: {
      group: "Projects and tasks",
      categories: ["Project management"],
    },
    mcp: {
      url: "https://mcp.ai.teamwork.com/",
      registration: "dcr",
      paid: true,
    },
  },
  {
    name: "timecamp",
    title: "TimeCamp",
    catalog: { group: "Projects and tasks", categories: ["Time tracking"] },
    mcp: { url: "https://mcp.timecamp.com/mcp", registration: "dcr" },
  },
  {
    name: "todoist",
    title: "Todoist",
    catalog: { group: "Projects and tasks", categories: ["Task management"] },
    mcp: { url: "https://ai.todoist.net/mcp", registration: "dcr" },
  },
  {
    // Needs the Premium or Enterprise plan.
    name: "trainual",
    title: "Trainual",
    catalog: { group: "Files and documents", categories: ["Training"] },
    mcp: { url: "https://mcp.trainual.com/", registration: "dcr" },
  },
  {
    // It only reads, and each request uses credits of the company's plan, by its
    // support page on credits.
    name: "twelve-data",
    title: "Twelve Data",
    catalog: { group: "Finance and accounting", categories: ["Market data"] },
    mcp: {
      url: "https://mcp.twelvedata.com/mcp",
      registration: "dcr",
      paid: true,
    },
  },
  {
    // Generating a component spends the company's AI credits, and a free account
    // gets two components' code a day. 21st.dev's pricing page calls those named
    // free or unlimited on every plan. An ID starts with a letter.
    name: "twenty-first-dev",
    title: "21st.dev",
    catalog: { group: "Design and media", categories: ["UI components"] },
    mcp: {
      url: "https://21st.dev/api/mcp",
      registration: "dcr",
      paid: { except: ["search", "get_inspiration", "search_logo"] },
    },
  },
  {
    name: "typefully",
    title: "Typefully",
    catalog: { group: "Marketing", categories: ["Social media"] },
    mcp: { url: "https://mcp.typefully.com/mcp", registration: "dcr" },
  },
  {
    // Needs the Enterprise plan with the AI Connectors add-on.
    name: "udemy-business",
    title: "Udemy Business",
    catalog: { group: "Files and documents", categories: ["Training"] },
    mcp: { url: "https://api.udemy.com/mcp", registration: "dcr" },
  },
  {
    // Each page it processes is billed, on Unstructured's billing page. Its docs
    // don't say which tools are free, so none is named as such.
    name: "unstructured",
    title: "Unstructured",
    catalog: {
      group: "Files and documents",
      categories: ["Document processing"],
    },
    mcp: {
      url: "https://mcp.transform.unstructured.io/",
      registration: "dcr",
      paid: true,
    },
  },
  {
    name: "unthread",
    title: "Unthread",
    catalog: { group: "Support", categories: ["Help desk"] },
    mcp: { url: "https://app.unthread.io/api/mcp", registration: "dcr" },
  },
  {
    name: "uptimerobot",
    title: "UptimeRobot",
    catalog: { group: "Developer tools", categories: ["Uptime monitoring"] },
    mcp: { url: "https://mcp.uptimerobot.com/mcp", registration: "dcr" },
  },
  {
    // Userpilot sells credits for its AI, and its pages don't say whether calls
    // use them.
    name: "userpilot",
    title: "Userpilot",
    catalog: { group: "Data and analytics", categories: ["Product analytics"] },
    mcp: {
      url: "https://mcp.userpilot.io/mcp",
      registration: "dcr",
      paid: true,
    },
  },
  {
    // Starting a chat and sending it a message, both changes, spend v0 credits.
    // The tools that read generate nothing.
    name: "v0",
    title: "v0",
    catalog: { group: "Developer tools", categories: ["App builder"] },
    mcp: { url: "https://v0.app/api/mcp", registration: "dcr" },
  },
  {
    // Serves accounts in Vapi's US region only. Placing a call and running a
    // simulation, both changes, are billed.
    name: "vapi",
    title: "Vapi",
    catalog: { group: "AI", categories: ["Voice agents"] },
    mcp: { url: "https://mcp.vapi.ai/mcp", registration: "dcr" },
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
  {
    // Weglot's plans are metered by translated words, and its pages list the
    // tools without saying which are free, so none is named as such.
    name: "weglot",
    title: "Weglot",
    catalog: { group: "Other", categories: ["Website translation"] },
    mcp: {
      url: "https://mcp.weglot.com/",
      registration: "dcr",
      paid: true,
    },
  },
  {
    // Reading works on every plan; building reports depends on it.
    name: "whatagraph",
    title: "Whatagraph",
    catalog: { group: "Data and analytics", categories: ["Marketing reports"] },
    mcp: { url: "https://mcp.whatagraph.com/mcp", registration: "dcr" },
  },
  {
    name: "workable",
    title: "Workable",
    catalog: { group: "HR", categories: ["Recruiting", "HR"] },
    mcp: { url: "https://mcp.workable.com/mcp", registration: "dcr" },
  },
  {
    // Every search, page read and research request is billed, on You.com's
    // pricing page. Its docs don't say which tools of this address are free, so
    // none is named as such.
    name: "you-com",
    title: "You.com",
    catalog: { group: "Data and analytics", categories: ["Web search"] },
    mcp: { url: "https://api.you.com/mcp", registration: "dcr", paid: true },
  },
  {
    // Enrichment and research spend the company's ZoomInfo credits. Those
    // named are free on ZoomInfo's tools page, searches and lookups included,
    // or, for browsing engagements, in its plugin.
    name: "zoominfo",
    title: "ZoomInfo",
    catalog: { group: "CRM", categories: ["Sales intelligence"] },
    mcp: {
      url: "https://mcp.zoominfo.com/mcp",
      registration: "dcr",
      paid: {
        except: [
          "search_companies",
          "search_contacts",
          "lookup",
          "find_similar_companies",
          "find_similar_contacts",
          "get_recommended_contacts",
          "browse_engagements",
          "get_gtm_context",
        ],
      },
    },
  },
];
