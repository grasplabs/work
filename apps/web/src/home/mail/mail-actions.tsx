import { Button } from "@grasp-os/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@grasp-os/ui/components/dropdown-menu";
import {
  BellIcon,
  CheckIcon,
  EllipsisIcon,
  EyeOffIcon,
  Icon,
  MessageCircleIcon,
  XIcon,
} from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";
import type { ReactNode } from "react";

import { useMinute } from "../../hooks/use-minute.ts";
import { useNarrow } from "../../hooks/use-narrow.ts";
import { snoozeChoices } from "../snooze-choices.ts";

// What can be done with a mail but answer it: put it off, dismiss it or
// mark it done, as three quiet icons, and behind one more what is rarely
// wanted. A phone has them all in one menu.

/** The ways to settle a mail with no reply. */
export interface MailSettle {
  onSnooze: (until: Date) => void;
  /** It needs nothing from the person. */
  onDismiss: () => void;
  /** The person took care of it. */
  onDone: () => void;
  /** Adds a topic like this to what Home leaves out, and puts the mail away. */
  onMute: () => void;
  /** The person keeps as many such topics as there can be. */
  muteFull: boolean;
}

/** When what is put off comes back, as a menu's items. */
export const SnoozeItems = ({ onSnooze }: Pick<MailSettle, "onSnooze">) => {
  const { t } = useLingui();
  const words = {
    inAnHour: t`In an hour`,
    laterToday: t`This afternoon`,
    tomorrowMorning: t`Tomorrow morning`,
    nextWeek: t`Next week`,
  };
  return snoozeChoices(useMinute()).map(({ choice, until }) => (
    <DropdownMenuItem
      key={choice}
      onSelect={() => {
        onSnooze(until);
      }}
    >
      {words[choice]}
    </DropdownMenuItem>
  ));
};

/** What has no room of its own at a card's foot, behind one icon. */
export const MoreMenu = ({
  busy,
  children,
}: {
  busy: boolean;
  children: ReactNode;
}) => {
  const { t } = useLingui();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          aria-label={t`More actions`}
          disabled={busy}
          size="icon-sm"
          variant="ghost"
        >
          <Icon icon={EllipsisIcon} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">{children}</DropdownMenuContent>
    </DropdownMenu>
  );
};

/** What is rarely wanted: to talk the reply over in Grasp's chat, and to leave such mail out from now on. */
const RareItems = ({
  settle: { muteFull, onMute },
  onAsk,
}: {
  settle: MailSettle;
  onAsk: (() => void) | undefined;
}) => {
  const { t } = useLingui();
  return (
    <>
      {onAsk === undefined ? null : (
        <DropdownMenuItem icon={MessageCircleIcon} onSelect={onAsk}>
          {t`Adjust in chat`}
        </DropdownMenuItem>
      )}
      <DropdownMenuItem disabled={muteFull} icon={EyeOffIcon} onSelect={onMute}>
        {muteFull
          ? t`Your Don't show me list is full. Remove one in Home preferences.`
          : t`Don't show similar`}
      </DropdownMenuItem>
    </>
  );
};

/** Puts a mail off, dismisses it or marks it done, and what is rarely wanted. */
export const QuietActions = ({
  busy,
  dismissLabel,
  settle,
  onAsk,
}: {
  busy: boolean;
  /** What dismissing it says in this mail's own words, where Grasp gave it some. */
  dismissLabel: string | null;
  settle: MailSettle;
  onAsk: (() => void) | undefined;
}) => {
  const { t } = useLingui();
  const narrow = useNarrow();
  const { onSnooze, onDismiss, onDone } = settle;
  const dismiss =
    dismissLabel ??
    t({ message: "Dismiss", context: "a mail that needs nothing" });
  if (narrow) {
    return (
      <MoreMenu busy={busy}>
        <DropdownMenuGroup>
          <DropdownMenuLabel>{t`Snooze`}</DropdownMenuLabel>
          <SnoozeItems onSnooze={onSnooze} />
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem icon={XIcon} onSelect={onDismiss}>
          {dismiss}
        </DropdownMenuItem>
        <DropdownMenuItem icon={CheckIcon} onSelect={onDone}>
          {t`Mark done`}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <RareItems onAsk={onAsk} settle={settle} />
      </MoreMenu>
    );
  }
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            aria-label={t`Snooze`}
            disabled={busy}
            size="icon-sm"
            tooltip={t`Snooze: back here later`}
            variant="ghost"
          >
            <Icon icon={BellIcon} />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <SnoozeItems onSnooze={onSnooze} />
        </DropdownMenuContent>
      </DropdownMenu>
      <Button
        aria-label={dismiss}
        disabled={busy}
        onClick={onDismiss}
        size="icon-sm"
        tooltip={dismissLabel ?? t`Dismiss: it needs nothing from you`}
        variant="ghost"
      >
        <Icon icon={XIcon} />
      </Button>
      <Button
        aria-label={t`Mark done`}
        disabled={busy}
        onClick={onDone}
        size="icon-sm"
        tooltip={t`Mark done: you took care of it`}
        variant="ghost"
      >
        <Icon icon={CheckIcon} />
      </Button>
      <MoreMenu busy={busy}>
        <RareItems onAsk={onAsk} settle={settle} />
      </MoreMenu>
    </>
  );
};
