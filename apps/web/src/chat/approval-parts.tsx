import type { InputWithheld } from "@grasp-os/shared/connect";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import { Card } from "@grasp-os/ui/components/card";
import { Link } from "@grasp-os/ui/components/link";
import { Text } from "@grasp-os/ui/components/text";
import {
  CheckIcon,
  ChevronDownIcon,
  ClockIcon,
  Icon,
  ShieldAlertIcon,
  XIcon,
} from "@grasp-os/ui/lib/icons";
import { colors, font, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import type { ReactNode } from "react";

import { formatDate, formatList, formatTime } from "../format.ts";
import type { HeldDraft } from "./held-drafts.ts";
import { cutItems, cutOf } from "./held-summary.ts";
import type { Summary, SummaryValue } from "./held-summary.ts";
import { ExactText } from "./held-writes.tsx";

// The parts of the approval card (approval-card.tsx) a call's row and its
// draft (draft-card.tsx) share: what a call is as the card shows it, how
// it stands, the warning, Details and its values.

const styles = stylex.create({
  // A waiting call's shell (`HeldFrame`): alone, a card as wide as a
  // confirmation; in a card of several, one of its rows, as wide as it.
  card: { maxWidth: size.confirmationWidth, width: "100%" },
  row: { listStyleType: "none", minWidth: 0 },
  // Its parts one under another, each across its whole width.
  frame: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    gap: space["3"],
    minWidth: 0,
    padding: space["4"],
  },
  // Its head: a mark, and the words that say what it is beside it.
  head: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    margin: 0,
    fontFamily: font.sans,
    fontSize: font.textBase,
    lineHeight: font.textBaseLine,
    fontWeight: font.weightMedium,
    color: colors.foreground,
    overflowWrap: "anywhere",
  },
  headMark: { display: "flex", flexShrink: 0, color: colors.mutedForeground },
  headWords: { minWidth: 0 },
  // Its answers, on a row of their own under everything it shows: Decline
  // and Details at the start, the action at the end, on every line the
  // foot wraps to.
  foot: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: space["2"],
    paddingBlockStart: space["3"],
    borderBlockStartWidth: 1,
    borderBlockStartStyle: "solid",
    borderBlockStartColor: colors.border,
  },
  footStart: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
    marginInlineEnd: "auto",
  },
  // The one warning: a mark on the line's first row, and its words.
  warn: {
    display: "flex",
    alignItems: "flex-start",
    gap: space["1"],
    margin: 0,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.warning,
    hyphens: "manual",
  },
  warnIcon: {
    display: "flex",
    alignItems: "center",
    height: font.textSmLine,
    flexShrink: 0,
  },
  // A value as the input holds it, its lines too, never hyphenated: a
  // hyphen the page put in would read as the input's.
  value: { whiteSpace: "pre-wrap", overflowWrap: "anywhere", hyphens: "none" },
  items: { margin: 0, padding: 0, listStyleType: "none" },
  // The values in Details: each name in a column as wide as the widest,
  // its value beside it, down to a phone's card; only narrower than that
  // each name over its value.
  facts: {
    display: "grid",
    gridTemplateColumns: {
      default: "fit-content(40%) minmax(0, 1fr)",
      "@container (width < 16rem)": "minmax(0, 1fr)",
    },
    columnGap: space["4"],
    rowGap: space["2"],
    margin: 0,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
  },
  fact: {
    display: { default: "contents", "@container (width < 16rem)": "grid" },
  },
  label: { margin: 0, color: colors.mutedForeground, overflowWrap: "anywhere" },
  factValue: { margin: 0, minWidth: 0, color: colors.foreground },
  quiet: { color: colors.mutedForeground },
  more: { marginInlineStart: space["1"] },
  // Details: across its call, laid out by its own width.
  details: {
    display: "grid",
    gap: space["3"],
    minWidth: 0,
    containerType: "inline-size",
  },
  technical: {
    fontFamily: font.mono,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
    overflowWrap: "anywhere",
    hyphens: "none",
  },
  chevron: {
    display: "inline-flex",
    verticalAlign: "middle",
    transitionProperty: "rotate",
    rotate: { default: "0deg" },
  },
  open: { rotate: "180deg" },
});

