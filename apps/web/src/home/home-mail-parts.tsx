import type {
  HomeWriter,
  OriginalEmail,
} from "@grasp-os/shared/home-preferences";
import { Button } from "@grasp-os/ui/components/button";
import { Heading } from "@grasp-os/ui/components/heading";
import { Link } from "@grasp-os/ui/components/link";
import { Shimmer } from "@grasp-os/ui/components/shimmer";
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
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useId, useState } from "react";
import type { ReactNode } from "react";

import { formatList } from "../format.ts";
import { SoulHead } from "../souls/soul-head.tsx";
import { useCore } from "../use-core.ts";
import { useMinute } from "../use-minute.ts";
import { arrival, CollapsibleSection } from "./collapsible-section.tsx";
import { CompletionCheckmark } from "./completion-checkmark.tsx";
import type { CardOutcome } from "./home-card.tsx";
import type { HomeItem } from "./home-items.ts";
import { isMail } from "./home-mail-stack.ts";
import type { MailItem } from "./home-mail-stack.ts";
import { layout, prose } from "./home-mail-styles.ts";
import {
  mailTime,
  markOf,
  receiptWords,
  waitedShortWords,
  waitedWords,
  whoOf,
} from "./home-mail-words.ts";
import type { MailMark } from "./home-mail-words.ts";
import { keptOriginal, readOriginal } from "./home-originals.ts";
import { HomeSourceBadge } from "./home-source-badge.tsx";

// What Home's cards are read from: who wrote a mail and what about, a
// hairline, why a card is here with what it is about a press away, and the
// line it leaves once it was settled. Everything read is in one size and one weight; only
// its ink says what comes first. The same parts draw a mail by itself and
// each among others (home-mail-card.tsx).

// A row narrow enough (a phone, or two columns beside an open chat) that
// "Waiting for 5 days" would crowd the sender's name. Literal, as a container
// query takes no var().
const narrowRow = "@container (width < 28rem)";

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
    containerType: "inline-size",
    display: "flex",
    alignItems: "center",
    gap: space["3"],
    boxSizing: "border-box",
    width: "100%",
    minWidth: 0,
    minHeight: "4rem",
    paddingBlock: space["3"],
  },
  // On the logo's corner: in its place, beside a customer's name, it would be taken for the customer's.
  badge: { position: "relative", display: "flex", flexShrink: 0 },
  writer: {
    position: "absolute",
    insetBlockEnd: `calc(-1 * ${space["1"]})`,
    insetInlineEnd: `calc(-1 * ${space["2"]})`,
    display: "flex",
  },
  // A long name gives way to what the mail still needs, which stays within
  // its share of the line so the name stays readable and never paints over
  // the time.
  sender: { alignItems: "baseline", display: "flex", minWidth: 0 },
  needs: {
    flexShrink: 0,
    maxWidth: "70%",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "pre",
    color: colors.mutedForeground,
  },
  // Centred on the two lines before it, never on the first alone.
  tail: {
    position: "relative",
    display: "flex",
    flexShrink: 0,
    alignItems: "center",
    gap: space["3"],
  },
  // Full sentence where the row has room; hidden from the eye when narrow,
  // still what a screen reader hears, while the short count stands in view.
  waitedFull: {
    whiteSpace: "nowrap",
    position: { default: null, [narrowRow]: "absolute" },
    width: { default: null, [narrowRow]: 1 },
    height: { default: null, [narrowRow]: 1 },
    overflow: { default: null, [narrowRow]: "hidden" },
    clipPath: { default: null, [narrowRow]: "inset(50%)" },
  },
  waitedShort: {
    display: { default: "none", [narrowRow]: "inline" },
    whiteSpace: "nowrap",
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
  message: {
    display: "flex",
    flexDirection: "column",
    gap: space["3"],
    paddingBlockStart: space["4"],
    paddingBlockEnd: space["1"],
  },
  body: { color: colors.bodyForeground },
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
    scrollMarginBlockStart: space["5"],
  },
  // Brought into view, the line of a mail shows the start of the next too.
  among: { scrollMarginBlockEnd: "20rem" },
  line: { borderRadius: radius.sm },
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
  word,
  writer,
  end,
}: {
  item: MailItem;
  /** What it still needs, beside who wrote. */
  word?: string | undefined;
  /** The Soul that wrote its reply: its head on the logo's corner. */
  writer?: HomeWriter | undefined;
  /** What stands after the time. */
  end?: ReactNode;
}) => {
  const { t } = useLingui();
  const now = useMinute();
  const { entry } = item.subject;
  const urgent = t`Urgent`;
  const name = writer?.name;
  // Among others no row of the list says it is urgent.
  const said = word ?? (end !== undefined && item.urgent ? urgent : undefined);
  return (
    <>
      <span {...stylex.props(styles.badge)}>
        <HomeSourceBadge source={item.source} />
        {writer === undefined ? null : (
          <span {...stylex.props(styles.writer)}>
            <SoulHead look={writer} size="2xs" />
          </span>
        )}
      </span>
      <span {...stylex.props(layout.grow)}>
        <span {...stylex.props(styles.sender)}>
          <Text as="span" color="default" size="sm" truncate>
            {whoOf(entry) ?? item.source?.name}
          </Text>
          {said === undefined ? null : (
            <span {...stylex.props(styles.needs)}>
              <Text as="span" color="muted" size="sm">{` · ${said}`}</Text>
            </span>
          )}
          {item.urgent && said !== urgent ? (
            <span {...stylex.props(visuallyHidden)}>{` · ${urgent}`}</span>
          ) : null}
          {writer === undefined ? null : (
            <span {...stylex.props(visuallyHidden)}>
              {" · "}
              <Trans>Written by {name}</Trans>
            </span>
          )}
        </span>
        <Text as="span" color="muted" size="sm" style={layout.inline} truncate>
          {entry.subject ?? item.title}
        </Text>
      </span>
      <span {...stylex.props(styles.tail)}>
        <Text as="span" color="muted" size="xs">
          {item.waited === undefined ? (
            mailTime(entry.latestAt, now)
          ) : (
            <>
              <span {...stylex.props(styles.waitedFull)}>
                {waitedWords(item.waited)}
              </span>
              <span aria-hidden="true" {...stylex.props(styles.waitedShort)}>
                {waitedShortWords(item.waited)}
              </span>
            </>
          )}
        </Text>
        {end}
      </span>
    </>
  );
};

