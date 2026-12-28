import { Button } from "@grasp-os/ui/components/button";
import { Spinner } from "@grasp-os/ui/components/spinner";
import { Icon, PencilIcon, RefreshCwIcon } from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { useChatEdge, useChatToggles } from "../chat/global-chat.tsx";
import { Why } from "../components/why-tooltip.tsx";
import { homeStyles } from "./home-styles.ts";

// Home's own buttons, quiet at the page's corner beside the chat's: Look
// again, which has Grasp check the connected apps anew, and Tune Home.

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

/** Opens Home's preferences. */
const Tune = ({ onTune }: { onTune: () => void }) => {
  const { t } = useLingui();
  return (
    <Button
      aria-haspopup="dialog"
      aria-label={t({
        message: "Tune Home",
        context: "opens Home's preferences",
      })}
      onClick={onTune}
      size="icon-xs"
      variant="ghost"
    >
      <Icon icon={PencilIcon} />
    </Button>
  );
};

export const HomeCorner = ({
  canLook,
  looking,
  onLookAgain,
  onTune,
}: {
  /** Whether the company has an AI provider to look with; undefined where Home makes no brief. */
  canLook: boolean | undefined;
  looking: boolean;
  onLookAgain: () => void;
  onTune: () => void;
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
      <Tune onTune={onTune} />
    </div>
  );
};