/** How a call stands, as the card shows it. */
export type CallState =
  /** Waiting for the person. */
  | { is: "waiting" }
  /** Approved; it runs once the step's other calls are decided. */
  | { is: "approved" }
  /** Approved, and being carried out. */
  | { is: "running" }
  /** Approved, and carried out: what came of it the agent says. */
  | { is: "done" }
  | { is: "declined" }
  /** It waited past its end. */
  | { is: "expired" }
  /**
   * Not done, as far as the page knows: a decision of it here didn't go
   * through, or what became of it can't be read, and it waits no more.
   */
  | { is: "ended" }
  /**
   * Approved and sent, with no word of whether it took effect: it may
   * have been made, so never "not done".
   */
  | { is: "unknown" }
  /**
   * It waits no more, decided as isn't known here: in another tab, the
   * Inbox, by a stop or a message.
   */
  | { is: "decided" };

/** One held call as the card shows it. */
export interface CardCall {
  id: string;
  /** Where it acts: the connection, or the App, by its name and mark. */
  where: { name: string; provider: string; logo: string | null };
  /** What it does, in a sentence. */
  what: string;
  /**
   * How its controls name it, when its sentence alone doesn't tell it from
   * another call of its card (approval-card.tsx); else its sentence.
   */
  name?: string;
  /** A visit's web addresses, each whole. */
  addresses?: readonly string[];
  /** Running it costs the company money at the app (`PendingAction.paid`). */
  paid?: true;
  /**
   * What to warn of while it waits: the chat read what only its person may
   * read, and this could pass it on (`privateRead`); a write to an App,
   * held as the chat read that or what others wrote (`privateOrOutside`:
   * core's private-reads.ts `mustConfirmForOthers`); or where it came from
   * couldn't be checked (`unknown`).
   */
  warning?: "privateRead" | "privateOrOutside" | "unknown";
  /** When it ends unanswered (ISO 8601), if it does. */
  endsAt?: string;
  /** Its values, those a draft shows left out; none while its input is withheld. */
  summary?: Summary;
  /** The thing it makes, when its tool says it makes one (held-drafts.ts). */
  draft?: HeldDraft;
  /** Exactly what it sends, laid out to read; none while withheld. */
  exact?: string;
  /** The tool's own name for it, for whoever reads Details. */
  technical: string;
  withheld?: InputWithheld;
  state: CallState;
  /**
   * Why a decision of it didn't go through, in core's words: shown however
   * it stands since, until it is decided again or its card goes.
   */
  failure?: string;
}

/** How a call's controls name it, for a screen reader and a voice command. */
export const nameOf = (call: CardCall): string => call.name ?? call.what;

/**
 * A waiting call's shell, the one both a call's row (approval-card.tsx)
 * and the thing a call makes (draft-card.tsx) stand in: its head, what it
 * shows under it, each part across its whole width, and its answers on a
 * row of their own at its foot (`foot`, as `Answers` lays it out).
 * Alone, a card of its own; else one row of a card of several.
 */
export const HeldFrame = ({
  alone,
  head,
  children,
  foot,
}: {
  alone: boolean;
  head: ReactNode;
  children: ReactNode;
  foot: ReactNode;
}) => {
  const frame = (
    <div {...stylex.props(styles.frame)}>
      {head}
      {children}
      <div {...stylex.props(styles.foot)}>{foot}</div>
    </div>
  );
  return alone ? (
    <Card padding="none" style={styles.card}>
      {frame}
    </Card>
  ) : (
    <li {...stylex.props(styles.row)}>{frame}</li>
  );
};

/**
 * A `HeldFrame`'s head: its mark, and the words beside it. A
 * `decorative` mark says nothing the words don't, and is not read out.
 */
