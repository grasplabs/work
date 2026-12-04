import type { IconData } from "@grasp-os/ui/lib/icons";

import {
  AsanaLogo,
  AttioLogo,
  FigmaLogo,
  GmailLogo,
  GoogleCalendarLogo,
  GoogleDocsLogo,
  HubSpotLogo,
  LinearLogo,
  MicrosoftLogo,
  NotionLogo,
  PersonioLogo,
  SlackLogo,
  ZoomAppLogo,
} from "../../connections/brand-logos.ts";
import type { ToolDay } from "./sample-tools.ts";
import {
  ApproveBody,
  CallBody,
  IssueBody,
  LeadBody,
  ReplyBody,
  TaskBody,
} from "./tools.tsx";

// The apps the sample day's cards come from, and its cards from other
// tools. SharePoint and Microsoft Teams show Microsoft's mark (the
// product's own, as Hunter's logo for microsoft.com draws it too); Zoom
// shows its app mark (the camera on blue, drawn from Zoom's guide, as
// Simple Icons has only the wordmark), Personio its mark from Simple Icons.

/** An app the card's work is in: its mark, its name, and the account or a short line about it. */
export interface CleanApp {
  mark?: IconData | undefined;
  name: string;
  /** "sanne@noordkade.nl", "Noordkade workspace". */
  line: string;
  /** The app itself. */
  href: string;
}

const account = "sanne@noordkade.nl";

/** The apps the day's cards come from: each mark, name, account, and its own place. */
export const apps = {
  gmail: {
    mark: GmailLogo,
    name: "Gmail",
    line: account,
    href: "https://mail.google.com/",
  },
  calendar: {
    mark: GoogleCalendarLogo,
    name: "Google Calendar",
    line: account,
    href: "https://calendar.google.com/",
  },
  slack: {
    mark: SlackLogo,
    name: "Slack",
    line: "Noordkade workspace",
    href: "https://slack.com/",
  },
  attio: {
    mark: AttioLogo,
    name: "Attio",
    line: "Noordkade",
    href: "https://app.attio.com/",
  },
} satisfies Record<string, CleanApp>;

/** A tool's app, from its card: its mark (none where Simple Icons has none) and name. */
const toolApp = (
  name: string,
  mark: CleanApp["mark"],
  card: { account: string; href: string }
): CleanApp => ({ mark, name, line: card.account, href: card.href });

/** Every card from another tool, as its own clean card. */
export const toolCards = (tools: ToolDay, approve: string, leave: string) => [
  {
    card: tools.sharepoint,
    app: toolApp("SharePoint", MicrosoftLogo, tools.sharepoint),
    body: (
      <ApproveBody app="SharePoint" approve={approve} card={tools.sharepoint} />
    ),
  },
  {
    card: tools.notion,
    app: toolApp("Notion", NotionLogo, tools.notion),
    body: (
      <ReplyBody
        app="Notion"
        card={tools.notion}
        mark={NotionLogo}
        place="Launch plan"
      />
    ),
  },
  {
    card: tools.linear,
    app: toolApp("Linear", LinearLogo, tools.linear),
    body: <IssueBody app="Linear" card={tools.linear} />,
  },
  {
    card: tools.docs,
    app: toolApp("Google Docs", GoogleDocsLogo, tools.docs),
    body: (
      <ReplyBody
        app="Google Docs"
        card={tools.docs}
        mark={GoogleDocsLogo}
        place="Q4 summary"
      />
    ),
  },
  {
    card: tools.hubspot,
    app: toolApp("HubSpot", HubSpotLogo, tools.hubspot),
    body: <LeadBody app="HubSpot" card={tools.hubspot} />,
  },
  {
    card: tools.asana,
    app: toolApp("Asana", AsanaLogo, tools.asana),
    body: <TaskBody app="Asana" card={tools.asana} />,
  },
  {
    card: tools.zoom,
    app: toolApp("Zoom", ZoomAppLogo, tools.zoom),
    body: <CallBody app="Zoom" card={tools.zoom} />,
  },
  {
    card: tools.figma,
    app: toolApp("Figma", FigmaLogo, tools.figma),
    body: (
      <ReplyBody
        app="Figma"
        card={tools.figma}
        mark={FigmaLogo}
        place="Invoice v2"
      />
    ),
  },
  {
    card: tools.teams,
    app: {
      ...toolApp("Teams", MicrosoftLogo, tools.teams),
      line: `Microsoft Teams · ${tools.teams.account}`,
    },
    body: (
      <ReplyBody app="Microsoft Teams" card={tools.teams} place="#operations" />
    ),
  },
  {
    card: tools.other,
    app: toolApp(tools.other.tool, PersonioLogo, tools.other),
    body: (
      <ApproveBody
        app={tools.other.tool}
        approve={leave}
        card={tools.other}
        changes={false}
      />
    ),
  },
];
