import { Button } from "@grasp-os/ui/components/button";
import { Heading } from "@grasp-os/ui/components/heading";
import { Text } from "@grasp-os/ui/components/text";
import {
  BellIcon,
  ChevronDownIcon,
  CircleMinusIcon,
  Icon,
  SendIcon,
} from "@grasp-os/ui/lib/icons";
import { focusRing, tapTarget, visuallyHidden } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars, motionVars } from "@grasp-os/ui/lib/vars.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useId } from "react";
import type { ReactNode } from "react";

import { useMinute } from "../use-minute.ts";
import { useNarrow } from "../use-narrow.ts";
import { arrival, CollapsibleSection } from "./collapsible-section.tsx";
import { CompletionCheckmark } from "./completion-checkmark.tsx";
import type { CardOutcome } from "./home-card.tsx";
import type { HomeItem } from "./home-items.ts";
import { isMail } from "./home-mail-stack.ts";
import type { MailItem } from "./home-mail-stack.ts";
import { layout } from "./home-mail-styles.ts";
import { mailTime, markOf, receiptWords } from "./home-mail-words.ts";
import type { MailMark } from "./home-mail-words.ts";
import { HomeSourceBadge } from "./home-source-badge.tsx";

// What Home's cards are read from: who wrote a mail and what about, a
// hairline, why a card is here with what it is about a press away, and the
// line it leaves once it was settled. Everything read is in one size and one weight; only
// its ink says what comes first. The same parts draw one mail in a tray of
// its own and each draft of a bundle (home-mail-card.tsx).

const styles = stylex.create({
  chevron: {
    [iconVars.size]: size.iconSm,
    display: "inline-flex",
    flexShrink: 0,
    color: colors.mutedForeground,
    transitionProperty: "transform",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.easeInOut,
  },
  turned: { transform: "rotate(180deg)" },
  who: {
    display: "flex",
    alignItems: "center",
    gap: space["3"],
    boxSizing: "border-box",
    minWidth: 0,
    minHeight: "4rem",
    paddingBlock: space["3"],
  },
  twoLines: {
    display: "-webkit-box",
    WebkitBoxOrient: "vertical",
    WebkitLineClamp: 2,
    overflow: "hidden",
    overflowWrap: "anywhere",
  },
  // Centred on the lines before it, never on the first alone.
  tail: {
    display: "flex",
    flexShrink: 0,
    alignItems: "center",
    gap: space["3"],
  },
  why: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "baseline",
    justifyContent: "space-between",
    columnGap: space["4"],
    rowGap: space["1"],
    minWidth: 0,
  },
  // Words that open what is under them: the sentence's own size and weight.
  original: {
    position: "relative",
    display: "inline-flex",
    flexShrink: 0,
    alignItems: "center",
    gap: space["1"],
    margin: 0,
    padding: 0,
    borderWidth: 0,
    borderRadius: radius.sm,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightNormal,
    letterSpacing: font.trackingUi,
    color: {
      default: colors.mutedForeground,
      ":hover": { default: null, [media.hover]: colors.foreground },
    },
    backgroundColor: "transparent",
    cursor: "pointer",
    transitionProperty: "color",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
  // What else there is to know before answering, under why it is here.
  more: {
    display: { default: "flex", ":empty": "none" },
    flexDirection: "column",
    gap: space["1"],
    paddingBlockStart: space["1"],
  },
  neutral: {
    display: "inline-flex",
    flexShrink: 0,
    color: colors.mutedForeground,
  },
  receipt: {
    display: "flex",
    alignItems: "center",
    gap: space["3"],
    boxSizing: "border-box",
    minWidth: 0,
    minHeight: size.controlLg,
    paddingBlock: space["1"],
  },
  // As wide as the logo it takes the place of, so its words stay in line.
  mark: {
    display: "inline-flex",
    flexShrink: 0,
    justifyContent: "center",
    width: size.avatarSm,
  },
  // Why core refused to undo it, under the line it is about.
  problem: {
    margin: 0,
    paddingBlockEnd: space["2"],
    fontFamily: font.sans,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.destructive,
  },
});

/** What turns as a part opens under it. */
export const Chevron = ({ turned }: { turned: boolean }) => (
  <span {...stylex.props(styles.chevron, turned && styles.turned)}>
    <Icon icon={ChevronDownIcon} />
  </span>
);

/**
 * Who wrote, what about and when, beside the logo of the app it came in:
 * two lines, the name in ink and the subject under it, with the time after both.
 */
