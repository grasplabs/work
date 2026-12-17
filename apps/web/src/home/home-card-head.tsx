import type { ReplyBriefEntry } from "@grasp-os/shared/home-preferences";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import { Text } from "@grasp-os/ui/components/text";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@grasp-os/ui/components/tooltip";
import { BellIcon, CircleMinusIcon, Icon } from "@grasp-os/ui/lib/icons";
import { focusRing, focusRingText } from "@grasp-os/ui/lib/styles";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import type { ComponentProps, RefObject } from "react";

import { formatDateTime, formatSince, formatTime } from "../format.ts";
import { useMinute } from "../use-minute.ts";
import { arrival } from "./collapsible-section.tsx";
import { CompletionCheckmark } from "./completion-checkmark.tsx";
import { cardStyles } from "./home-card-styles.ts";
import type { CardOutcome } from "./home-card.tsx";
import type { HomeItem } from "./home-items.ts";
import { isMail } from "./home-mail-stack.ts";
import { HomeSourceMark } from "./home-source-badge.tsx";

// A card's head: its source's mark and its title, what to do. The mark
// says whose it is (the connection's provider, and its account where the
// title doesn't), by keyboard and pointer alike. Once the card left what
// waits: a mark for what became of it (a tick, approved, answered or
// marked done; a neutral one, declined; a bell, put off), the title
// muted, what became of it in a word and when, and Undo only for what was
// put off or marked done: a verdict acted already, and is never undone
// here. An Undo core refused says why beside it.

/** When `iso` was, from `now`: the time today, "yesterday" with it, else the date and time. */
const useWhen = () => {
  const { t } = useLingui();
  const now = useMinute();
  return (iso: string) => {
    const at = new Date(iso);
    const yesterday = new Date(now);
    yesterday.setDate(now.getDate() - 1);
    if (at.toDateString() === yesterday.toDateString()) {
      const clock = formatTime(at);
      return t`yesterday ${clock}`;
    }
    return formatSince(at, now);
  };
};

