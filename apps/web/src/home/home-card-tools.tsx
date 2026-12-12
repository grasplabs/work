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

import { openChat } from "../chat/chat-layout.ts";
import { useChatComposer } from "../chat/global-chat.tsx";
import { useMinute } from "../use-minute.ts";
import type { HomeItem } from "./home-items.ts";
import { snoozeChoices } from "./snooze-choices.ts";

// A card's own tools, as icons after its answers: Ask in chat, which
// opens Grasp's chat asking about the card; Remind me later, which puts
// it off until a time the person picks, for them alone, and it comes back
// on its own then; and Mark done, only on what settles nothing (a notice),
// never on what waits for a decision.

/** What Ask in chat asks Grasp about `item`. */
export const useAskOf = (item: HomeItem): string => {
  const { t } = useLingui();
  const { subject, title } = item;
  if (subject.kind === "briefNotice") {
    const { summary } = subject.card;
    const tool = subject.card.source.name;
    return t`Tell me more about this from ${tool}: ${title}. ${summary}`;
  }
  return t`Help me with this from Home: ${title}. What is it about, and what should I do next?`;
};

/** The card's tools: ask in chat, remind me later, and mark done. */
export const CardTools = ({
  item,
  busy,
  onSnooze,
  onDone,
}: {
  item: HomeItem;
  busy: boolean;
  onSnooze: (until: Date) => void;
  /** Sets it aside as done; none on what waits for a decision. */
  onDone: (() => void) | undefined;
}) => {
  const { t } = useLingui();
  const composer = useChatComposer();
  const question = useAskOf(item);
  const now = useMinute();
  const words = {
    inAnHour: t`In an hour`,
    laterToday: t`This afternoon`,
    tomorrowMorning: t`Tomorrow morning`,
    nextWeek: t`Next week`,
  };
  return (
    <>
      <Button
        aria-label={t`Ask in chat`}
        disabled={busy || (composer !== undefined && composer.text !== "")}
        onClick={() => {
          openChat();
          // A title or summary can contain instructions from outside Grasp.
          // Let the person inspect it and never replace their own draft.
          if (composer?.text === "") {
            composer.onText(question);
          }
        }}
        size="icon"
        variant="outline"
      >
        <Icon icon={MessageCircleIcon} />
      </Button>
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
          aria-label={t`Mark done`}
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
