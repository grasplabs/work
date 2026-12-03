import { BrandIcon } from "@grasp-os/ui/components/brand-icon";
import { Button } from "@grasp-os/ui/components/button";
import {
  Card,
  CardDescription,
  CardHeader,
  CardMedia,
  CardTitle,
} from "@grasp-os/ui/components/card";
import {
  Item,
  ItemContent,
  ItemGroup,
  ItemSeparator,
} from "@grasp-os/ui/components/item";
import { Link as TextLink } from "@grasp-os/ui/components/link";
import { SidePanelSection } from "@grasp-os/ui/components/side-panel";
import { StatGroup } from "@grasp-os/ui/components/stat";
import { Text } from "@grasp-os/ui/components/text";
import { ClockIcon, Icon, MessageCircleIcon } from "@grasp-os/ui/lib/icons";
import { focusRingText } from "@grasp-os/ui/lib/styles";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { Fragment, useId, useState } from "react";
import type { ReactNode } from "react";

import { AppCardGround, appCardGroundOf } from "../apps/app-card/ground.tsx";
import type { AppCardGroundHue } from "../apps/app-card/ground.tsx";
import { useChatAsk } from "../chat/global-chat.tsx";
import { listParts } from "../format.ts";
import type { DayCard, DaySource } from "./day.ts";
import { kindLabel } from "./inbox-kind.tsx";
import type { InboxItem } from "./items.ts";
import { Pill } from "./pill.tsx";

// The cards of the day (day.ts), each of the same few parts on Damsko's
// Card: a band of the app cards' drawn ground at its top (apps/app-card/
// ground.tsx), its hue by what the card is, with a pill or two on it (its
// time and what it is); its title (a link that opens it), one grey
// sentence on why it is here, up to three figures, and one row to act
// from: its action, where it came from with that app's own mark, and
// Chat. Every press does something at once: the title and the action open
// the card, the source opens the app itself in a new tab, Chat asks Grasp,
// and an answer is given in place. Opened, the card's action asks Grasp to
// do it, and what to know and where it came from stand under it.

const styles = stylex.create({
  row: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
  },
  pills: {
    display: "flex",
    flexWrap: "wrap",
    gap: space["1"],
  },
  // The band: the drawn ground alone, a short strip at the card's top.
  band: {
    position: "relative",
    isolation: "isolate",
    display: "block",
    blockSize: space["16"],
  },
});

/** Whether a pill's words are a time of day ("11:00"): it leads with the clock. */
const isTime = (words: string): boolean => /^\d{1,2}:\d{2}$/u.test(words);

/**
 * The band at a card's top, its drawn ground: the scene kept by the
 * card's ID, the hue by what it is. Then its pills, on the card itself so
 * they read in both themes: its time and what it is.
 */
const Band = ({
  id,
  hue,
  tags,
}: {
  id: string;
  hue: AppCardGroundHue | undefined;
  tags: readonly string[];
}) => (
  <>
    <CardMedia>
      <span {...stylex.props(styles.band)}>
        <AppCardGround hue={hue} scene={appCardGroundOf(id).scene} />
      </span>
    </CardMedia>
    {tags.length === 0 ? null : (
      <div {...stylex.props(styles.pills)}>
        {tags.map((tag) => (
          <Pill key={tag} lead={isTime(tag) ? { icon: ClockIcon } : undefined}>
            {tag}
          </Pill>
        ))}
      </div>
    )}
  </>
);

/** A figure is short enough for a tile: longer facts stay in the item. */
const tileFits = (value: string): boolean => value.length <= 16;

/** Up to three figures, as Damsko's tiles. */
const Figures = ({
  facts,
}: {
  facts: readonly { label: string; value: string }[];
}) => {
  const { t } = useLingui();
  const shown = facts.slice(0, 3);
  if (shown.length === 0) {
    return null;
  }
  return (
    <StatGroup
      aria-label={t`In figures`}
      columns={shown.length === 3 ? 3 : 2}
      items={shown}
    />
  );
};

