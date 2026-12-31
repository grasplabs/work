import { MessageFooter } from "@grasp-os/ui/components/message";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@grasp-os/ui/components/tooltip";
import { focusRingText } from "@grasp-os/ui/lib/styles";
import type { LayoutStyle } from "@grasp-os/ui/lib/utils";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { use } from "react";

import { formatDateTime } from "../../format.ts";
import { useToday } from "../../hooks/use-minute.ts";
import { messageTime } from "../list/chat-history.ts";
import { TalkContext } from "./talk-bubble.tsx";

/** The exact local date and time are available on hover, focus and press. */
export const SentAt = ({ at, style }: { at: string; style?: LayoutStyle }) => {
  const { i18n } = useLingui();
  const today = useToday();
  const label = messageTime(at, i18n.locale, today);
  // In a chat with a Soul, the time stands over a group of messages.
  const talks = use(TalkContext) !== undefined;
  if (label === "" || talks) {
    return null;
  }
  return (
    <MessageFooter style={style}>
      <Tooltip toggleable>
        <TooltipTrigger asChild tabIndex={0}>
          <time dateTime={at} {...stylex.props(focusRingText)}>
            {label}
          </time>
        </TooltipTrigger>
        <TooltipContent>{formatDateTime(at)}</TooltipContent>
      </Tooltip>
    </MessageFooter>
  );
};