/** Who and what, at the head of a mail that is open. */
export const WhoLine = ({ item }: { item: MailItem }) => (
  <span {...stylex.props(styles.who, layout.edge)}>
    <MailLines item={item} />
  </span>
);

/**
 * The mail's own words, read once they are asked for, kept while Home is
 * (home-originals.ts), and read again only when the conversation went on:
 * undefined until they are there, null when they can't be read.
 */
const useOriginal = (
  { id, subject: { state } }: MailItem,
  reading: boolean
): OriginalEmail | null | undefined => {
  const core = useCore();
  const [read, setRead] = useState<{
    state: string;
    mail: OriginalEmail | null;
  }>();
  const known = state === null ? undefined : keptOriginal(core, id, state);
  const wanted =
    reading && state !== null && known === undefined && read?.state !== state;
  useEffect(() => {
    let current = true;
    const load = async () => {
      if (!wanted) {
        return;
      }
      const mail = await readOriginal(core, id, state);
      if (current) {
        setRead({ state, mail });
      }
    };
    void load();
    return () => {
      current = false;
    };
  }, [core, id, state, wanted]);
  if (state === null) {
    return null;
  }
  return known ?? (read?.state === state ? read.mail : undefined);
};

/** The mail's own words, with the way to it in its mailbox under them. */
const Original = ({ item, open }: { item: MailItem; open: boolean }) => {
  const { t } = useLingui();
  const mail = useOriginal(item, open);
  const { snippet, mailUrl } = item.subject.entry;
  // What couldn't be read whole still has its start here.
  const text = mail?.text ?? snippet;
  const google =
    mailUrl !== null && new URL(mailUrl).hostname === "mail.google.com";
  return (
    <div {...stylex.props(styles.message)}>
      {mail === undefined ? (
        <Text color="muted" size="sm">
          <Shimmer>{t`Opening the email…`}</Shimmer>
        </Text>
      ) : null}
      {mail === undefined || text === null ? null : (
        <p {...stylex.props(prose.text, styles.body)}>{text}</p>
      )}
      {mail === null ? (
        <Text color="muted" size="xs">
          {text === null
            ? t`This email can't be opened here. Open it in your mailbox.`
            : t`Only the start of this email can be shown here.`}
        </Text>
      ) : null}
      {mail?.truncated === true ? (
        <Text
          color="muted"
          size="xs"
        >{t`This email goes on. Open it in your mailbox to read the rest.`}</Text>
      ) : null}
      {mailUrl === null ? null : (
        <Text as="span" color="muted" size="xs">
          <Link external href={mailUrl}>
            {google ? t`Open in Gmail` : t`Open in Outlook`}
          </Link>
        </Text>
      )}
    </div>
  );
};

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

/** Why a mail is here, with the mail's own words a press away. */
export const About = ({
  item,
  why,
  children,
}: {
  item: MailItem;
  why: string;
  children?: ReactNode;
}) => {
  const { t } = useLingui();
  const [reading, setReading] = useState(false);
  const related = formatList(
    item.subject.entry.related.flatMap(
      ({ from, subject }) => subject ?? from ?? []
    )
  );
  return (
    <Reason
      onToggle={() => {
        setReading(!reading);
      }}
      open={reading}
      opener={t`Original email`}
      panel={<Original item={item} open={reading} />}
      why={why}
    >
      {related === "" ? null : (
        <Text color="muted" size="sm">
          <Trans>Also covers {related}</Trans>
        </Text>
      )}
      {children}
    </Reason>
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
}

/** One line for what was settled: its mark, what became of it, what it was, and a way back. */
export const Receipt = ({
  item,
  outcome,
  busy,
  problem,
  onUndo,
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
      <div
        data-home-receipt=""
        {...stylex.props(
          styles.receipt,
          !heading && styles.among,
          layout.edge,
          arrival.fade
        )}
      >
        <span {...stylex.props(styles.mark)}>
          <OutcomeMark mark={markOf([outcome])} />
        </span>
        {heading ? (
          <Heading level={2} size="2xs" style={layout.grow} tabIndex={-1}>
            {line}
          </Heading>
        ) : (
          // Focus lands here where the next mail is above it.
          <span
            tabIndex={-1}
            {...stylex.props(layout.grow, styles.line, focusRing)}
          >
            {line}
          </span>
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
      </div>
      {problem === undefined ? null : (
        <p role="alert" {...stylex.props(styles.problem, layout.edge)}>
          {problem}
        </p>
      )}
    </>
  );
};
