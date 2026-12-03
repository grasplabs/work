import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { Cell, Section } from "./basis-parts.tsx";
import { apps, toolCards } from "./clean-day.tsx";
import { CleanCard } from "./clean.tsx";
import type { LabDay } from "./lab-day.ts";
import { DealBody, DraftsBody, MeetingBody, MessageBody } from "./rich.tsx";
import type { OpenLook, RowLayout } from "./rich.tsx";
import type { ToolDay } from "./tools-day.ts";

// Two sections of the Basis board for the clean card, after Grasp's
// review of 1 December: the drafted replies' rows three ways and the open
// reply three ways (#basis-replies), and every card small and whole
// (#basis-cards).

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

/** One card in a list of its own, as a day holds it. */
const One = ({ children }: { children: React.ReactNode }) => (
  <ul {...stylex.props(styles.cards)}>{children}</ul>
);

/** The drafts card with a row layout and an open look, its first reply open. */
const Replies = ({
  day,
  layout,
  look,
}: {
  day: LabDay;
  layout: RowLayout;
  look: OpenLook;
}) => (
  <One>
    <CleanCard app={apps.gmail} title={day.drafts.title} why={day.drafts.why}>
      <DraftsBody
        drafts={day.drafts}
        layout={layout}
        look={look}
        opened={day.drafts.items[1]?.id}
      />
    </CleanCard>
  </One>
);

/** The replies' rows and the open reply, each three ways. */
export const RepliesSection = ({ day }: { day: LabDay }) => {
  const { t } = useLingui();
  return (
    <Section
      about={t`No names (the face says who) and no bold: the subject as the row's title and the first line muted. Then the open reply three ways, to stand apart from the rows around it.`}
      id="basis-replies"
      wide
      title={t`7. Reply rows and the open reply`}
    >
      <Cell
        letter="A"
        note={t`Rows: the subject, the first line under it. Open: lifted as its own white card. Chosen.`}
      >
        <Replies day={day} layout="stacked" look="lift" />
      </Cell>
      <Cell
        letter="B"
        note={t`Rows: the subject and the first line on one line.`}
      >
        <Replies day={day} layout="inline" look="lift" />
      </Cell>
      <Cell
        letter="C"
        note={t`Rows: the subject, the first line under it, the time at the end.`}
      >
        <Replies day={day} layout="timed" look="lift" />
      </Cell>
      <Cell
        letter="D"
        note={t`Open: flat on the panel, with room above and below.`}
      >
        <Replies day={day} layout="stacked" look="space" />
      </Cell>
      <Cell letter="E" note={t`Open: flat, the other rows dimmed.`}>
        <Replies day={day} layout="stacked" look="dim" />
      </Cell>
    </Section>
  );
};

/** Every card small, then whole. */
export const CardsSection = ({
  day,
  tools,
}: {
  day: LabDay;
  tools: ToolDay;
}) => {
  const { t } = useLingui();
  const ours = [
    {
      id: "drafts",
      app: apps.gmail,
      title: day.drafts.title,
      why: day.drafts.why,
      detail: day.drafts.chip,
      body: <DraftsBody drafts={day.drafts} />,
    },
    {
      id: "meeting",
      app: apps.calendar,
      title: day.meeting.title,
      why: day.meeting.why,
      detail: day.meeting.span,
      body: <MeetingBody meeting={day.meeting} />,
    },
    {
      id: "message",
      app: apps.slack,
      title: day.message.title,
      why: day.message.why,
      detail: day.message.channel,
      body: <MessageBody message={day.message} />,
    },
    {
      id: "deal",
      app: apps.attio,
      title: day.deal.title,
      why: day.deal.why,
      detail: `${day.deal.amount} · ${day.deal.stage}`,
      body: <DealBody deal={day.deal} />,
    },
    ...toolCards(tools, t`Approve`, t`Approve leave`).map(
      ({ card, app, body }) => ({
        id: card.id,
        app,
        title: card.title,
        why: card.why,
        detail: card.detail,
        body,
      })
    ),
  ];
  return (
    <Section
      about={t`Each card small, one line with its mark, title and key detail that opens it whole; then whole. Rest on a mark to see which app and account it is.`}
      id="basis-cards"
      wide
      title={t`8. Every card, small and whole`}
    >
      {ours.map((card) => (
        <Cell key={card.id} letter={card.app.name} note={card.detail}>
          <One>
            <CleanCard
              app={card.app}
              detail={card.detail}
              small
              title={card.title}
              why={card.why}
            >
              {card.body}
            </CleanCard>
            <CleanCard
              app={card.app}
              detail={card.detail}
              title={card.title}
              why={card.why}
            >
              {card.body}
            </CleanCard>
          </One>
        </Cell>
      ))}
    </Section>
  );
};
