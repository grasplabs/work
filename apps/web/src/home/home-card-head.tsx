import { Button } from "@grasp-os/ui/components/button";
import { Text } from "@grasp-os/ui/components/text";
import { BellIcon, ChevronDownIcon, Icon } from "@grasp-os/ui/lib/icons";
import { focusRing, focusRingText } from "@grasp-os/ui/lib/styles";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode, RefObject } from "react";

import { formatDateTime } from "../format.ts";
import { useMinute } from "../use-minute.ts";
import { arrival } from "./collapsible-section.tsx";
import { CompletionCheckmark } from "./completion-checkmark.tsx";
import { cardStyles } from "./home-card-styles.ts";
import type { CardOutcome } from "./home-card.tsx";
import type { HomeItem } from "./home-items.ts";
import { HomeSourceMark } from "./home-source-badge.tsx";
import { Thumbs } from "./home-thumbs.tsx";

// A card's head: its source's mark and its title, what to do; a notice
// of the brief, folded to its head until opened, with its source under
// the title, the thumbs, and the chevron that opens and folds it in
// place. Once it left what waits: a tick (or a bell, put off), the title
// muted, what became of it and when, and Undo only for what was put off
// or marked done: a verdict acted already, and is never undone here.

/** "20:14", or "yesterday 17:02". */
const useWhen = () => {
  const { t, i18n } = useLingui();
  const now = useMinute();
  return (iso: string) => {
    const at = new Date(iso);
    const clock = new Intl.DateTimeFormat(i18n.locale, {
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).format(at);
    const sameDay = at.toDateString() === now.toDateString();
    return sameDay ? clock : t`yesterday ${clock}`;
  };
};

/** What the head says once the card left what waits: what became of it, and when. */
const useResult = (outcome: CardOutcome): string => {
  const { t } = useLingui();
  const when = useWhen();
  if (outcome.kind === "settled") {
    return `${outcome.said} · ${when(outcome.at)}`;
  }
  const { state } = outcome;
  if (state.status === "dismissed") {
    const marked = t({ message: "Marked done", context: "a card's result" });
    return `${marked} · ${when(state.updatedAt)}`;
  }
  const back = formatDateTime(state.snoozeUntil);
  return t`Back at ${back}`;
};

/** The head's mark and title: a folded card's toggles it in place, never leaving Grasp. */
const Lead = ({
  expanded,
  onToggle,
  children,
}: {
  expanded: boolean;
  onToggle: (() => void) | undefined;
  children: ReactNode;
}) => {
  if (onToggle === undefined) {
    return <span {...stylex.props(cardStyles.lead)}>{children}</span>;
  }
  return (
    <button
      aria-expanded={expanded}
      onClick={onToggle}
      type="button"
      {...stylex.props(cardStyles.leadButton, focusRing)}
    >
      <span {...stylex.props(cardStyles.lead)}>{children}</span>
    </button>
  );
};

/** What the head says once the card left what waits. */
const Result = ({ outcome, id }: { outcome: CardOutcome; id: string }) => (
  <span id={id} {...stylex.props(cardStyles.result, arrival.fade)}>
    <Text as="span" color="muted" size="xs">
      {useResult(outcome)}
    </Text>
  </span>
);

/** The chevron that opens a folded notice whole, and folds it again. */
const FoldToggle = ({
  folded,
  onToggle,
}: {
  folded: boolean;
  onToggle: () => void;
}) => {
  const { t } = useLingui();
  return (
    <Button
      aria-expanded={!folded}
      aria-label={
        folded
          ? t({ message: "Open", context: "opens a small card whole" })
          : t({ message: "Fold", context: "folds a card to its head" })
      }
      onClick={onToggle}
      size="icon-xs"
      variant="ghost"
    >
      <span {...stylex.props(cardStyles.chevron, !folded && cardStyles.turned)}>
        <Icon icon={ChevronDownIcon} />
      </span>
    </Button>
  );
};

/** A card's head. */
export const CardHead = ({
  item,
  outcome,
  folded,
  onFold,
  busy,
  onUndo,
  titleId,
  resultId,
  heading,
}: {
  item: HomeItem;
  outcome: CardOutcome | undefined;
  /** A notice folded to its head; `undefined` for a card that never folds. */
  folded: boolean | undefined;
  onFold: () => void;
  busy: boolean;
  onUndo: () => void;
  titleId: string;
  resultId: string;
  /** Where focus stays once the card's body went with the button pressed. */
  heading: RefObject<HTMLSpanElement | null>;
}) => {
  const { t } = useLingui();
  const open = outcome === undefined;
  const { subject } = item;
  const card = subject.kind === "briefNotice" ? subject.card : undefined;
  const toggle = open && folded !== undefined ? onFold : undefined;
  let mark = <HomeSourceMark source={item.source} />;
  if (outcome?.kind === "setAside" && outcome.state.status === "snoozed") {
    mark = <Icon icon={BellIcon} />;
  } else if (!open) {
    mark = <CompletionCheckmark scale="md" />;
  }
  return (
    <div {...stylex.props(cardStyles.bar, !open && cardStyles.barDone)}>
      <Lead expanded={folded !== true} onToggle={toggle}>
        <span key={open ? "open" : "left"} {...stylex.props(cardStyles.mark)}>
          {mark}
        </span>
        <span {...stylex.props(cardStyles.heading)}>
          <span
            id={titleId}
            ref={heading}
            tabIndex={-1}
            {...stylex.props(focusRingText)}
          >
            <Text as="span" color={open ? "default" : "muted"} size="lg">
              <span {...stylex.props(cardStyles.title)}>{item.title}</span>
            </Text>
          </span>
          {open && folded === true ? (
            <Text as="span" color="muted" size="xs">
              {item.context}
            </Text>
          ) : null}
          {outcome === undefined ? null : (
            <Result id={resultId} outcome={outcome} />
          )}
        </span>
      </Lead>
      {open && card !== undefined ? <Thumbs card={card} /> : null}
      {toggle === undefined ? null : (
        <FoldToggle folded={folded === true} onToggle={toggle} />
      )}
      {/* Only what was put off or marked done is undone: a verdict acted already. */}
      {outcome?.kind === "setAside" ? (
        <span {...stylex.props(arrival.fade)}>
          <Button disabled={busy} onClick={onUndo} size="sm" variant="ghost">
            {t({
              message: "Undo",
              context: "puts a card set aside back on Home",
            })}
          </Button>
        </span>
      ) : null}
    </div>
  );
};
