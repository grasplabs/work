import type { InputWithheld } from "@grasp-os/shared/connect";
import type { HeldEdits } from "@grasp-os/shared/held-edits";
import { Button } from "@grasp-os/ui/components/button";
import { Link } from "@grasp-os/ui/components/link";
import { Text } from "@grasp-os/ui/components/text";
import {
  ChevronDownIcon,
  HourglassIcon,
  Icon,
  ShieldAlertIcon,
} from "@grasp-os/ui/lib/icons";
import { focusRingText } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import type { ReactNode } from "react";

import type { Makes } from "../connections/products.ts";
import { formatDate, formatList, formatTime } from "../format.ts";
import type { ChatDraft } from "./held-drafts.ts";
import { cutItems, cutOf } from "./held-summary.ts";
import type { Summary, SummaryValue } from "./held-summary.ts";
import { ExactText } from "./held-writes.tsx";

// What a held call is as the chat's card shows it (`CardCall`), and the
// parts its head (call-head.tsx) and its body (call-body.tsx) are made
// of: how it stands, when it ends, the warning, its values by their names,
// and exactly what it sends.

const styles = stylex.create({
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
  // Narrow generic rows stack. Email keeps one label column across all fields.
  facts: {
    display: "grid",
    columnGap: space["4"],
    margin: 0,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
  },
  stack: {
    gridTemplateColumns: {
      default: "fit-content(40%) minmax(0, 1fr)",
      "@container (width < 16rem)": "minmax(0, 1fr)",
    },
  },
  compact: {
    gridTemplateColumns: "fit-content(40%) minmax(0, 1fr)",
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    columnGap: space["3"],
    rowGap: space["2"],
    alignItems: "center",
  },
  inlineFact: { display: "contents" },
  fact: {
    display: { default: "contents", "@container (width < 16rem)": "grid" },
  },
  label: {
    margin: 0,
    color: colors.mutedForeground,
    overflowWrap: "anywhere",
  },
  factValue: {
    display: "flex",
    alignItems: "flex-start",
    gap: space["2"],
    margin: 0,
    minWidth: 0,
    color: colors.foreground,
  },
  spaced: { paddingBlock: space["1"] },
  factWords: { flexGrow: 1, minWidth: 0, overflowWrap: "anywhere" },
  quiet: { color: colors.mutedForeground },
  more: { marginInlineStart: space["1"] },
  details: { display: "grid", gap: space["2"], minWidth: 0 },
  technical: {
    fontFamily: font.mono,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
    overflowWrap: "anywhere",
    hyphens: "none",
  },
  status: { display: "inline-flex", borderRadius: radius.sm },
  badge: {
    display: "inline-flex",
    alignItems: "center",
    gap: space["1"],
    boxSizing: "border-box",
    minHeight: size.badgeHeight,
    paddingInline: size.badgePadding,
    borderRadius: radius.sm,
    borderWidth: size.hairline,
    borderStyle: "solid",
    borderColor: colors.border,
    backgroundColor: colors.control,
    color: colors.mutedForeground,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    fontWeight: font.weightMedium,
  },
  success: { backgroundColor: colors.successSubtle, color: colors.success },
  warning: { backgroundColor: colors.warningSubtle, color: colors.warning },
  chevron: {
    display: "inline-flex",
    verticalAlign: "middle",
    transitionProperty: "rotate",
    transitionDuration: { default: duration.ui, [media.reducedMotion]: "0s" },
    transitionTimingFunction: duration.ease,
    rotate: "0deg",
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
  appWrite?: boolean;
  id: string;
  /** Where it acts: the connection, or the App, by its name and mark. */
  where: { name: string; provider: string; logo: string | null };
  /** What it does, in a sentence. */
  what: string;
  /** What it makes, when its tool says so: the same for every call of it. */
  makes?: Makes;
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
  draft?: ChatDraft;
  /**
   * Whether its person may edit the input before they approve it
   * (`HeldEdits`): connect takes them for a step's own write, never for a
   * visit; a write to an App and a start run as they were asked for.
   */
  editable?: boolean;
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

/** The person's answer to one call: approved, with their changes. */
export interface CallDecision {
  id: string;
  approve: boolean;
  edits?: HeldEdits;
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
          This chat read private information, a file or content from others.
          Check each value.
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

/** A text of which `start` shows first, with a press that shows it all where there is more. */
export const FoldedText = ({
  text,
  start,
  onExpand,
}: {
  text: string;
  start: string;
  onExpand?: () => void;
}) => {
  const { t } = useLingui();
  const [all, setAll] = useState(false);
  return (
    <span {...stylex.props(styles.value)}>
      {all ? text : start}
      {start === text ? null : (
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
      )}
    </span>
  );
};

/** A text value: its start, cut visibly when long, with a press that shows it all. */
const TextValue = ({
  text,
  onExpand,
}: {
  text: string;
  onExpand?: () => void;
}) => {
  const { start, cut } = cutOf(text);
  return (
    <FoldedText
      onExpand={onExpand}
      start={cut ? `${start}…` : text}
      text={text}
    />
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
export const RowValue = ({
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

/** One value by its name. */
export interface Fact {
  id: string;
  label: string;
  value: ReactNode;
}

/** Names, each with its value beside it, a description list a screen reader hears name by name. */
export const Facts = ({
  items,
  compact = false,
}: {
  items: readonly Fact[];
  compact?: boolean;
}) => (
  <dl {...stylex.props(styles.facts, compact ? styles.compact : styles.stack)}>
    {items.map(({ id, label, value }) => (
      <div
        key={id}
        {...stylex.props(compact ? styles.inlineFact : styles.fact)}
      >
        <dt {...stylex.props(styles.label, !compact && styles.spaced)}>
          {label}
        </dt>
        <dd {...stylex.props(styles.factValue, !compact && styles.spaced)}>
          <div {...stylex.props(styles.factWords)}>{value}</div>
        </dd>
      </div>
    ))}
  </dl>
);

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
    <Facts
      items={summary.rows.map(({ key, label, value }) => ({
        id: key,
        label: label ?? t`What it sends`,
        value: (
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
        ),
      }))}
    />
  );
};

/** The words a call's button says, by what it makes. */
export const useMake = (makes: ChatDraft["kind"] | undefined): string => {
  const { t } = useLingui();
  if (makes === "email") {
    return t`Send`;
  }
  if (makes === "event") {
    return t`Create event`;
  }
  if (makes === "message") {
    return t`Send message`;
  }
  if (makes === "issue") {
    return t`Create issue`;
  }
  return makes === "task" ? t`Add task` : t`Approve`;
};

/** How a call that was carried out stands, by what it made. */
const useDone = (makes: ChatDraft["kind"] | undefined): string => {
  const { t } = useLingui();
  if (makes === "email" || makes === "message") {
    return t({ message: "Sent", context: "how a held call stands" });
  }
  if (makes === "event" || makes === "issue") {
    return t({ message: "Created", context: "how a held call stands" });
  }
  return makes === "task"
    ? t({ message: "Added", context: "how a held call stands" })
    : t`Approved`;
};

/** How a decided call stands, in a word. */
const useStanding = ({ state: { is }, makes, draft }: CardCall): string => {
  const { t } = useLingui();
  const done = useDone(draft?.kind ?? makes);
  const words: Record<CallState["is"], string> = {
    waiting: t`Draft`,
    approved: t`Approved`,
    running: t`In progress`,
    done,
    declined: t`Cancelled`,
    expired: t`Expired`,
    ended: t`Not done`,
    // Whether it was made, its line says.
    unknown: t`Outcome unknown`,
    decided: t`Decided`,
  };
  return words[is];
};

// Damsko's Badge has round ends. Drafts use a compact rectangular status
// with the same semantic colours and a hairline on the tinted header.
export const DraftBadge = ({
  state = "waiting",
  children,
}: {
  state?: CallState["is"];
  children: string;
}) => (
  <span
    {...stylex.props(
      styles.badge,
      (state === "approved" || state === "done") && styles.success,
      state === "unknown" && styles.warning
    )}
  >
    {state === "running" ? <Icon icon={HourglassIcon} /> : null}
    {children}
  </span>
);

/** Focus moves to the result once the pressed button goes away. */
export const Status = ({ call, id }: { call: CardCall; id: string }) => {
  const { t } = useLingui();
  const words = useStanding(call);
  const name = nameOf(call);
  return (
    <output
      aria-label={t`${name}: ${words}`}
      id={id}
      tabIndex={-1}
      {...stylex.props(styles.status, focusRingText)}
    >
      <DraftBadge state={call.state.is}>{words}</DraftBadge>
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

/** Exactly what a call sends, and its tool's own name for it. */
export const DetailsPanel = ({
  exact,
  technical,
}: {
  exact: string;
  technical: string;
}) => {
  const { t } = useLingui();
  return (
    <div {...stylex.props(styles.details)}>
      <Text as="p" color="muted" size="xs">
        {t`Exactly what Grasp sends`}
        {" · "}
        <span {...stylex.props(styles.technical)}>{technical}</span>
      </Text>
      <ExactText bounded input={exact} name={t`Exactly what Grasp sends`} />
    </div>
  );
};