/** What the head says once the card left what waits: what became of it, in a word, and when. */
const useResult = (outcome: CardOutcome): string => {
  const { t } = useLingui();
  const when = useWhen();
  if (outcome.kind === "settled") {
    const time = when(outcome.at);
    if (outcome.result === "approved") {
      return t`Approved · ${time}`;
    }
    if (outcome.result === "declined") {
      return t`Declined · ${time}`;
    }
    if (outcome.result === "sent") {
      return t`Sent · ${time}`;
    }
    return t`Answered · ${time}`;
  }
  if (outcome.kind === "muted") {
    const time = when(outcome.state.updatedAt);
    return t`Left out similar · ${time}`;
  }
  const { state } = outcome;
  if (state.status === "dismissed") {
    const time = when(state.updatedAt);
    return t`Marked done · ${time}`;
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

/** The mark for what became of a card that left. */
const LeftMark = ({ outcome }: { outcome: CardOutcome }) => {
  if (outcome.kind === "muted") {
    return (
      <span {...stylex.props(cardStyles.declined)}>
        <Icon icon={CircleMinusIcon} />
      </span>
    );
  }
  if (outcome.kind === "setAside") {
    return outcome.state.status === "snoozed" ? (
      <Icon icon={BellIcon} />
    ) : (
      <CompletionCheckmark scale="md" />
    );
  }
  return outcome.result === "declined" ? (
    <span {...stylex.props(cardStyles.declined)}>
      <Icon icon={CircleMinusIcon} />
    </span>
  ) : (
    <CompletionCheckmark scale="md" />
  );
};

/**
 * The source mark's button: its tooltip shows the button's own name, so
 * a screen reader hears it once, as Damsko's icon buttons do, never again
 * as its description.
 */
const MarkButton = ({
  label,
  children,
  ...trigger
}: ComponentProps<"button"> & { label: string }) => (
  <button
    {...trigger}
    aria-describedby={undefined}
    aria-label={label}
    type="button"
    {...stylex.props(cardStyles.markButton, focusRing)}
  >
    {children}
  </button>
);

/**
 * Whose the card is, on its source's mark: the provider, with the account
 * where the title doesn't name it; Grasp for what Grasp itself asks.
 */
const SourceMark = ({ item }: { item: HomeItem }) => {
  const { t } = useLingui();
  const { source, title } = item;
  const provider = source?.name ?? "Grasp";
  const account = source?.account ?? undefined;
  const label =
    account === undefined || title.includes(account)
      ? provider
      : t`${provider} (${account})`;
  return (
    <Tooltip toggleable>
      <TooltipTrigger asChild>
        <MarkButton label={label}>
          <HomeSourceMark source={source} />
        </MarkButton>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
};

const Sender = ({
  mail,
  urgent,
}: {
  mail: ReplyBriefEntry;
  urgent: boolean;
}) => {
  const { t } = useLingui();
  const when = useWhen();
  return (
    <span {...stylex.props(cardStyles.sender)}>
      {mail.from !== null && (
        <Text as="span" size="sm" weight="medium">
          {mail.from}
        </Text>
      )}
      <Text as="span" size="xs" color="muted">
        {when(mail.latestAt)}
      </Text>
      {urgent && <Badge size="sm" variant="warning">{t`Urgent`}</Badge>}
    </span>
  );
};

/** A card's head. */
export const CardHead = ({
  item,
  outcome,
  busy,
  problem,
  onUndo,
  onHoverChange,
  titleId,
  resultId,
  heading,
}: {
  item: HomeItem;
  outcome: CardOutcome | undefined;
  busy: boolean;
  /** Why core refused what was last asked: said beside Undo once the card left. */
  problem: string | undefined;
  onUndo: () => void;
  /** Pointer entered or left the done card's bar, pausing its 15 s fade-out. */
  onHoverChange?: (hovered: boolean) => void;
  titleId: string;
  resultId: string;
  /** Where focus stays once the card's body went with the button pressed. */
  heading: RefObject<HTMLSpanElement | null>;
}) => {
  const { t } = useLingui();
  const open = outcome === undefined;
  const mail = open && isMail(item) ? item.subject.entry : undefined;
  const title = (
    <Text as="span" color={open ? "default" : "muted"} size="lg">
      <span {...stylex.props(open ? cardStyles.title : cardStyles.titleDone)}>
        {mail?.subject ?? item.title}
      </span>
    </Text>
  );
  return (
    <div
      onPointerEnter={(event) => {
        if (event.pointerType === "touch") {
          return;
        }
        onHoverChange?.(true);
      }}
      onPointerLeave={() => {
        onHoverChange?.(false);
      }}
      {...stylex.props(
        cardStyles.bar,
        mail && cardStyles.mailBar,
        !open && cardStyles.barDone
      )}
    >
      <span {...stylex.props(cardStyles.lead)}>
        <span key={open ? "open" : "left"} {...stylex.props(cardStyles.mark)}>
          {outcome === undefined ? (
            <SourceMark item={item} />
          ) : (
            <LeftMark outcome={outcome} />
          )}
        </span>
        <span {...stylex.props(cardStyles.heading)}>
          {mail && <Sender mail={mail} urgent={item.urgent} />}
          <span
            id={titleId}
            ref={heading}
            tabIndex={-1}
            title={open ? undefined : item.title}
            {...stylex.props(cardStyles.titleBox, focusRingText)}
          >
            {title}
          </span>
          {outcome === undefined ? null : (
            <Result id={resultId} outcome={outcome} />
          )}
        </span>
      </span>
      {/* Only what was put off, marked done or left out is undone: a verdict acted already. */}
      {outcome && outcome.kind !== "settled" ? (
        <span {...stylex.props(cardStyles.undo, arrival.fade)}>
          <Button disabled={busy} onClick={onUndo} size="sm" variant="ghost">
            {t({
              message: "Undo",
              context: "puts a card set aside back on Home",
            })}
          </Button>
          {problem === undefined ? null : (
            <p role="alert" {...stylex.props(cardStyles.undoProblem)}>
              {problem}
            </p>
          )}
        </span>
      ) : null}
    </div>
  );
};