export const HeldHead = ({
  mark,
  children,
  decorative = false,
}: {
  mark: ReactNode;
  children: ReactNode;
  decorative?: boolean;
}) => (
  <p {...stylex.props(styles.head)}>
    <span
      aria-hidden={decorative ? true : undefined}
      {...stylex.props(styles.headMark)}
    >
      {mark}
    </span>
    <span {...stylex.props(styles.headWords)}>{children}</span>
  </p>
);

/** The person's answer to one call. */
export interface CallDecision {
  id: string;
  approve: boolean;
}

/** Days from today, in the page's time zone, to `at`'s day. */
const daysTo = (at: Date): number => {
  const now = new Date();
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const day = Date.UTC(at.getFullYear(), at.getMonth(), at.getDate());
  return Math.round((day - today) / (24 * 60 * 60 * 1000));
};

/**
 * When an unanswered call ends, said plainly: at midnight (the start of
 * tomorrow, as a chat app's holds end), today or
 * tomorrow at a time, or on a day.
 */
export const EndsAt = ({ at }: { at: string }) => {
  const { t } = useLingui();
  const end = new Date(at);
  const days = daysTo(end);
  const time = formatTime(end);
  const midnight = end.getHours() === 0 && end.getMinutes() === 0;
  let words: string;
  if (midnight && days === 1) {
    words = t`Expires at midnight`;
  } else if (days === 0) {
    words = t`Expires today at ${time}`;
  } else if (days === 1) {
    words = t`Expires tomorrow at ${time}`;
  } else {
    const date = formatDate(end);
    words = t`Expires on ${date} at ${time}`;
  }
  return <time dateTime={at}>{words}</time>;
};

/** Said of a waiting call that costs the company money each time: why even one that only reads asks. */
export const PaidLine = () => (
  <Text as="p" color="muted" size="sm">
    <Trans>This costs your company money.</Trans>
  </Text>
);

/** The one warning a call can carry, while it waits. */
export const WarningLine = ({
  warning,
}: {
  warning: "privateRead" | "privateOrOutside" | "unknown";
}) => (
  <p {...stylex.props(styles.warn)}>
    <span aria-hidden="true" {...stylex.props(styles.warnIcon)}>
      <Icon icon={ShieldAlertIcon} />
    </span>
    <span>
      {warning === "privateRead" ? (
        <Trans>
          This chat has read private information, and this could share it with
          others.
        </Trans>
      ) : null}
      {warning === "privateOrOutside" ? (
        <Trans>
          This chat has read private information or something other people
          wrote. Check every value before you approve it.
        </Trans>
      ) : null}
      {warning === "unknown" ? (
        <Trans>
          Where this came from couldn&apos;t be checked. Look at it closely
          before you approve it.
        </Trans>
      ) : null}
    </span>
  </p>
);

/** A text value: its start, cut visibly when long, with a press that shows it all. */
const TextValue = ({
  text,
  onExpand,
}: {
  text: string;
  onExpand?: () => void;
}) => {
  const { t } = useLingui();
  const [all, setAll] = useState(false);
  const { start, cut } = cutOf(text);
  return (
    <span {...stylex.props(styles.value)}>
      {all || !cut ? text : `${start}…`}
      {cut ? (
        <Link asChild style={styles.more}>
          <button
            aria-expanded={all}
            onClick={() => {
              if (!all) {
                onExpand?.();
              }
              setAll(!all);
            }}
            type="button"
          >
            {all ? t`Show less` : t`Show more`}
          </button>
        </Link>
      ) : null}
    </span>
  );
};

