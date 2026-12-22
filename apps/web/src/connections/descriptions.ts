import { i18n } from "@lingui/core";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";

// What Grasp's own connectors are for, in the web's words: connect sends
// no description for the release's connectors, those that call their app's
// own API (`native`) and those that serve their vendor's MCP server
// (`connector`). Each reads in the person's language, as a short tagline
// (a few words, never the app's name, no closing period). Keyed by the
// catalog's source, then the connector's id, as the catalog names it. A
// connector made from a URL has an id no release takes, and so none. One
// of the release may have none either: lists word it by its category, and
// its page by a general sentence (integration-facts.ts).

/** A tagline of Grasp's own: shown in the page's language, matched in English too. */
interface OwnDescription {
  words: MessageDescriptor;
  /**
   * The same tagline in English, which matching reads in every language:
   * people often search in English whatever their page's language. Written out
   * because a production build keeps only a message's id.
   */
  english: string;
}

const tagline = (
  words: MessageDescriptor,
  english: string
): OwnDescription => ({ words, english });

/** Grasp's own connectors' taglines, by source, then id. */
export const ownDescriptions: Readonly<
  Partial<Record<string, Readonly<Partial<Record<string, OwnDescription>>>>>
> = {
  native: {
    microsoft: tagline(
      msg`Outlook email and calendar, OneDrive and SharePoint files`,
      "Outlook email and calendar, OneDrive and SharePoint files"
    ),
    google: tagline(
      msg`Gmail, Google Calendar, and Drive files`,
      "Gmail, Google Calendar, and Drive files"
    ),
    bouwmakers: tagline(
      msg`Look up construction projects, invoices, and orders`,
      "Look up construction projects, invoices, and orders"
    ),
    "e-boekhouden": tagline(
      msg`Look up ledger balances, journal entries, and contacts`,
      "Look up ledger balances, journal entries, and contacts"
    ),
    sevdesk: tagline(
      msg`Look up contacts, orders, receipts, and transactions`,
      "Look up contacts, orders, receipts, and transactions"
    ),
  },
  connector: {
    agorapulse: tagline(
      msg`Plan social posts and answer comments`,
      "Plan social posts and answer comments"
    ),
    airops: tagline(
      msg`Create content for AI search visibility`,
      "Create content for AI search visibility"
    ),
    algolia: tagline(
      msg`Check search results, rankings, and analytics`,
      "Check search results, rankings, and analytics"
    ),
    apollo: tagline(
      msg`Find prospects and run sales sequences`,
      "Find prospects and run sales sequences"
    ),
    ashby: tagline(
      msg`Review candidates, interviews, and hiring pipelines`,
      "Review candidates, interviews, and hiring pipelines"
    ),
    attentive: tagline(
      msg`Look up text and email campaign results`,
      "Look up text and email campaign results"
    ),
    attio: tagline(
      msg`Manage contacts, deals, and pipelines`,
      "Manage contacts, deals, and pipelines"
    ),
    avoma: tagline(
      msg`Look up meetings, notes, and call insights`,
      "Look up meetings, notes, and call insights"
    ),
    aweber: tagline(
      msg`Write newsletters and manage email subscribers`,
      "Write newsletters and manage email subscribers"
    ),
    axiom: tagline(
      msg`Query logs, traces, and metrics`,
      "Query logs, traces, and metrics"
    ),
    beehiiv: tagline(
      msg`Write newsletters and track their growth`,
      "Write newsletters and track their growth"
    ),
    bitly: tagline(
      msg`Shorten links and see their clicks`,
      "Shorten links and see their clicks"
    ),
    // Lookups spend records of the company's Blitz plan, its searches too,
    // which the tool rules class as plain reads: said where it is picked.
    blitz: tagline(
      msg`Look up companies and contacts, billed per record`,
      "Look up companies and contacts, billed per record"
    ),
    buffer: tagline(
      msg`Draft and schedule social media posts`,
      "Draft and schedule social media posts"
    ),
    buildkite: tagline(
      msg`Check builds, logs, and test failures`,
      "Check builds, logs, and test failures"
    ),
    canny: tagline(
      msg`Track product feedback, ideas, and changelogs`,
      "Track product feedback, ideas, and changelogs"
    ),
    chatbase: tagline(
      msg`Manage AI support agents and help desk tickets`,
      "Manage AI support agents and help desk tickets"
    ),
    circleci: tagline(
      msg`Find failed runs and rerun workflows`,
      "Find failed runs and rerun workflows"
    ),
    clarify: tagline(
      msg`Keep deals, meetings, and tasks up to date`,
      "Keep deals, meetings, and tasks up to date"
    ),
    clay: tagline(
      msg`Enrich companies and contacts from many sources`,
      "Enrich companies and contacts from many sources"
    ),
    clickhouse: tagline(
      msg`Query databases and check service costs`,
      "Query databases and check service costs"
    ),
    close: tagline(
      msg`Track leads, calls, and sales emails`,
      "Track leads, calls, and sales emails"
    ),
    "common-room": tagline(
      msg`Spot buying signals across your accounts`,
      "Spot buying signals across your accounts"
    ),
    context7: tagline(
      msg`Look up current docs for code libraries`,
      "Look up current docs for code libraries"
    ),
    dagster: tagline(
      msg`Check pipeline runs, logs, and data assets`,
      "Check pipeline runs, logs, and data assets"
    ),
    databox: tagline(
      msg`Look up business metrics across your data sources`,
      "Look up business metrics across your data sources"
    ),
    dub: tagline(
      msg`Create short links and track clicks`,
      "Create short links and track clicks"
    ),
    enterpret: tagline(
      msg`Explore customer feedback from every channel`,
      "Explore customer feedback from every channel"
    ),
    factorial: tagline(
      msg`Clock in, request time off, and look up colleagues`,
      "Clock in, request time off, and look up colleagues"
    ),
    fathom: tagline(
      msg`Find call summaries, transcripts, and action items`,
      "Find call summaries, transcripts, and action items"
    ),
    featurebase: tagline(
      msg`Manage feedback, support conversations, and help articles`,
      "Manage feedback, support conversations, and help articles"
    ),
    fellow: tagline(
      msg`Look up meeting notes, action items, and agendas`,
      "Look up meeting notes, action items, and agendas"
    ),
    fireflies: tagline(
      msg`Search meeting transcripts and summaries`,
      "Search meeting transcripts and summaries"
    ),
    folk: tagline(
      msg`Keep track of contacts and relationships`,
      "Keep track of contacts and relationships"
    ),
    frase: tagline(
      msg`Research, write, and optimize search content`,
      "Research, write, and optimize search content"
    ),
    fullenrich: tagline(
      msg`Find work emails and phone numbers`,
      "Find work emails and phone numbers"
    ),
    gem: tagline(
      msg`Source, review, and track candidates`,
      "Source, review, and track candidates"
    ),
    getresponse: tagline(
      msg`Draft newsletters and manage email contacts`,
      "Draft newsletters and manage email contacts"
    ),
    github: tagline(
      msg`Work with code, issues, and pull requests`,
      "Work with code, issues, and pull requests"
    ),
    gitlab: tagline(
      msg`Work with issues, merge requests, and pipelines`,
      "Work with issues, merge requests, and pipelines"
    ),
    grain: tagline(
      msg`Review recorded meetings and their summaries`,
      "Review recorded meetings and their summaries"
    ),
    granola: tagline(
      msg`Review and search meeting notes`,
      "Review and search meeting notes"
    ),
    harmonic: tagline(
      msg`Research startups and the people behind them`,
      "Research startups and the people behind them"
    ),
    "help-scout": tagline(
      msg`Search support conversations, customers, and reports`,
      "Search support conversations, customers, and reports"
    ),
    honeybadger: tagline(
      msg`Look up app errors, outages, and events`,
      "Look up app errors, outages, and events"
    ),
    honeycomb: tagline(
      msg`Query production data and review SLOs`,
      "Query production data and review SLOs"
    ),
    hootsuite: tagline(
      msg`Plan social posts and check their results`,
      "Plan social posts and check their results"
    ),
    humaans: tagline(
      msg`Manage employee records, time off, and documents`,
      "Manage employee records, time off, and documents"
    ),
    jam: tagline(
      msg`Read bug recordings, console logs, and network requests`,
      "Read bug recordings, console logs, and network requests"
    ),
    jamie: tagline(
      msg`Search meeting notes, transcripts, and tasks`,
      "Search meeting notes, transcripts, and tasks"
    ),
    jasper: tagline(
      msg`Write marketing content in your brand voice`,
      "Write marketing content in your brand voice"
    ),
    // What it finds uses up the credits of the company's Juicebox plan: said
    // where it is picked, as Blitz's is.
    juicebox: tagline(
      msg`Find candidates and run outreach sequences with plan credits`,
      "Find candidates and run outreach sequences with plan credits"
    ),
    kameleoon: tagline(
      msg`Set up A/B tests and read their results`,
      "Set up A/B tests and read their results"
    ),
    kit: tagline(
      msg`Draft email broadcasts and manage subscribers`,
      "Draft email broadcasts and manage subscribers"
    ),
    klaviyo: tagline(
      msg`Build email campaigns and analyze their results`,
      "Build email campaigns and analyze their results"
    ),
    "la-growth-machine": tagline(
      msg`Run outreach across LinkedIn, email, and calls`,
      "Run outreach across LinkedIn, email, and calls"
    ),
    launchdarkly: tagline(
      msg`Manage feature flags, rollouts, and experiments`,
      "Manage feature flags, rollouts, and experiments"
    ),
    leadfeeder: tagline(
      msg`See which companies visit your website`,
      "See which companies visit your website"
    ),
    leadpages: tagline(
      msg`Build landing pages and review their leads`,
      "Build landing pages and review their leads"
    ),
    leapsome: tagline(
      msg`Look up goals, reviews, feedback, and absences`,
      "Look up goals, reviews, feedback, and absences"
    ),
    leexi: tagline(
      msg`Search calls, summaries, and follow-up tasks`,
      "Search calls, summaries, and follow-up tasks"
    ),
    lemlist: tagline(
      msg`Automate personalized cold outreach`,
      "Automate personalized cold outreach"
    ),
    lightfield: tagline(
      msg`Look up and update accounts and opportunities`,
      "Look up and update accounts and opportunities"
    ),
    linear: tagline(
      msg`Track issues, cycles, and team projects`,
      "Track issues, cycles, and team projects"
    ),
    lusha: tagline(
      msg`Find business contacts and buying signals`,
      "Find business contacts and buying signals"
    ),
    lyssna: tagline(
      msg`Search user research and draft new studies`,
      "Search user research and draft new studies"
    ),
    mapbox: tagline(
      msg`Find places, directions, and travel times`,
      "Find places, directions, and travel times"
    ),
    maze: tagline(
      msg`Look up research studies, results, and transcripts`,
      "Look up research studies, results, and transcripts"
    ),
    meetgeek: tagline(
      msg`Read meeting summaries, highlights, and analytics`,
      "Read meeting summaries, highlights, and analytics"
    ),
    meltwater: tagline(
      msg`Search news and social media mentions`,
      "Search news and social media mentions"
    ),
    metricool: tagline(
      msg`Schedule social posts and compare their results`,
      "Schedule social posts and compare their results"
    ),
    mixpanel: tagline(
      msg`Analyze product usage, funnels, and retention`,
      "Analyze product usage, funnels, and retention"
    ),
    "monte-carlo": tagline(
      msg`Check data alerts, tables, and lineage`,
      "Check data alerts, tables, and lineage"
    ),
    navattic: tagline(
      msg`Build interactive demos and see how they perform`,
      "Build interactive demos and see how they perform"
    ),
    "new-relic": tagline(
      msg`Analyze errors, logs, alerts, and performance`,
      "Analyze errors, logs, alerts, and performance"
    ),
    noota: tagline(
      msg`Search and summarize recorded calls and meetings`,
      "Search and summarize recorded calls and meetings"
    ),
    notion: tagline(
      msg`Search and update pages, wikis, and databases`,
      "Search and update pages, wikis, and databases"
    ),
    outreach: tagline(
      msg`Engage prospects and keep deals moving`,
      "Engage prospects and keep deals moving"
    ),
    "peec-ai": tagline(
      msg`Track brand visibility in AI answers`,
      "Track brand visibility in AI answers"
    ),
    pipedrive: tagline(
      msg`Track deals, leads, and sales activities`,
      "Track deals, leads, and sales activities"
    ),
    plain: tagline(
      msg`Work through customer support threads`,
      "Work through customer support threads"
    ),
    planable: tagline(
      msg`Draft social posts for team review`,
      "Draft social posts for team review"
    ),
    planetscale: tagline(
      msg`Find slow queries, errors, and schema improvements`,
      "Find slow queries, errors, and schema improvements"
    ),
    postman: tagline(
      msg`Look up API collections, requests, and environments`,
      "Look up API collections, requests, and environments"
    ),
    publer: tagline(
      msg`Schedule social posts and track performance`,
      "Schedule social posts and track performance"
    ),
    pylon: tagline(
      msg`Manage support issues, accounts, and help articles`,
      "Manage support issues, accounts, and help articles"
    ),
    "read-ai": tagline(
      msg`Search past meetings and their reports`,
      "Search past meetings and their reports"
    ),
    richpanel: tagline(
      msg`Answer and assign online store support tickets`,
      "Answer and assign online store support tickets"
    ),
    semrush: tagline(
      msg`Research keywords, backlinks, and competitors`,
      "Research keywords, backlinks, and competitors"
    ),
    sentry: tagline(
      msg`Inspect errors, stack traces, and releases`,
      "Inspect errors, stack traces, and releases"
    ),
    canva: tagline(
      msg`Create, review, and update team designs`,
      "Create, review, and update team designs"
    ),
    similarweb: tagline(
      msg`Compare website traffic and market trends`,
      "Compare website traffic and market trends"
    ),
    sleekplan: tagline(
      msg`Sort feedback, plan the roadmap, and share updates`,
      "Sort feedback, plan the roadmap, and share updates"
    ),
    smartlead: tagline(
      msg`Run cold email campaigns and handle replies`,
      "Run cold email campaigns and handle replies"
    ),
    "snyk-evo": tagline(
      msg`Review AI assets, policies, and security issues`,
      "Review AI assets, policies, and security issues"
    ),
    socket: tagline(
      msg`Check open source packages for security risks`,
      "Check open source packages for security risks"
    ),
    storylane: tagline(
      msg`Create, share, and analyze product demos`,
      "Create, share, and analyze product demos"
    ),
    streak: tagline(
      msg`Manage deals and pipelines from Gmail`,
      "Manage deals and pipelines from Gmail"
    ),
    supernormal: tagline(
      msg`Look up meetings and group them into projects`,
      "Look up meetings and group them into projects"
    ),
    surfe: tagline(
      msg`Find and enrich business contacts and companies`,
      "Find and enrich business contacts and companies"
    ),
    surfer: tagline(
      msg`Write and optimize articles for search`,
      "Write and optimize articles for search"
    ),
    sybill: tagline(
      msg`Ask about sales calls and deals`,
      "Ask about sales calls and deals"
    ),
    tactiq: tagline(
      msg`Find meetings, transcripts, and exact quotes`,
      "Find meetings, transcripts, and exact quotes"
    ),
    teamtailor: tagline(
      msg`Manage jobs, applications, and candidates`,
      "Manage jobs, applications, and candidates"
    ),
    typefully: tagline(
      msg`Draft and schedule posts and threads`,
      "Draft and schedule posts and threads"
    ),
    unthread: tagline(
      msg`Track support tickets from Slack and Teams`,
      "Track support tickets from Slack and Teams"
    ),
    uptimerobot: tagline(
      msg`Check uptime, incidents, and response times`,
      "Check uptime, incidents, and response times"
    ),
    userpilot: tagline(
      msg`Explore product usage and draft user surveys`,
      "Explore product usage and draft user surveys"
    ),
    v0: tagline(
      msg`Build and edit web apps by describing them`,
      "Build and edit web apps by describing them"
    ),
    vapi: tagline(
      msg`Build voice assistants and review their calls`,
      "Build voice assistants and review their calls"
    ),
    whatagraph: tagline(
      msg`Review marketing performance and build reports`,
      "Review marketing performance and build reports"
    ),
    workable: tagline(
      msg`Manage jobs, candidates, and employee records`,
      "Manage jobs, candidates, and employee records"
    ),
    zoominfo: tagline(
      msg`Research companies, contacts, and buyer intent`,
      "Research companies, contacts, and buyer intent"
    ),
    "superhuman-mail": tagline(
      msg`Search, draft, and send email, and plan meetings`,
      "Search, draft, and send email, and plan meetings"
    ),
    calendly: tagline(
      msg`Book meetings and manage event types and availability`,
      "Book meetings and manage event types and availability"
    ),
    fastmail: tagline(
      msg`Search and organize email, contacts, and calendars`,
      "Search and organize email, contacts, and calendars"
    ),
    "cal-com": tagline(
      msg`Manage bookings, event types, and schedules`,
      "Manage bookings, event types, and schedules"
    ),
    morgen: tagline(
      msg`Plan the day across calendars and task lists`,
      "Plan the day across calendars and task lists"
    ),
    savvycal: tagline(
      msg`Find open times, book meetings, and manage scheduling links`,
      "Find open times, book meetings, and manage scheduling links"
    ),
    agentmail: tagline(
      msg`Give agents inboxes of their own to send and receive email`,
      "Give agents inboxes of their own to send and receive email"
    ),
    amie: tagline(
      msg`Manage calendar events, to-dos, and meeting notes`,
      "Manage calendar events, to-dos, and meeting notes"
    ),
    nylas: tagline(
      msg`Read and send email and manage calendars across providers`,
      "Read and send email and manage calendars across providers"
    ),
    vimcal: tagline(
      msg`Find free time and schedule across time zones`,
      "Find free time and schedule across time zones"
    ),
    miro: tagline(
      msg`Read team boards and create diagrams and docs on them`,
      "Read team boards and create diagrams and docs on them"
    ),
    lucid: tagline(
      msg`Search, summarize, and create diagrams`,
      "Search, summarize, and create diagrams"
    ),
    brandfetch: tagline(
      msg`Look up any company's logos, colors, and fonts`,
      "Look up any company's logos, colors, and fonts"
    ),
    brightcove: tagline(
      msg`Manage videos and playlists and analyze their performance`,
      "Manage videos and playlists and analyze their performance"
    ),
    contentful: tagline(
      msg`Find, edit, and publish content for websites and apps`,
      "Find, edit, and publish content for websites and apps"
    ),
    descript: tagline(
      msg`Import, transcribe, and edit video and audio`,
      "Import, transcribe, and edit video and audio"
    ),
    framer: tagline(
      msg`Design, edit, and publish website pages`,
      "Design, edit, and publish website pages"
    ),
    frontify: tagline(
      msg`Find brand guidelines, assets, and templates`,
      "Find brand guidelines, assets, and templates"
    ),
    jotform: tagline(
      msg`Build forms and analyze their submissions`,
      "Build forms and analyze their submissions"
    ),
    mermaid: tagline(
      msg`Find, create, and update diagrams`,
      "Find, create, and update diagrams"
    ),
    mobbin: tagline(
      msg`Find design inspiration in real app and website screens`,
      "Find design inspiration in real app and website screens"
    ),
    "plus-ai": tagline(
      msg`Create presentations from a prompt and refine them`,
      "Create presentations from a prompt and refine them"
    ),
    restream: tagline(
      msg`Schedule livestreams and analyze viewers and chat`,
      "Schedule livestreams and analyze viewers and chat"
    ),
    riverside: tagline(
      msg`Search transcripts, edit recordings, and create clips`,
      "Search transcripts, edit recordings, and create clips"
    ),
    runway: tagline(
      msg`Generate images, video, and audio`,
      "Generate images, video, and audio"
    ),
    sanity: tagline(
      msg`Search, edit, and publish structured content`,
      "Search, edit, and publish structured content"
    ),
    subframe: tagline(
      msg`Design and edit app screens and components`,
      "Design and edit app screens and components"
    ),
    synthesia: tagline(
      msg`Create videos with AI avatars from a script`,
      "Create videos with AI avatars from a script"
    ),
    tally: tagline(
      msg`Create and edit forms and analyze responses`,
      "Create and edit forms and analyze responses"
    ),
    "superhuman-docs": tagline(
      msg`Read and update docs and tables, formerly Coda`,
      "Read and update docs and tables, formerly Coda"
    ),
    pandadoc: tagline(
      msg`Create documents, send them for signature, and track them`,
      "Create documents, send them for signature, and track them"
    ),
    docsend: tagline(
      msg`Read documents and spaces, and see who viewed them`,
      "Read documents and spaces, and see who viewed them"
    ),
    slite: tagline(
      msg`Search, write, and organize the team's knowledge base`,
      "Search, write, and organize the team's knowledge base"
    ),
    egnyte: tagline(
      msg`Search and summarize the company's files`,
      "Search and summarize the company's files"
    ),
    readwise: tagline(
      msg`Search highlights and saved articles`,
      "Search highlights and saved articles"
    ),
    tana: tagline(
      msg`Search notes, meetings, and tasks, and save new ones`,
      "Search notes, meetings, and tasks, and save new ones"
    ),
    nuclino: tagline(
      msg`Search, create, and update pages of the team's wiki`,
      "Search, create, and update pages of the team's wiki"
    ),
    trainual: tagline(
      msg`Look up training, processes, and who completed them`,
      "Look up training, processes, and who completed them"
    ),
    "process-street": tagline(
      msg`Run workflows, assign tasks, and see where each one stands`,
      "Run workflows, assign tasks, and see where each one stands"
    ),
    "better-proposals": tagline(
      msg`Create and manage business proposals`,
      "Create and manage business proposals"
    ),
    "craft-io": tagline(
      msg`Manage roadmaps, product plans, and customer feedback`,
      "Manage roadmaps, product plans, and customer feedback"
    ),
    getaccept: tagline(
      msg`Build deal rooms, track proposals, and chase signatures`,
      "Build deal rooms, track proposals, and chase signatures"
    ),
    qwilr: tagline(
      msg`Create sales proposals and see how buyers respond`,
      "Create sales proposals and see how buyers respond"
    ),
    supademo: tagline(
      msg`Edit, personalize, and analyze interactive product demos`,
      "Edit, personalize, and analyze interactive product demos"
    ),
    "ringcentral-chat": tagline(
      msg`Read and post team messages, notes, and tasks`,
      "Read and post team messages, notes, and tasks"
    ),
    "ringcentral-phone": tagline(
      msg`Look up calls, voicemail, and faxes, and send texts`,
      "Look up calls, voicemail, and faxes, and send texts"
    ),
    quo: tagline(
      msg`Read calls and texts, and reply to contacts`,
      "Read calls and texts, and reply to contacts"
    ),
    bird: tagline(
      msg`Message customers by email, SMS, and WhatsApp`,
      "Message customers by email, SMS, and WhatsApp"
    ),
    infobip: tagline(
      msg`Send SMS, RCS, and Viber messages and check their delivery`,
      "Send SMS, RCS, and Viber messages and check their delivery"
    ),
    plivo: tagline(
      msg`Send texts, place calls, and manage phone numbers`,
      "Send texts, place calls, and manage phone numbers"
    ),
    baremetrics: tagline(
      msg`Track recurring revenue, trials, and churn`,
      "Track recurring revenue, trials, and churn"
    ),
    chartmogul: tagline(
      msg`Analyze recurring revenue, retention, and customers`,
      "Analyze recurring revenue, retention, and customers"
    ),
    digits: tagline(
      msg`Read financial statements and categorize transactions`,
      "Read financial statements and categorize transactions"
    ),
    expensify: tagline(
      msg`Search expenses and reports, and summarize spending`,
      "Search expenses and reports, and summarize spending"
    ),
    holded: tagline(
      msg`Manage contacts, estimates, stock, and projects`,
      "Manage contacts, estimates, stock, and projects"
    ),
    jortt: tagline(
      msg`Look up the books and record expenses`,
      "Look up the books and record expenses"
    ),
    pennylane: tagline(
      msg`Read ledgers, bank transactions, and tax returns`,
      "Read ledgers, bank transactions, and tax returns"
    ),
    rillet: tagline(
      msg`Look up contracts, bills, and journal entries`,
      "Look up contracts, bills, and journal entries"
    ),
    spendesk: tagline(
      msg`Analyze spending, suppliers, and card transactions`,
      "Analyze spending, suppliers, and card transactions"
    ),
    akiflow: tagline(
      msg`Plan tasks, events, and time slots`,
      "Plan tasks, events, and time slots"
    ),
    "any-do": tagline(
      msg`Manage tasks and calendar events`,
      "Manage tasks and calendar events"
    ),
    avaza: tagline(
      msg`Manage projects, tasks, and timesheets`,
      "Manage projects, tasks, and timesheets"
    ),
    basecamp: tagline(
      msg`Catch up on projects and add to-dos`,
      "Catch up on projects and add to-dos"
    ),
    baserow: tagline(
      msg`Search and update databases and dashboards`,
      "Search and update databases and dashboards"
    ),
    clickup: tagline(
      msg`Manage tasks, docs, and time tracking`,
      "Manage tasks, docs, and time tracking"
    ),
    everhour: tagline(
      msg`Track time, tasks, and timesheets`,
      "Track time, tasks, and timesheets"
    ),
    harvest: tagline(
      msg`Log time and check project budgets`,
      "Log time and check project budgets"
    ),
    hive: tagline(
      msg`Find and update projects and actions`,
      "Find and update projects and actions"
    ),
    "marker-io": tagline(
      msg`Look into bug reports and website feedback`,
      "Look into bug reports and website feedback"
    ),
    noloco: tagline(
      msg`Build business apps and update their data`,
      "Build business apps and update their data"
    ),
    productboard: tagline(
      msg`Manage features, specs, and customer feedback`,
      "Manage features, specs, and customer feedback"
    ),
    quire: tagline(
      msg`Organize tasks, subtasks, and project documents`,
      "Organize tasks, subtasks, and project documents"
    ),
    shortcut: tagline(
      msg`Track stories, epics, and docs`,
      "Track stories, epics, and docs"
    ),
    smartsuite: tagline(
      msg`Work with records, tables, and automations`,
      "Work with records, tables, and automations"
    ),
    sunsama: tagline(
      msg`Plan your day around tasks and calendar`,
      "Plan your day around tasks and calendar"
    ),
    "teamleader-orbit": tagline(
      msg`Look up clients, projects, and hours`,
      "Look up clients, projects, and hours"
    ),
    teamwork: tagline(
      msg`Track client projects, tasks, and workload`,
      "Track client projects, tasks, and workload"
    ),
    timecamp: tagline(
      msg`Log hours, run timers, and view reports`,
      "Log hours, run timers, and view reports"
    ),
    todoist: tagline(
      msg`Plan, add, and complete tasks`,
      "Plan, add, and complete tasks"
    ),
    bigcommerce: tagline(
      msg`Manage products, stock, and promotions`,
      "Manage products, stock, and promotions"
    ),
    deepl: tagline(
      msg`Translate text and documents`,
      "Translate text and documents"
    ),
    pipe17: tagline(
      msg`Follow orders, stock, and fulfillment across channels`,
      "Follow orders, stock, and fulfillment across channels"
    ),
    samsara: tagline(
      msg`Look up vehicles, drivers, and safety events`,
      "Look up vehicles, drivers, and safety events"
    ),
    shipbob: tagline(
      msg`Follow orders, inventory, and warehouse shipments`,
      "Follow orders, inventory, and warehouse shipments"
    ),
    tavily: tagline(
      msg`Search the web and read pages`,
      "Search the web and read pages"
    ),
    weglot: tagline(
      msg`Review and correct website translations`,
      "Review and correct website translations"
    ),
    "twenty-first-dev": tagline(
      msg`Find and generate interface components`,
      "Find and generate interface components"
    ),
    "bright-data": tagline(
      msg`Search the web and collect page data, billed by use`,
      "Search the web and collect page data, billed by use"
    ),
    contentsquare: tagline(
      msg`Analyze visitor behavior, journeys, and page performance with plan calls`,
      "Analyze visitor behavior, journeys, and page performance with plan calls"
    ),
    craft: tagline(
      msg`Search, write, and organize documents and tasks`,
      "Search, write, and organize documents and tasks"
    ),
    dart: tagline(
      msg`Plan and update tasks, and write docs`,
      "Plan and update tasks, and write docs"
    ),
    decodo: tagline(
      msg`Read web pages and search results with plan requests`,
      "Read web pages and search results with plan requests"
    ),
    "elastic-email": tagline(
      msg`Send email and manage campaigns and contacts`,
      "Send email and manage campaigns and contacts"
    ),
    globalping: tagline(
      msg`Test websites and networks from locations worldwide`,
      "Test websites and networks from locations worldwide"
    ),
    hyperbrowser: tagline(
      msg`Search, read, and browse websites with credits`,
      "Search, read, and browse websites with credits"
    ),
    "inbox-zero": tagline(
      msg`Search email, draft replies, and see inbox statistics`,
      "Search email, draft replies, and see inbox statistics"
    ),
    oncehub: tagline(
      msg`See upcoming meetings, booking links, and availability`,
      "See upcoming meetings, booking links, and availability"
    ),
    opik: tagline(
      msg`Inspect AI app traces, experiments, and prompts`,
      "Inspect AI app traces, experiments, and prompts"
    ),
    oreilly: tagline(
      msg`Search technical books, videos, and courses`,
      "Search technical books, videos, and courses"
    ),
    ref: tagline(
      msg`Search and read technical documentation with credits`,
      "Search and read technical documentation with credits"
    ),
    screenshotone: tagline(
      msg`Take screenshots of websites`,
      "Take screenshots of websites"
    ),
    "udemy-business": tagline(
      msg`Find courses, lectures, and learning paths`,
      "Find courses, lectures, and learning paths"
    ),
    unstructured: tagline(
      msg`Turn files into structured text, billed per page`,
      "Turn files into structured text, billed per page"
    ),
    "you-com": tagline(
      msg`Search and research the web, billed per request`,
      "Search and research the web, billed per request"
    ),
    "cb-insights": tagline(
      msg`Research private companies, funding, and markets`,
      "Research private companies, funding, and markets"
    ),
    coindesk: tagline(
      msg`Look up crypto prices, derivatives, and news`,
      "Look up crypto prices, derivatives, and news"
    ),
    comscore: tagline(
      msg`Compare audiences across web, TV, and social media`,
      "Compare audiences across web, TV, and social media"
    ),
    factset: tagline(
      msg`Look up company financials, estimates, and ownership`,
      "Look up company financials, estimates, and ownership"
    ),
    "financial-datasets": tagline(
      msg`Look up stock prices, filings, and insider trades`,
      "Look up stock prices, filings, and insider trades"
    ),
    flourish: tagline(
      msg`Turn data into interactive charts and maps`,
      "Turn data into interactive charts and maps"
    ),
    ibisworld: tagline(
      msg`Research industries, their outlook, and benchmarks`,
      "Research industries, their outlook, and benchmarks"
    ),
    iubenda: tagline(
      msg`Scan sites and manage privacy and cookie policies`,
      "Scan sites and manage privacy and cookie policies"
    ),
    "kling-ai": tagline(
      msg`Generate videos and images from prompts`,
      "Generate videos and images from prompts"
    ),
    "lara-translate": tagline(
      msg`Translate text with the company's own glossaries`,
      "Translate text with the company's own glossaries"
    ),
    moodys: tagline(
      msg`Look up credit ratings, outlooks, and research`,
      "Look up credit ratings, outlooks, and research"
    ),
    morningstar: tagline(
      msg`Research funds, stocks, and analyst views`,
      "Research funds, stocks, and analyst views"
    ),
    "moz-data": tagline(
      msg`Check keywords, backlinks, and site authority`,
      "Check keywords, backlinks, and site authority"
    ),
    picsart: tagline(
      msg`Create and edit images, videos, and audio`,
      "Create and edit images, videos, and audio"
    ),
    poptin: tagline(
      msg`Compare popup results and prepare email campaigns`,
      "Compare popup results and prepare email campaigns"
    ),
    sendpulse: tagline(
      msg`Run email campaigns, chatbots, and a sales pipeline`,
      "Run email campaigns, chatbots, and a sales pipeline"
    ),
    "sociality-io": tagline(
      msg`Analyze your social media accounts and competitors`,
      "Analyze your social media accounts and competitors"
    ),
    "sp-global": tagline(
      msg`Look up company financials, earnings calls, and deals`,
      "Look up company financials, earnings calls, and deals"
    ),
    "twelve-data": tagline(
      msg`Look up market prices, indicators, and fundamentals`,
      "Look up market prices, indicators, and fundamentals"
    ),
    aircall: tagline(
      msg`Look up calls, contacts, and call insights`,
      "Look up calls, contacts, and call insights"
    ),
    "constant-contact": tagline(
      msg`Work with email contacts and campaigns`,
      "Work with email contacts and campaigns"
    ),
    crunchbase: tagline(
      msg`Look up companies, funding, and people`,
      "Look up companies, funding, and people"
    ),
    deskbird: tagline(
      msg`Look up desk bookings and how offices are used`,
      "Look up desk bookings and how offices are used"
    ),
    g2: tagline(
      msg`Read product reviews and buyer intent`,
      "Read product reviews and buyer intent"
    ),
    hubstaff: tagline(
      msg`Read tracked time and team activity`,
      "Read tracked time and team activity"
    ),
    luma: tagline(
      msg`Manage events and guest lists`,
      "Manage events and guest lists"
    ),
    "monday-com": tagline(
      msg`Work with boards, items, and updates`,
      "Work with boards, items, and updates"
    ),
    moneybird: tagline(
      msg`Look up contacts, ledger accounts, and bookkeeping`,
      "Look up contacts, ledger accounts, and bookkeeping"
    ),
    pagerduty: tagline(
      msg`Look up incidents, on-call schedules, and services`,
      "Look up incidents, on-call schedules, and services"
    ),
    personio: tagline(
      msg`Look up people, absences, and teams`,
      "Look up people, absences, and teams"
    ),
    plausible: tagline(
      msg`Read website traffic statistics`,
      "Read website traffic statistics"
    ),
    prodpad: tagline(
      msg`Work with product ideas, feedback, and roadmaps`,
      "Work with product ideas, feedback, and roadmaps"
    ),
    "simple-analytics": tagline(
      msg`Read privacy-friendly website statistics`,
      "Read privacy-friendly website statistics"
    ),
    softr: tagline(
      msg`Work with no-code apps and their data`,
      "Work with no-code apps and their data"
    ),
    timely: tagline(
      msg`Read and log tracked time`,
      "Read and log tracked time"
    ),
    "toggl-track": tagline(
      msg`Track time and report on projects`,
      "Track time and report on projects"
    ),
    "zoho-crm": tagline(
      msg`Work with leads, contacts, and deals`,
      "Work with leads, contacts, and deals"
    ),
    "zoho-projects": tagline(
      msg`Work with projects, tasks, and time logs`,
      "Work with projects, tasks, and time logs"
    ),
  },
};

/** A catalog entry, as far as what it is for goes. */
interface Described {
  source: string;
  id: string;
}

/** The web's tagline of one of Grasp's own entries, if it has one. */
const ownOf = ({ source, id }: Described): OwnDescription | undefined => {
  const ofSource = Object.hasOwn(ownDescriptions, source)
    ? ownDescriptions[source]
    : undefined;
  return ofSource !== undefined && Object.hasOwn(ofSource, id)
    ? ofSource[id]
    : undefined;
};

/**
 * What a catalog entry is for, in a short tagline: one of Grasp's own in
 * the web's words; none for any other. Read when rendering, so it follows
 * the page's language.
 */
export const descriptionOf = (entry: Described): string | null => {
  const own = ownOf(entry);
  return own === undefined ? null : i18n._(own.words);
};

/**
 * What a catalog entry is for, as text that typed words are matched
 * against: {@link descriptionOf}, and one of Grasp's own in English as well.
 */
export const matchedDescriptionOf = (entry: Described): string => {
  const own = ownOf(entry);
  return own === undefined ? "" : `${i18n._(own.words)} ${own.english}`;
};
