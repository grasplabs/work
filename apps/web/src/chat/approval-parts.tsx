import type { InputWithheld } from "@grasp-os/shared/connect";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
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
import { colors, font, space } from "@grasp-os/ui/lib/tokens.stylex";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { formatDate, formatList, formatTime } from "../format.ts";
import type { HeldDraft } from "./held-drafts.ts";
import { cutItems, cutOf } from "./held-summary.ts";
import type { Summary, SummaryValue } from "./held-summary.ts";
import { ExactText } from "./held-writes.tsx";

// The parts of the approval card (approval-card.tsx) a call's row and its
// draft (draft-card.tsx) share: what a call is as the card shows it, how
// it stands, the warning, Details and its values.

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
  // The values in Details: each name in a column as wide as the widest,
  // its value beside it; on a narrow card each name over its value.
  facts: {
    display: "grid",
    gridTemplateColumns: {
      default: "fit-content(40%) minmax(0, 1fr)",
      "@container (width < 24rem)": "minmax(0, 1fr)",
    },
    columnGap: space["4"],
    rowGap: space["2"],
    margin: 0,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
  },
  fact: {
    display: { default: "contents", "@container (width < 24rem)": "grid" },
  },
  label: { margin: 0, color: colors.mutedForeground, overflowWrap: "anywhere" },
  factValue: { margin: 0, minWidth: 0, color: colors.foreground },
  quiet: { color: colors.mutedForeground },
  more: { marginInlineStart: space["1"] },
  // Details: under the row, as wide as it, laid out by its own width.
  details: {
    display: "grid",
    gap: space["3"],
    flexBasis: "100%",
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
    marginInlineStart: space["1"],
    verticalAlign: "middle",
    transitionProperty: "rotate",
    rotate: { default: "0deg" },
  },
  open: { rotate: "180deg" },
});

/** How a call stands, as the card shows it. */
export type CallState =
  /** Waiting for the person; `reason`: why a decision of it didn't go through. */
  | { is: "waiting"; reason?: string }
  /** Approved; it runs once the step's other calls are decided. */
  | { is: "approved" }
  /** Approved, and being carried out. */
  | { is: "running" }
  /** Approved, and carried out: what came of it the agent says. */
  | { is: "done" }
  | { is: "declined" }
  /** It waited past its end. */
  | { is: "expired" }
  /** The step ended without it (stopped, or a message instead). */
  | { is: "ended" }
  /** Decided elsewhere (another tab, the Inbox), as what isn't known here. */
  | { is: "decided" };

/** One held call as the card shows it. */
export interface CardCall {
  id: string;
  /** Where it acts: the connection, or the App, by its name and mark. */
  where: { name: string; provider: string; logo: string | null };
  /** What it does, in a sentence. */
  what: string;
  /** A visit's web addresses, each whole. */
  addresses?: readonly string[];
  /** The chat read what only its person may read, and this could pass it on. */
  private: boolean;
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
}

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
 * tomorrow, as a chat app's and an unattended turn's holds end), today or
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

/** The one warning a call can carry, while it waits. */
export const PrivateLine = () => (
  <p {...stylex.props(styles.warn)}>
    <span aria-hidden="true" {...stylex.props(styles.warnIcon)}>
      <Icon icon={ShieldAlertIcon} />
    </span>
    <span>
      <Trans>
        This chat has read private information, and this could share it with
        others.
      </Trans>
    </span>
  </p>
);

/** A text value: its start, cut visibly when long, with a press that shows it all. */
export const TextValue = ({ text }: { text: string }) => {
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
const ListValue = ({ items }: { items: readonly string[] }) => {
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
const RowValue = ({ value }: { value: SummaryValue }) => {
  if (value.kind === "text") {
    return <TextValue text={value.text} />;
  }
  if (value.kind === "list") {
    return <ListValue items={value.items} />;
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
  return (
    <span {...stylex.props(styles.quiet)}>
      <Plural one="# item" other="# items" value={value.count} />
    </span>
  );
};

/**
 * A call's values, each name with its value, a description list a screen
 * reader hears name by name.
 */
export const SummaryList = ({ summary }: { summary: Summary }) => {
  const { t } = useLingui();
  return summary.rows.length === 0 ? null : (
    <dl {...stylex.props(styles.facts)}>
      {summary.rows.map(({ key, label, value }) => (
        <div key={key} {...stylex.props(styles.fact)}>
          <dt {...stylex.props(styles.label)}>{label ?? t`What it sends`}</dt>
          <dd {...stylex.props(styles.factValue)}>
            <RowValue value={value} />
          </dd>
        </div>
      ))}
    </dl>
  );
};

/** How a decided call stands: one quiet badge. */
export const Status = ({ state, name }: { state: CallState; name: string }) => {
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
    words = t`Declined`;
    badge = <Badge icon={XIcon}>{words}</Badge>;
  } else if (state.is === "expired") {
    words = t`Expired`;
    badge = <Badge icon={ClockIcon}>{words}</Badge>;
  } else if (state.is === "ended") {
    words = t`Not done`;
    badge = <Badge>{words}</Badge>;
  } else if (state.is === "decided") {
    words = t`Decided`;
    badge = <Badge>{words}</Badge>;
  }
  return <output aria-label={t`${name}: ${words}`}>{badge}</output>;
};

/**
 * What opens a call's Details: "Details" and a chevron, named for the
 * call, as a quiet link in a row's line or a button in a draft's foot.
 */
export const DetailsToggle = ({
  open,
  onToggle,
  controls,
  name,
  inline = false,
}: {
  open: boolean;
  onToggle: () => void;
  controls: string;
  name: string;
  /** A link in a line of words, not a button. */
  inline?: boolean;
}) => {
  const { t } = useLingui();
  const press = (
    <button
      aria-controls={controls}
      aria-expanded={open}
      aria-label={t`Details: ${name}`}
      onClick={onToggle}
      type="button"
    >
      <Trans>Details</Trans>
      <span {...stylex.props(styles.chevron, open && styles.open)}>
        <Icon icon={ChevronDownIcon} />
      </span>
    </button>
  );
  return inline ? (
    <Link asChild>{press}</Link>
  ) : (
    <Button asChild size="sm" variant="ghost">
      {press}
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

/** Decline and Approve for one call; Approve by its own words, as a draft names it. */
export const Answers = ({
  call,
  onDecide,
  approve,
}: {
  call: CardCall;
  onDecide: (decisions: CallDecision[]) => void;
  approve?: string;
}) => {
  const { t } = useLingui();
  return (
    <>
      <Button
        aria-label={t`Decline: ${call.what}`}
        onClick={() => {
          onDecide([{ id: call.id, approve: false }]);
        }}
        size="sm"
        variant="outline"
      >
        {t`Decline`}
      </Button>
      {call.withheld === undefined ? (
        <Button
          aria-label={t`Approve: ${call.what}`}
          onClick={() => {
            onDecide([{ id: call.id, approve: true }]);
          }}
          size="sm"
          variant="success"
        >
          {approve ?? t`Approve`}
        </Button>
      ) : null}
    </>
  );
};