/** A list value: its first items, the rest behind a press that says how many. */
const ListValue = ({
  items,
  onExpand,
}: {
  items: readonly string[];
  onExpand?: () => void;
}) => {
  const { t } = useLingui();
  const [all, setAll] = useState(false);
  const rest = items.length - cutItems;
  const shown = all || rest <= 0 ? items : items.slice(0, cutItems);
  return (
    <span>
      <ul {...stylex.props(styles.items)}>
        {shown.map((item, index) => (
          // By place: the input's own order, and items may repeat.
          <li key={index} {...stylex.props(styles.value)}>
            {item}
          </li>
        ))}
      </ul>
      {rest > 0 ? (
        <Link asChild>
          <button
            aria-expanded={all}
            onClick={() => {
              if (!all) {
                onExpand?.();
              }
              setAll(!all);
            }}
            type="button"
          >
            {all ? t`Show less` : t`Show ${rest} more`}
          </button>
        </Link>
      ) : null}
    </span>
  );
};

/** One value of a summary, as the input holds it; a nested one said by what it holds. */
const RowValue = ({
  value,
  onExpand,
}: {
  value: SummaryValue;
  onExpand?: () => void;
}) => {
  if (value.kind === "text") {
    return <TextValue onExpand={onExpand} text={value.text} />;
  }
  if (value.kind === "list") {
    return <ListValue items={value.items} onExpand={onExpand} />;
  }
  if (value.kind === "flag") {
    return value.on ? <Trans>Yes</Trans> : <Trans>No</Trans>;
  }
  if (value.kind === "parts") {
    const parts = formatList(value.names);
    return (
      <span {...stylex.props(styles.quiet)}>
        <Trans>With {parts}</Trans>
      </span>
    );
  }
  const { count } = value;
  return (
    <span {...stylex.props(styles.quiet)}>
      <Plural one="# item" other="# items" value={count} />
    </span>
  );
};

/**
 * A call's values, each name with its value, a description list a screen
 * reader hears name by name. `onShowAll` is called with a row's key when a
 * cut text value is expanded in full.
 */
export const SummaryList = ({
  summary,
  onShowAll,
}: {
  summary: Summary;
  onShowAll?: (key: string) => void;
}) => {
  const { t } = useLingui();
  return summary.rows.length === 0 ? null : (
    <dl {...stylex.props(styles.facts)}>
      {summary.rows.map(({ key, label, value }) => (
        <div key={key} {...stylex.props(styles.fact)}>
          <dt {...stylex.props(styles.label)}>{label ?? t`What it sends`}</dt>
          <dd {...stylex.props(styles.factValue)}>
            <RowValue
              onExpand={
                onShowAll === undefined
                  ? undefined
                  : () => {
                      onShowAll(key);
                    }
              }
              value={value}
            />
          </dd>
        </div>
      ))}
    </dl>
  );
};

/**
 * How a decided call stands: one quiet badge, focusable (`id`) so focus
 * can go there once the button pressed goes (approval-card.tsx).
 */
export const Status = ({
  state,
  name,
  id,
}: {
  state: CallState;
  name: string;
  id: string;
}) => {
  const { t } = useLingui();
  let words = t`Approved`;
  let badge = (
    <Badge icon={CheckIcon} variant="success">
      {words}
    </Badge>
  );
  if (state.is === "running") {
    words = t`In progress`;
    badge = <Badge loading>{words}</Badge>;
  } else if (state.is === "declined") {
    words = t({ message: "Declined", context: "how a held call stands" });
    badge = <Badge icon={XIcon}>{words}</Badge>;
  } else if (state.is === "expired") {
    words = t`Expired`;
    badge = <Badge icon={ClockIcon}>{words}</Badge>;
  } else if (state.is === "ended") {
    words = t`Not done`;
    badge = <Badge>{words}</Badge>;
  } else if (state.is === "unknown") {
    // Whether it was made, its line says.
    words = t`Outcome unknown`;
    badge = <Badge>{words}</Badge>;
  } else if (state.is === "decided") {
    words = t`Decided`;
    badge = <Badge>{words}</Badge>;
  }
  return (
    <output aria-label={t`${name}: ${words}`} id={id} tabIndex={-1}>
      {badge}
    </output>
  );
};

