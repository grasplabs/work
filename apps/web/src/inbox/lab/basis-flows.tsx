import { useLingui } from "@lingui/react/macro";

import { MicrosoftLogo } from "../../connections/brand-logos.ts";
import { Cell, Section } from "./basis-parts.tsx";
import { apps } from "./clean-day.tsx";
import { CleanCard } from "./clean.tsx";
import type { LabDay } from "./lab-day.ts";
import { DealBody, DraftsBody, MeetingBody } from "./rich.tsx";
import { DayCards } from "./stream.tsx";
import type { ToolDay } from "./tools-day.ts";
import { ApproveBody } from "./tools.tsx";

// The Basis board's one-footer rule (#basis-flows), after Grasp's review
// of 1 December: before, a card's sub-flow (a reply open, a move, a task,
// a note to send back) brought its own row of buttons under the body and
// above the card's footer; after, the card has one footer, and a sub-flow
// turns it into the flow's own: its main action and a close, nothing
// else. Each pair is live: open the flow on either to compare.

/** Each sub-flow before (its own buttons in the body) and after (the day's card, one footer). */
export const FlowsSection = ({
  day,
  tools,
}: {
  day: LabDay;
  tools: ToolDay;
}) => {
  const { t } = useLingui();
  const pairs = [
    {
      id: "drafts",
      name: t`A reply open`,
      before: (
        <CleanCard
          app={apps.gmail}
          title={day.drafts.title}
          why={day.drafts.why}
        >
          <DraftsBody drafts={day.drafts} opened={day.drafts.items[0]?.id} />
        </CleanCard>
      ),
    },
    {
      id: "meeting",
      name: t`Move`,
      before: (
        <CleanCard
          app={apps.calendar}
          title={day.meeting.title}
          why={day.meeting.why}
        >
          <MeetingBody meeting={day.meeting} />
        </CleanCard>
      ),
    },
    {
      id: "deal",
      name: t`Add a task`,
      before: (
        <CleanCard app={apps.attio} title={day.deal.title} why={day.deal.why}>
          <DealBody deal={day.deal} />
        </CleanCard>
      ),
    },
    {
      id: "sharepoint",
      name: t`Request changes`,
      before: (
        <CleanCard
          app={{
            mark: MicrosoftLogo,
            name: "SharePoint",
            line: tools.sharepoint.account,
            href: tools.sharepoint.href,
          }}
          title={tools.sharepoint.title}
          why={tools.sharepoint.why}
        >
          <ApproveBody
            app="SharePoint"
            approve={t`Approve`}
            card={tools.sharepoint}
          />
        </CleanCard>
      ),
    },
  ];
  return (
    <Section
      about={t`Before: a sub-flow brought its own row of buttons, above the card's own. After: one footer, which a sub-flow turns into its own (its main action and a close). Open the flow on each to compare.`}
      id="basis-flows"
      wide
      title={t`9. One footer: the sub-flows`}
    >
      {pairs.map((pair) => [
        <Cell key={`${pair.id}-before`} letter={t`Before`} note={pair.name}>
          <ul>{pair.before}</ul>
        </Cell>,
        <Cell key={`${pair.id}-after`} letter={t`After`} note={pair.name}>
          <DayCards day={day} ids={[pair.id]} tools={tools} />
        </Cell>,
      ])}
    </Section>
  );
};