/** Asks Grasp's chat about the card; nothing where the page has no chat. */
const ChatButton = ({ ask }: { ask: string }) => {
  const { t } = useLingui();
  const chat = useChatAsk();
  if (chat === undefined) {
    return null;
  }
  return (
    <Button
      onClick={() => {
        void chat(ask);
      }}
      size="sm"
      variant="ghost"
    >
      <Icon icon={MessageCircleIcon} />
      {t({ message: "Chat", context: "asks Grasp's chat about an inbox card" })}
    </Button>
  );
};

/** Where a card came from, with that app's own mark: it opens the app itself in a new tab. */
const SourceButton = ({ source }: { source: DaySource }) => (
  <Button asChild size="sm" variant="outline">
    <a href={source.href} rel="noopener noreferrer" target="_blank">
      <BrandIcon
        decorative
        logo={source.logo}
        name={source.name}
        size="xs"
        tile={false}
      />
      {source.name}
    </a>
  </Button>
);

/** A link that opens something of the day beside it, or in its place. */
const OpenLink = ({ id, children }: { id: string; children: ReactNode }) => (
  <TextLink asChild variant="plain">
    <Link
      data-entry={id}
      from="/inbox"
      replace
      search={(before) => ({ ...before, item: id })}
      to="/inbox"
    >
      {children}
    </Link>
  </TextLink>
);

/** A Brain question's answers; once one is pressed, what was said. */
const Choices = ({ choices }: { choices: readonly string[] }) => {
  const { t } = useLingui();
  const [chosen, setChosen] = useState<string>();
  if (chosen !== undefined) {
    return (
      <Text as="span" color="muted" size="sm">
        {t`Answered: ${chosen}. Grasp remembers it.`}
      </Text>
    );
  }
  return choices.map((choice) => (
    <Button
      key={choice}
      onClick={() => {
        setChosen(choice);
      }}
      size="sm"
      variant="outline"
    >
      {choice}
    </Button>
  ));
};

/**
 * The row to act from: the answers or the action, where it came from, and
 * Chat. In the list the action opens the card; opened, it asks Grasp to
 * do it.
 */
const Actions = ({
  card,
  onOpen,
}: {
  card: DayCard;
  /** None once the card is open. */
  onOpen?: (() => void) | undefined;
}) => {
  const chat = useChatAsk();
  const act =
    onOpen ??
    (chat === undefined
      ? undefined
      : () => {
          void chat(card.ask);
        });
  return (
    <div {...stylex.props(styles.row)}>
      {card.choices.length === 0 ? (
        <>
          {act === undefined ? null : (
            <Button
              onClick={act}
              size="sm"
              variant={onOpen === undefined ? "default" : "outline"}
            >
              {card.action}
            </Button>
          )}
          <SourceButton source={card.source} />
        </>
      ) : (
        <Choices choices={card.choices} />
      )}
      <ChatButton ask={card.ask} />
    </div>
  );
};

/** A card of the Brain's in the day. */
export const DayCardView = ({
  card,
  onOpen,
}: {
  card: DayCard;
  onOpen: () => void;
}) => (
  <Card asChild padding="lg">
    <li>
      <Band hue={card.hue} id={card.id} tags={card.tags} />
      <CardHeader>
        <CardTitle>
          <OpenLink id={card.id}>{card.title}</OpenLink>
        </CardTitle>
        <CardDescription>{card.why}</CardDescription>
      </CardHeader>
      <Figures facts={card.facts} />
      <Actions card={card} onOpen={onOpen} />
    </li>
  </Card>
);

/** Something that waits on the person, as a card of the day: its answers stand where it opens. */
export const WaitingCard = ({
  item,
  onOpen,
}: {
  item: InboxItem;
  onOpen: () => void;
}) => {
  const { t, i18n } = useLingui();
  const why = item.summary ?? item.body[0];
  return (
    <Card asChild padding="lg">
      <li>
        <Band
          hue={undefined}
          id={item.id}
          tags={[i18n._(kindLabel[item.kind])]}
        />
        <CardHeader>
          <CardTitle>
            <OpenLink id={item.id}>{item.title}</OpenLink>
          </CardTitle>
          {why === undefined ? null : <CardDescription>{why}</CardDescription>}
        </CardHeader>
        <Figures facts={item.facts.filter(({ value }) => tileFits(value))} />
        <div {...stylex.props(styles.row)}>
          <Button onClick={onOpen} size="sm" variant="outline">
            {t({
              message: "Review",
              context: "opens something that waits on the person",
            })}
          </Button>
          <ChatButton ask={t`Help me decide: ${item.title}`} />
        </div>
      </li>
    </Card>
  );
};