/**
 * What opens a call's Details, named for the call: "Details" and its
 * chevron in its foot. `more`: how many of the input's values its words
 * leave to the exact input (`Summary.more`), said on it, so none goes
 * unsaid.
 */
export const DetailsToggle = ({
  open,
  onToggle,
  controls,
  name,
  more,
}: {
  open: boolean;
  onToggle: () => void;
  controls: string;
  name: string;
  more: number;
}) => {
  const { t } = useLingui();
  return (
    <Button
      aria-controls={controls}
      aria-expanded={open}
      aria-label={
        more > 0 ? t`Details: ${name}, ${more} more` : t`Details: ${name}`
      }
      onClick={onToggle}
      size="sm"
      variant="ghost"
    >
      {more > 0 ? t`Details · ${more} more` : t`Details`}
      <span {...stylex.props(styles.chevron, open && styles.open)}>
        <Icon icon={ChevronDownIcon} />
      </span>
    </Button>
  );
};

/** Exactly what a call sends, and its values in words when its row shows none. */
export const DetailsPanel = ({
  call,
  id,
  values,
}: {
  call: CardCall;
  id: string;
  /** Whether to show its values in words too. */
  values: boolean;
}) => {
  const { t } = useLingui();
  return (
    <div id={id} {...stylex.props(styles.details)}>
      {values && call.summary !== undefined ? (
        <SummaryList summary={call.summary} />
      ) : null}
      {call.exact === undefined ? null : (
        <>
          <Text color="muted" size="xs">
            {t`Exactly what Grasp sends`}
            {" · "}
            <span {...stylex.props(styles.technical)}>{call.technical}</span>
          </Text>
          <ExactText
            bounded
            input={call.exact}
            name={t`Exactly what Grasp sends`}
          />
        </>
      )}
    </div>
  );
};

/**
 * Decline and Approve for one call, as a `HeldFrame`'s foot: Decline and
 * what opens its details (`details`) at the start; at the end, when it
 * ends unanswered (`ends`, ISO 8601) if given, and Approve, by the words
 * of what it makes (`make`: Send, Create event) when given. Both always
 * stand, in the same places: while its input is withheld Approve is out
 * of use, described by why (`heldId`), so neither moves under the pointer
 * once the input shows; while the chat's answers pause (`pausedBy`, the
 * line that says so), neither can be pressed.
 */
export const Answers = ({
  call,
  onDecide,
  heldId,
  pausedBy,
  make,
  ends,
  details,
}: {
  call: CardCall;
  onDecide: (decisions: CallDecision[]) => void;
  heldId?: string;
  pausedBy: string | undefined;
  make?: string;
  ends?: string;
  details: ReactNode;
}) => {
  const { t } = useLingui();
  const what = nameOf(call);
  const held = call.withheld !== undefined;
  const paused = pausedBy !== undefined;
  const why = [held ? heldId : undefined, pausedBy].filter(
    (id) => id !== undefined
  );
  return (
    <>
      <div {...stylex.props(styles.footStart)}>
        <Button
          aria-describedby={pausedBy}
          aria-label={t`Decline: ${what}`}
          disabled={paused}
          focusableWhenDisabled={paused}
          onClick={() => {
            if (!paused) {
              onDecide([{ id: call.id, approve: false }]);
            }
          }}
          size="sm"
          variant="ghost"
        >
          {t`Decline`}
        </Button>
        {details}
      </div>
      {ends === undefined ? null : (
        <Text as="span" color="muted" size="sm">
          <EndsAt at={ends} />
        </Text>
      )}
      <Button
        aria-describedby={why.length === 0 ? undefined : why.join(" ")}
        aria-label={
          make === undefined ? t`Approve: ${what}` : t`${make}: ${what}`
        }
        disabled={held || paused}
        focusableWhenDisabled={held || paused}
        onClick={() => {
          if (!held && !paused) {
            onDecide([{ id: call.id, approve: true }]);
          }
        }}
        size="sm"
        variant="success"
      >
        {make ?? t`Approve`}
      </Button>
    </>
  );
};
