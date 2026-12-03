import { Button } from "@grasp-os/ui/components/button";
import { Text } from "@grasp-os/ui/components/text";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@grasp-os/ui/components/tooltip";
import {
  ArrowUpRightIcon,
  Icon,
  ThumbsDownIcon,
  ThumbsUpIcon,
} from "@grasp-os/ui/lib/icons";
import {
  colors,
  font,
  radius,
  shadow,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

import { GmailLogo } from "../../connections/brand-logos.ts";
import { Cell, InMode, Section } from "./basis-parts.tsx";
import { AppPeek, AppTile } from "./clean.tsx";
import type { LabDay } from "./lab-day.ts";
import { FaceHover, SenderPeek } from "./rich.tsx";
import {
  FigureHover,
  FigurePeek,
  PeopleHover,
  PeoplePeek,
  PersonHover,
  PersonPeek,
  SourcePeek,
  SourcePill,
  TimePeek,
  TimePill,
} from "./sources.tsx";

// The day's hover cards side by side, each shown open in light and dark,
// then its trigger to rest on and see it grow in: one standard (a muted
// count or kind over the thing's name, rows at one height, one quiet way
// out), judged together. The open ones are the same insides the day's
// cards show; only the surface is drawn here, as Damsko's HoverCard draws
// it, so they can stand open at once.

const styles = stylex.create({
  row: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "flex-start",
    gap: space["4"],
  },
  // A stage in one mode, so the card's shadow reads on its own page.
  stage: {
    display: "flex",
    padding: space["6"],
    borderRadius: radius.lg,
    backgroundColor: colors.background,
  },
  // The card as Damsko's HoverCard draws it, standing open.
  surface: {
    boxSizing: "border-box",
    // As wide as what it holds, as a card opened with `width="content"`.
    width: "max-content",
    padding: space.popoverPadding,
    borderRadius: radius.xl,
    cornerShape: radius.shape,
    backgroundColor: colors.popover,
    boxShadow: shadow.popupShadow,
    color: colors.bodyForeground,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
  },
  wide: { width: size.popoverWidth },
  live: {
    display: "flex",
    flexDirection: "column",
    alignSelf: "center",
    gap: space["2"],
  },
});

/** One hover card standing open, on a stage in one mode. */
const Open = ({
  mode,
  wide,
  children,
}: {
  mode: "light" | "dark";
  wide: boolean;
  children: ReactNode;
}) => (
  <InMode mode={mode}>
    <div {...stylex.props(styles.stage)}>
      <div {...stylex.props(styles.surface, wide && styles.wide)}>
        {children}
      </div>
    </div>
  </InMode>
);

/** A hover card open in light and dark, then its trigger, live. */
const Board = ({
  name,
  note,
  wide = false,
  trigger,
  children,
}: {
  name: string;
  note: string;
  /** At the hover card's own width, as a card of words opens; else as wide as what it holds. */
  wide?: boolean;
  trigger: ReactNode;
  children: ReactNode;
}) => {
  const { t } = useLingui();
  return (
    <Cell letter={name} note={note}>
      <div {...stylex.props(styles.row)}>
        <Open mode="light" wide={wide}>
          {children}
        </Open>
        <Open mode="dark" wide={wide}>
          {children}
        </Open>
        <div {...stylex.props(styles.live)}>
          <Text as="span" color="muted" size="xs">
            {t`Rest on it`}
          </Text>
          <span>{trigger}</span>
        </div>
      </div>
    </Cell>
  );
};

/** The icon buttons' tooltips, live: short, in sentence case. */
const Tooltips = () => {
  const { t } = useLingui();
  return (
    <div {...stylex.props(styles.row)}>
      <Button aria-label={t`This helped`} size="icon-xs" variant="outline">
        <Icon icon={ThumbsUpIcon} />
      </Button>
      <Button aria-label={t`This didn't help`} size="icon-xs" variant="outline">
        <Icon icon={ThumbsDownIcon} />
      </Button>
      <Button
        aria-label={t`Open in Google Drive`}
        asChild
        size="icon-xs"
        variant="outline"
      >
        <a
          href="https://drive.google.com/"
          rel="noopener noreferrer"
          target="_blank"
        >
          <Icon icon={ArrowUpRightIcon} />
        </a>
      </Button>
      <Tooltip>
        <TooltipTrigger asChild>
          <Text as="span" size="sm">
            {t`A card's title`}
          </Text>
        </TooltipTrigger>
        <TooltipContent>{t`Open in Google Drive`}</TooltipContent>
      </Tooltip>
    </div>
  );
};

/** Every hover card the day shows, open side by side (`#basis-hovers`). */
export const PeeksSection = ({ day }: { day: LabDay }) => {
  const { t } = useLingui();
  const { meeting, deal } = day;
  const [person] = meeting.people;
  const [draft] = day.drafts.items;
  const [source] = meeting.sources;
  const app = {
    mark: GmailLogo,
    name: "Gmail",
    line: "sanne@noordkade.nl",
    href: "https://mail.google.com/",
  };
  return (
    <Section
      about={t`Every hover card on the day, open in light and dark, with its trigger to rest on. One standard: a muted count or kind over the thing's name, rows at one height, at most one quiet way out.`}
      id="basis-hovers"
      stack
      title={t`Hovers`}
    >
      <Board
        name={t`People in a meeting`}
        note={t`The meeting's people pill. Each row opens that person's latest mail.`}
        trigger={
          <PeopleHover
            href={meeting.calendarHref}
            meeting={meeting.title}
            people={meeting.people}
          />
        }
      >
        <PeoplePeek
          href={meeting.calendarHref}
          meeting={meeting.title}
          people={meeting.people}
        />
      </Board>
      <Board
        name={t`The meeting's time`}
        note={t`The day round it, as the calendar shows it, and Join.`}
        trigger={<TimePill meeting={meeting} />}
      >
        <TimePeek meeting={meeting} />
      </Board>
      {person === undefined ? null : (
        <Board
          name={t`A person`}
          note={t`A face or a name pill.`}
          trigger={<PersonHover person={person} pill />}
          wide
        >
          <PersonPeek person={person} />
        </Board>
      )}
      {draft === undefined ? null : (
        <Board
          name={t`A reply's sender`}
          note={t`The face on a drafted reply.`}
          trigger={<FaceHover draft={draft} />}
        >
          <SenderPeek draft={draft} />
        </Board>
      )}
      {source === undefined ? null : (
        <Board
          name={t`A source`}
          note={t`A source pill under a card.`}
          trigger={<SourcePill source={source} />}
          wide
        >
          <SourcePeek source={source} />
        </Board>
      )}
      <Board
        name={t`A figure`}
        note={t`A large figure on a card.`}
        trigger={
          <FigureHover source={deal.amountSource}>
            <Text as="span" size="sm">
              {deal.amount}
            </Text>
          </FigureHover>
        }
        wide
      >
        <FigurePeek source={deal.amountSource} />
      </Board>
      <Board
        name={t`An app's tile`}
        note={t`The tile that leads a card.`}
        trigger={<AppTile app={app} size="sm" />}
      >
        <AppPeek app={app} />
      </Board>
      <Cell
        letter={t`Tooltips`}
        note={t`Icon buttons name themselves; a card's title says where it opens.`}
      >
        <Tooltips />
      </Cell>
    </Section>
  );
};