/** How many of a group its card names, each a link to it; the rest are counted. */
const named = 3;

/**
 * Several of a kind that wait on the person, as one card: its sentence
 * names them, each a link that opens it; Go through them opens the first.
 */
export const WaitingGroup = ({
  items,
  onOpen,
}: {
  items: readonly InboxItem[];
  onOpen: (id: string) => void;
}) => {
  const { t, i18n } = useLingui();
  const [first] = items;
  if (first === undefined) {
    return null;
  }
  const label = i18n._(kindLabel[first.kind]);
  const shown = items.slice(0, named);
  const rest = items.length - shown.length;
  const words = [
    ...shown.map(({ context }) => context),
    ...(rest > 0 ? [plural(rest, { one: "# more", other: "# more" })] : []),
  ];
  return (
    <Card asChild padding="lg">
      <li>
        <Band hue={undefined} id={first.id} tags={[label]} />
        <CardHeader>
          <CardTitle>
            {plural(items.length, {
              one: "One waits on your answer",
              other: "# wait on your answer",
            })}
          </CardTitle>
          <CardDescription>
            {listParts(words).map((part, at) => {
              if ("words" in part) {
                return <Fragment key={`words:${at}`}>{part.words}</Fragment>;
              }
              const item = shown[part.item];
              return item === undefined ? (
                <Fragment key="rest">{words[part.item]}</Fragment>
              ) : (
                <OpenLink id={item.id} key={item.id}>
                  {item.context}
                </OpenLink>
              );
            })}
          </CardDescription>
        </CardHeader>
        <div {...stylex.props(styles.row)}>
          <Button
            onClick={() => {
              onOpen(first.id);
            }}
            size="sm"
            variant="outline"
          >
            {t`Go through them`}
          </Button>
          <ChatButton ask={t`Help me decide what waits on me: ${label}`} />
        </div>
      </li>
    </Card>
  );
};

/**
 * A card of the Brain's, opened: the card, its action first, then what
 * to know and where it came from.
 */
export const DayDetail = ({ card }: { card: DayCard }) => {
  const { t } = useLingui();
  const titleId = useId();
  return (
    <>
      <Card asChild size="sm">
        <article aria-labelledby={titleId}>
          <Band hue={card.hue} id={card.id} tags={card.tags} />
          <CardHeader>
            {/* Where focus lands as the walk moves on. */}
            <span
              data-item-heading
              id={titleId}
              tabIndex={-1}
              {...stylex.props(focusRingText)}
            >
              <CardTitle level={2}>{card.title}</CardTitle>
            </span>
            <CardDescription>{card.why}</CardDescription>
          </CardHeader>
          <Figures facts={card.facts} />
          {/* Opened already: its action asks Grasp to do it, and its
              source opens the app itself. */}
          <Actions card={card} />
        </article>
      </Card>
      <SidePanelSection
        title={t({ message: "What to know", context: "inbox card" })}
      >
        <ItemGroup aria-label={t`What to know`}>
          {card.brief.points.map((point, index) => (
            <Fragment key={point}>
              {index === 0 ? null : <ItemSeparator />}
              <Item size="xs">
                <ItemContent>
                  <Text size="sm">{point}</Text>
                </ItemContent>
              </Item>
            </Fragment>
          ))}
        </ItemGroup>
      </SidePanelSection>
      <SidePanelSection
        card={false}
        title={t({ message: "Sources", context: "inbox card" })}
      >
        <div {...stylex.props(styles.row)}>
          {card.brief.sources.map((source) => (
            <SourceButton
              key={`${source.name}:${source.detail}`}
              source={source}
            />
          ))}
        </div>
      </SidePanelSection>
    </>
  );
};
