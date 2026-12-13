import { Button } from "@grasp-os/ui/components/button";
import { Text } from "@grasp-os/ui/components/text";
import { BellIcon, Icon } from "@grasp-os/ui/lib/icons";
import { focusRingText } from "@grasp-os/ui/lib/styles";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import type { RefObject } from "react";

import { formatDateTime } from "../format.ts";
import { useMinute } from "../use-minute.ts";
import { arrival } from "./collapsible-section.tsx";
import { CompletionCheckmark } from "./completion-checkmark.tsx";
import { cardStyles } from "./home-card-styles.ts";
import type { CardOutcome } from "./home-card.tsx";
import type { HomeItem } from "./home-items.ts";
import { HomeSourceMark } from "./home-source-badge.tsx";

// A card's head: its source's mark and its title, what to do. Once it
// left what waits: a tick (or a bell, put off), the title muted, what
// became of it and when, and Undo only for what was put off or marked
// done: a verdict acted already, and is never undone here.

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

/** What the head says once the card left what waits. */
const Result = ({ outcome, id }: { outcome: CardOutcome; id: string }) => (
  <span id={id} {...stylex.props(cardStyles.result, arrival.fade)}>
    <Text as="span" color="muted" size="xs">
      {useResult(outcome)}
    </Text>
  </span>
);

/** A card's head. */
export const CardHead = ({
  item,
  outcome,
  busy,
  onUndo,
  titleId,
  resultId,
  heading,
}: {
  item: HomeItem;
  outcome: CardOutcome | undefined;
  busy: boolean;
  onUndo: () => void;
  titleId: string;
  resultId: string;
  /** Where focus stays once the card's body went with the button pressed. */
  heading: RefObject<HTMLSpanElement | null>;
}) => {
  const { t } = useLingui();
  const open = outcome === undefined;
  let mark = <HomeSourceMark source={item.source} />;
  if (outcome?.kind === "setAside" && outcome.state.status === "snoozed") {
    mark = <Icon icon={BellIcon} />;
  } else if (!open) {
    mark = <CompletionCheckmark scale="md" />;
  }
  return (
    <div {...stylex.props(cardStyles.bar, !open && cardStyles.barDone)}>
      <span {...stylex.props(cardStyles.lead)}>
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
          {outcome === undefined ? null : (
            <Result id={resultId} outcome={outcome} />
          )}
        </span>
      </span>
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
