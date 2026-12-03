import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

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
import { CleanCard } from "./clean.tsx";
import type { CleanApp } from "./clean.tsx";
import type { LabDay } from "./lab-day.ts";
import {
  DealBody,
  DraftsBody,
  MeetingBody,
  MessageBody,
  useMeetingTitle,
} from "./rich.tsx";
import type { OpenLook, RowLayout } from "./rich.tsx";
import type { ToolDay } from "./tools-day.ts";
import {
  ApproveBody,
  CallBody,
  IssueBody,
  LeadBody,
  ReplyBody,
  TaskBody,
} from "./tools.tsx";

// The clean day (Strak): every card of the sample day on the clean card
// (clean.tsx), the ones that wait on the person whole, the rest small,
// one line each, to open when wanted. SharePoint and Microsoft Teams show
// Microsoft's mark (the product's own, as Hunter's logo for microsoft.com
// draws it too); Zoom shows its app mark (the camera on blue, drawn from
// Zoom's guide, as Simple Icons has only the wordmark), Personio its mark
// from Simple Icons.

const styles = stylex.create({
  cards: {
    display: "flex",
    flexDirection: "column",
    gap: space["4"],
    margin: 0,
    padding: 0,
    listStyleType: "none",
  },
});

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

/** The day on clean cards: what waits on the person whole, the rest small. */
export const CleanDay = ({
  day,
  tools,
  layout,
  look,
}: {
  day: LabDay;
  tools: ToolDay;
  layout?: RowLayout;
  look?: OpenLook;
}) => {
  const { t } = useLingui();
  const meetingTitle = useMeetingTitle(day.meeting);
  const whole = new Set(["sharepoint"]);
  return (
    <ul aria-label={t`Today`} {...stylex.props(styles.cards)}>
      <CleanCard
        app={apps.gmail}
        detail={day.drafts.chip}
        title={day.drafts.title}
        why={day.drafts.why}
      >
        <DraftsBody drafts={day.drafts} layout={layout} look={look} />
      </CleanCard>
      <CleanCard
        app={apps.calendar}
        detail={day.meeting.span}
        title={meetingTitle}
        why={day.meeting.why}
      >
        <MeetingBody meeting={day.meeting} />
      </CleanCard>
      <CleanCard
        app={apps.slack}
        detail={day.message.channel}
        title={day.message.title}
        why={day.message.why}
      >
        <MessageBody message={day.message} />
      </CleanCard>
      <CleanCard
        app={apps.attio}
        detail={`${day.deal.amount} · ${day.deal.stage}`}
        title={day.deal.title}
        why={day.deal.why}
      >
        <DealBody deal={day.deal} />
      </CleanCard>
      {toolCards(tools, t`Approve`, t`Approve leave`).map(
        ({ card, app, body }) => (
          <CleanCard
            app={app}
            detail={card.detail}
            key={card.id}
            small={!whole.has(card.id)}
            title={card.title}
            why={card.why}
          >
            {body}
          </CleanCard>
        )
      )}
    </ul>
  );
};