export const MailLines = ({
  item,
  open,
  end,
}: {
  item: MailItem;
  /** Whether the mail is open under them: a phone then gives a long subject a second line. */
  open: boolean;
  /** What stands after the time. */
  end?: ReactNode;
}) => {
  const { t } = useLingui();
  const now = useMinute();
  const wraps = useNarrow() && open;
  const { entry } = item.subject;
  return (
    <>
      <HomeSourceBadge source={item.source} />
      <span {...stylex.props(layout.grow)}>
        <Text as="span" color="muted" size="sm" style={layout.inline} truncate>
          <span {...stylex.props(layout.strong)}>
            {entry.from ?? item.source?.name}
          </span>
          {item.urgent ? (
            <span {...stylex.props(visuallyHidden)}>{` · ${t`Urgent`}`}</span>
          ) : null}
        </Text>
        <Text
          as="span"
          color="muted"
          size="sm"
          style={layout.inline}
          truncate={!wraps}
        >
          <span {...stylex.props(wraps && styles.twoLines)}>
            {entry.subject ?? item.title}
          </span>
        </Text>
      </span>
      <span {...stylex.props(styles.tail)}>
        <Text as="span" color="muted" size="xs">
          {mailTime(entry.latestAt, now)}
        </Text>
        {end}
      </span>
    </>
  );
};

/** Who and what, at the head of a mail that is open. */
export const WhoLine = ({ item }: { item: MailItem }) => (
  <span {...stylex.props(styles.who, layout.edge)}>
    <MailLines item={item} open />
  </span>
);

/**
 * Why a card is here, in one line, and a press away what it is about, in
 * full. `children`: what else there is to know before answering.
 */
export const Reason = ({
  why,
  opener,
  name,
  open,
  onToggle,
  panel,
  children,
}: {
  why: string;
  /** The words that open the panel. */
  opener: string;
  /** Their name, where the words alone don't say what they open. */
  name?: string;
  open: boolean;
  onToggle: () => void;
  panel: ReactNode;
  children?: ReactNode;
}) => {
  const id = useId();
  return (
    <div {...stylex.props(layout.section, layout.ruled, layout.edge)}>
      <div {...stylex.props(styles.why)}>
        <Text color="muted" size="sm">
          {why}
        </Text>
        <button
          aria-controls={open ? id : undefined}
          aria-expanded={open}
          aria-label={name}
          onClick={onToggle}
          type="button"
          {...stylex.props(styles.original, focusRing)}
        >
          <span aria-hidden="true" {...stylex.props(tapTarget)} />
          {opener}
          <Chevron turned={open} />
        </button>
      </div>
      <div {...stylex.props(styles.more)}>{children}</div>
      <CollapsibleSection open={open}>
        <div id={id}>{panel}</div>
      </CollapsibleSection>
    </div>
  );
};

const markIcons = {
  later: BellIcon,
  sending: SendIcon,
  neutral: CircleMinusIcon,
};

/** What became of one card, or of several as one: a tick, a bell or a neutral mark. */
export const OutcomeMark = ({ mark }: { mark: MailMark }) =>
  mark === "done" ? (
    <CompletionCheckmark />
  ) : (
    <span {...stylex.props(styles.neutral)}>
      <Icon icon={markIcons[mark]} />
    </span>
  );

/** What a receipt says and offers of the card it is left of. */
export interface ReceiptProps {
  item: HomeItem;
  outcome: CardOutcome;
  busy: boolean;
  /** Why core refused to undo it. */
  problem: string | undefined;
  /** Puts it back; none for what went out already. */
  onUndo: (() => void) | undefined;
  /** On to the next item that waits, where nothing else of Home's leads there. */
  onNext?: (() => void) | undefined;
}

/** One line for what was settled: its mark, what became of it, what it was, and a way back or on. */
export const Receipt = ({
  item,
  outcome,
  busy,
  problem,
  onUndo,
  onNext,
  heading = false,
}: ReceiptProps & {
  /** The line is the card's own heading, to land focus on. */
  heading?: boolean;
}) => {
  const { t } = useLingui();
  const about = isMail(item)
    ? (item.subject.entry.subject ?? item.title)
    : item.title;
  const line = (
    <Text as="span" color="muted" size="sm" style={layout.inline} truncate>
      <span {...stylex.props(layout.strong)}>{receiptWords(outcome)}</span>
      {` · ${about}`}
    </Text>
  );
  return (
    <>
      <div {...stylex.props(styles.receipt, layout.edge, arrival.fade)}>
        <span {...stylex.props(styles.mark)}>
          <OutcomeMark mark={markOf([outcome])} />
        </span>
        {heading ? (
          <Heading level={2} size="2xs" style={layout.grow} tabIndex={-1}>
            {line}
          </Heading>
        ) : (
          <span {...stylex.props(layout.grow)}>{line}</span>
        )}
        {onUndo === undefined ? null : (
          <Button
            aria-label={heading ? undefined : t`Undo: ${about}`}
            disabled={busy}
            onClick={onUndo}
            size="sm"
            variant="ghost"
          >
            {t({
              message: "Undo",
              context: "puts a card set aside back on Home",
            })}
          </Button>
        )}
        {onNext === undefined ? null : (
          <Button onClick={onNext} size="sm" variant="outline">
            {t({ message: "Next", context: "goes to the next item on Home" })}
          </Button>
        )}
      </div>
      {problem === undefined ? null : (
        <p role="alert" {...stylex.props(styles.problem, layout.edge)}>
          {problem}
        </p>
      )}
    </>
  );
};
