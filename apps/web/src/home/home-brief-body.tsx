import type { HomeBriefCard } from "@grasp-os/shared/home-brief";
import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from "@grasp-os/ui/components/hover-card";
import { KeyValueList } from "@grasp-os/ui/components/key-value";
import { Text } from "@grasp-os/ui/components/text";
import { focusRing } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { motionVars } from "@grasp-os/ui/lib/vars.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { formatDateTime } from "../format.ts";
import { HomeAnswers } from "./home-answers.tsx";
import { cardStyles } from "./home-card-styles.ts";
import type { CardAct } from "./home-card.tsx";
import { Peek, PeekLead, PeekOpen, PeekTile } from "./home-hover-card.tsx";
import { HomeSourceMark } from "./home-source-badge.tsx";

// The body of a notice the person's Home brief wrote: what it says, what
// more it holds (its facts), and where it was read, as its source's mark
// alone; rested on, the mark shows what it was read from, and the way
// there where the notice names one.

const styles = stylex.create({
  // A trigger round the chip: a box of its own, so it stays centred.
  trigger: { display: "inline-flex" },
  row: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
  },
  // A source's mark alone at rest; resting on it opens what it is.
  iconChip: {
    display: "inline-grid",
    placeItems: "center",
    width: size.badgeLabelHeight,
    height: size.badgeLabelHeight,
    padding: 0,
    margin: 0,
    borderWidth: 0,
    borderRadius: radius.full,
    backgroundColor: {
      default: colors.card,
      ":hover": { default: null, [media.hover]: colors.muted },
    },
    boxShadow: size.borderStrong,
    cursor: "default",
    transitionProperty: "background-color",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
});

/** Where the notice was read, as its source's mark; rested on, what it is and the way there. */
const SourceChip = ({ card }: { card: HomeBriefCard }) => {
  const { t } = useLingui();
  const { source, sourceUrl, title } = card;
  const tool = source.name;
  const when = formatDateTime(card.createdAt);
  const meta = source.account === null ? when : `${source.account} · ${when}`;
  return (
    <HoverCard openDelay={150}>
      <HoverCardTrigger asChild style={styles.trigger} variant="default">
        <button
          aria-label={t`${tool}: ${title}`}
          type="button"
          {...stylex.props(styles.iconChip, focusRing)}
        >
          <HomeSourceMark scale="xs" source={source} />
        </button>
      </HoverCardTrigger>
      <HoverCardContent>
        <Peek>
          <PeekLead
            action={
              sourceUrl === null ? undefined : (
                <PeekOpen ariaLabel={t`Open in ${tool}`} href={sourceUrl} />
              )
            }
            media={
              <PeekTile>
                <HomeSourceMark scale="xs" source={source} />
              </PeekTile>
            }
            meta={`${tool} · ${meta}`}
            name={title}
          />
          <Text as="p" color="muted" size="sm">
            {card.summary}
          </Text>
        </Peek>
      </HoverCardContent>
    </HoverCard>
  );
};

/** A notice of the brief: what it says, its facts, where it was read, and the card's tools. */
export const BriefBody = ({
  act,
  card,
}: {
  act: CardAct;
  card: HomeBriefCard;
}) => {
  const { t } = useLingui();
  const { body, facts = [] } = card.payload;
  return (
    <div {...stylex.props(cardStyles.parts)}>
      <Text size="sm">{card.summary}</Text>
      {body === undefined ? null : (
        <Text color="muted" size="sm">
          {body}
        </Text>
      )}
      {facts.length === 0 ? null : (
        <KeyValueList
          items={facts.map(({ label, value }, index) => ({
            id: String(index),
            label,
            value,
          }))}
          orientation="horizontal"
        />
      )}
      <div {...stylex.props(styles.row)}>
        <Text as="span" color="muted" size="sm">
          {t({ message: "Sources", context: "where a card's facts came from" })}
        </Text>
        <SourceChip card={card} />
      </div>
      <HomeAnswers act={act} answers={[]} />
    </div>
  );
};
