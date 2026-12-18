import { Button } from "@grasp-os/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from "@grasp-os/ui/components/dropdown-menu";
import { Spinner } from "@grasp-os/ui/components/spinner";
import {
  Icon,
  EllipsisIcon,
  InboxIcon,
  PencilIcon,
  RefreshCwIcon,
} from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { useChatEdge, useChatToggles } from "../chat/global-chat.tsx";
import { Why } from "../why-tooltip.tsx";
import { homeStyles } from "./home-styles.ts";

// Home's own buttons, quiet at the page's corner beside the chat's: Look
// again, which has Grasp check the connected apps anew, and Tune Home, in a
// menu with what Grasp filtered out where there is such a list.

/** Has Grasp check the connected apps again; it turns while it does, and says why while it can't. */
const LookAgain = ({
  canLook,
  looking,
  onLookAgain,
}: {
  canLook: boolean;
  looking: boolean;
  onLookAgain: () => void;
}) => {
  const { t } = useLingui();
  const again = t({
    message: "Look again",
    context: "Grasp checks the connected apps again",
  });
  const now = looking ? t`Checking…` : again;
  return (
    <Why why={canLook ? now : t`Connect an AI provider in Settings first.`}>
      <Button
        aria-busy={looking || undefined}
        aria-label={now}
        disabled={looking || !canLook}
        focusableWhenDisabled
        onClick={onLookAgain}
        size="icon-xs"
        variant="ghost"
      >
        {looking ? <Spinner /> : <Icon icon={RefreshCwIcon} />}
      </Button>
    </Why>
  );
};

/** Opens Home's preferences; beside what Grasp filtered out, from a menu. */
const Tune = ({
  canReview,
  onTune,
  onFiltered,
}: {
  onTune: () => void;
  canReview: boolean;
  onFiltered: () => void;
}) => {
  const { t } = useLingui();
  const tune = t({ message: "Tune Home", context: "opens Home's preferences" });
  if (!canReview) {
    return (
      <Button
        aria-haspopup="dialog"
        aria-label={tune}
        onClick={onTune}
        size="icon-xs"
        variant="ghost"
      >
        <Icon icon={PencilIcon} />
      </Button>
    );
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button aria-label={t`Home menu`} size="icon-xs" variant="ghost">
          <Icon icon={EllipsisIcon} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={onTune}>
          <Icon icon={PencilIcon} />
          {tune}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={onFiltered}>
          <Icon icon={InboxIcon} />
          {t`Filtered by Grasp`}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

export const HomeCorner = ({
  canLook,
  canReview,
  looking,
  onLookAgain,
  onTune,
  onFiltered,
}: {
  /** Whether the company has an AI provider to look with; undefined where Home makes no brief. */
  canLook: boolean | undefined;
  /** Whether there is a list of what Grasp filtered out. */
  canReview: boolean;
  looking: boolean;
  onLookAgain: () => void;
  onTune: () => void;
  onFiltered: () => void;
}) => {
  const toggles = useChatToggles();
  const { mode: edgeMode } = useChatEdge();
  const besideChat = toggles && !edgeMode;
  return (
    <div
      {...stylex.props(
        homeStyles.corner,
        besideChat && homeStyles.cornerBesideChat
      )}
    >
      {canLook === undefined ? null : (
        <LookAgain
          canLook={canLook}
          looking={looking}
          onLookAgain={onLookAgain}
        />
      )}
      <Tune canReview={canReview} onFiltered={onFiltered} onTune={onTune} />
    </div>
  );
};
