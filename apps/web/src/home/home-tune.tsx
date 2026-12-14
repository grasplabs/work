import { Button } from "@grasp-os/ui/components/button";
import { Icon, PencilIcon } from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";

import { useChatEdge, useChatToggles } from "../chat/global-chat.tsx";
import { homeStyles } from "./home-styles.ts";

/**
 * Home's button for its preferences (home-preferences-dialog.tsx): at the
 * page bar's height, just before the chat's corner button when the card shows
 * one (frame/app-frame.tsx), else in its place. Its name shows as its tooltip.
 */
export const TuneButton = ({ onOpen }: { onOpen: () => void }) => {
  const { t } = useLingui();
  const toggles = useChatToggles();
  const { mode: edgeMode } = useChatEdge();
  const besideChat = toggles && !edgeMode;
  return (
    <Button
      aria-haspopup="dialog"
      aria-label={t({
        message: "Tune Home",
        context: "opens Home's preferences",
      })}
      onClick={onOpen}
      size="icon-xs"
      style={[homeStyles.tune, besideChat && homeStyles.tuneBesideChat]}
      variant="ghost"
    >
      <Icon icon={PencilIcon} />
    </Button>
  );
};
