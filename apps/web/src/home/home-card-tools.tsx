import { Button } from "@grasp-os/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@grasp-os/ui/components/dropdown-menu";
import {
  BellIcon,
  CheckIcon,
  Icon,
  MessageCircleIcon,
} from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";

import { useAskInChat } from "../chat/global-chat.tsx";
import { useMinute } from "../use-minute.ts";
import type { HomeItem } from "./home-items.ts";
import { snoozeChoices } from "./snooze-choices.ts";

// A card's own tools, as icons after its answers: Ask in chat, which
// starts a question about the card in Grasp's chat for the person to
// read and send (a title can hold words from outside Grasp, so nothing is
// sent unread); over a draft of the person's it is offered above the box,
// to add after their words (`useAskInChat`); Remind me later, which puts
// it off until a time the person picks, for them alone, and it comes back on its own then; and
// Mark done, only on what settles nothing (a notice), never on what
// waits for a decision.

/** The card's tools: ask in chat, remind me later, and mark done. */
export const CardTools = ({
  item,
  busy,
  question,
  onSnooze,
  onDone,
}: {
  item: HomeItem;
  busy: boolean;
  /** What its chat button starts with, and its name; without, what the card is about. */
  question?: { label: string; text: string; primary: boolean } | undefined;
  onSnooze: (until: Date) => void;
  /** Sets it aside as done; none on what waits for a decision. */
  onDone: (() => void) | undefined;
}) => {
  const { t } = useLingui();
  const ask = useAskInChat();
  const now = useMinute();
  const { title, subject } = item;
  let dismissLabel = t`Mark done`;
  if (subject.kind === "brief") {
    dismissLabel =
      subject.entry.kind === "meeting"
        ? t`Hide meeting`
        : (subject.entry.dismissLabel ?? t`Dismiss`);
  }
  const words = {
    inAnHour: t`In an hour`,
    laterToday: t`This afternoon`,
    tomorrowMorning: t`Tomorrow morning`,
    nextWeek: t`Next week`,
  };
  return (
    <>
      {ask !== undefined && question?.primary === true ? (
        <Button
          disabled={busy}
          onClick={() => {
            ask(question.text, title);
          }}
        >
          {t`Answer in chat`}
        </Button>
      ) : null}
      {ask === undefined || question?.primary === true ? null : (
        <Button
          aria-label={question?.label ?? t`Ask in chat`}
          onClick={() => {
            // The title quoted whole: it may end in its own question mark.
            ask(
              question?.text ??
                t`What is this about, and what should I do next? “${title}”`,
              title
            );
          }}
          size="icon"
          variant="outline"
        >
          <Icon icon={MessageCircleIcon} />
        </Button>
      )}
      {item.snoozable ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              aria-label={t`Remind me later`}
              disabled={busy}
              size="icon"
              variant="outline"
            >
              <Icon icon={BellIcon} />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent>
            {snoozeChoices(now).map(({ choice, until }) => (
              <DropdownMenuItem
                key={choice}
                onSelect={() => {
                  onSnooze(until);
                }}
              >
                {words[choice]}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
      {onDone === undefined ? null : (
        <Button
          aria-label={dismissLabel}
          disabled={busy}
          onClick={onDone}
          size="icon"
          variant="outline"
        >
          <Icon icon={CheckIcon} />
        </Button>
      )}
    </>
  );
};
