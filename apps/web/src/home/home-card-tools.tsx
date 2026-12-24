import { withoutAddresses } from "@grasp-os/shared/named-addresses";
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
  Icon,
  MessageCircleIcon,
} from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";

import { useAskInChat } from "../chat/global-chat.tsx";
import { useNarrow } from "../use-narrow.ts";
import type { HomeItem } from "./home-items.ts";
import { MoreMenu, SnoozeItems } from "./home-mail-actions.tsx";

// A card's own tools, as quiet icons at its foot's end, as a mail's are, and
// on a phone in one menu: Ask in chat, which
// starts a question about the card in Grasp's chat for the person to
// read and send (a title can hold words from outside Grasp, so nothing is
// sent unread, nor with a web address, which would count as one the person
// typed: core's chat-addresses.ts); over a draft of the person's it is offered above the box,
// to add after their words (`useAskInChat`); Remind me later, which puts
// it off until a time the person picks, for them alone, and it comes back on its own then; and
// Mark done, only on what settles nothing (a notice), never on what
// waits for a decision. A mail has its own (home-mail-actions.tsx).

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
  const ask = useAskInChat();
  const narrow = useNarrow();
  const { subject } = item;
  const title = withoutAddresses(item.title);
  const later = t`Remind me later`;
  const inChat = t`Ask in chat`;
  const done = subject.kind === "brief" ? t`Hide meeting` : t`Mark done`;
  const onAsk =
    ask === undefined
      ? undefined
      : () => {
          // The title quoted whole: it may end in its own question mark.
          ask(
            t`What is this about, and what should I do next? “${title}”`,
            item.title
          );
        };
  if (narrow) {
    return (
      <MoreMenu busy={busy}>
        <DropdownMenuGroup>
          <DropdownMenuLabel>{later}</DropdownMenuLabel>
          <SnoozeItems onSnooze={onSnooze} />
        </DropdownMenuGroup>
        {onAsk === undefined && onDone === undefined ? null : (
          <DropdownMenuSeparator />
        )}
        {onAsk === undefined ? null : (
          <DropdownMenuItem icon={MessageCircleIcon} onSelect={onAsk}>
            {inChat}
          </DropdownMenuItem>
        )}
        {onDone === undefined ? null : (
          <DropdownMenuItem icon={CheckIcon} onSelect={onDone}>
            {done}
          </DropdownMenuItem>
        )}
      </MoreMenu>
    );
  }
  return (
    <>
      {onAsk === undefined ? null : (
        <Button
          aria-label={inChat}
          onClick={onAsk}
          size="icon-sm"
          tooltip={inChat}
          variant="ghost"
        >
          <Icon icon={MessageCircleIcon} />
        </Button>
      )}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            aria-label={later}
            disabled={busy}
            size="icon-sm"
            tooltip={later}
            variant="ghost"
          >
            <Icon icon={BellIcon} />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <SnoozeItems onSnooze={onSnooze} />
        </DropdownMenuContent>
      </DropdownMenu>
      {onDone === undefined ? null : (
        <Button
          aria-label={done}
          disabled={busy}
          onClick={onDone}
          size="icon-sm"
          tooltip={done}
          variant="ghost"
        >
          <Icon icon={CheckIcon} />
        </Button>
      )}
    </>
  );
};
