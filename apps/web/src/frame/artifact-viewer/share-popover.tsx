import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "@grasp-os/ui/components/popover";
import {
  CheckIcon,
  Icon,
  LinkIcon,
  MessageCircleIcon,
  ShareIcon,
} from "@grasp-os/ui/lib/icons";
import { colors, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

import { useCopy } from "../../copy.ts";

// Share, beside Export in the Artifact workspace's bar: who may read the
// file now, as core says (its audience, and what that means, in plain
// words; never a share of the page's own), with the ways to share it
// further that core offers for it (a skill's shares with the company or a
// team), its link to copy, and Open in chat, which starts a question about
// it in Grasp's chat.

const styles = stylex.create({
  content: { width: "min(22rem, calc(100vw - 2rem))" },
  stack: { display: "flex", flexDirection: "column", gap: space["3"] },
  who: {
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
    gap: space["2"],
  },
  actions: {
    display: "flex",
    flexDirection: "column",
    alignItems: "stretch",
    gap: space["1"],
  },
  copied: { color: colors.primary },
});

/** One way core offers to share the file further. */
export interface ShareAction {
  label: string;
  onSelect: () => void;
  disabled?: boolean;
}

/** Every prop a SharePopover takes. */
export interface SharePopoverProps {
  /** Who may read it now: its audience in a word or two ("Only you"). */
  audience: ReactNode;
  /** What that means, in a sentence. */
  explanation: ReactNode;
  /** The ways core offers to share it further, if any. */
  actions?: readonly ShareAction[];
  /** Starts a question about it in Grasp's chat; none where the chat isn't on the page. */
  onOpenInChat?: (() => void) | undefined;
}

/** No share actions: a page that can't share the file. */
const noActions: readonly ShareAction[] = [];

/** Share (see the file's head). */
export const SharePopover = ({
  audience,
  explanation,
  actions = noActions,
  onOpenInChat,
}: SharePopoverProps) => {
  const { t } = useLingui();
  const { copied, copy } = useCopy();
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button size="sm" variant="ghost">
          {t`Share`}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" style={styles.content}>
        <div {...stylex.props(styles.stack)}>
          <PopoverHeader>
            <PopoverTitle>{t`Who has access`}</PopoverTitle>
          </PopoverHeader>
          <div {...stylex.props(styles.who)}>
            <Badge variant="secondary">{audience}</Badge>
            <PopoverDescription>{explanation}</PopoverDescription>
          </div>
          <div {...stylex.props(styles.actions)}>
            {actions.map((action) => (
              <Button
                disabled={action.disabled}
                key={action.label}
                onClick={() => {
                  action.onSelect();
                }}
                size="sm"
                variant="outline"
              >
                <Icon icon={ShareIcon} />
                {action.label}
              </Button>
            ))}
            <Button
              onClick={() => {
                void copy(globalThis.location.href);
              }}
              size="sm"
              variant="outline"
            >
              <Icon icon={copied ? CheckIcon : LinkIcon} />
              {copied ? (
                <span {...stylex.props(styles.copied)}>{t`Copied`}</span>
              ) : (
                t`Copy link`
              )}
            </Button>
            {onOpenInChat === undefined ? null : (
              <Button onClick={onOpenInChat} size="sm" variant="outline">
                <Icon icon={MessageCircleIcon} />
                {t`Open in chat`}
              </Button>
            )}
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
};
