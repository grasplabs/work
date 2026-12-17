import { Button } from "@grasp-os/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from "@grasp-os/ui/components/dropdown-menu";
import {
  Icon,
  EllipsisIcon,
  InboxIcon,
  PencilIcon,
} from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";

import { useChatEdge, useChatToggles } from "../chat/global-chat.tsx";
import { homeStyles } from "./home-styles.ts";

export const TuneButton = ({
  onOpen,
  onFiltered,
}: {
  onOpen: () => void;
  onFiltered?: (() => void) | undefined;
}) => {
  const { t } = useLingui();
  const toggles = useChatToggles();
  const { mode: edgeMode } = useChatEdge();
  const besideChat = toggles && !edgeMode;
  const tune = t({ message: "Tune Home", context: "opens Home's preferences" });
  if (!onFiltered) {
    return (
      <Button
        aria-haspopup="dialog"
        aria-label={tune}
        onClick={onOpen}
        size="icon-xs"
        style={[homeStyles.tune, besideChat && homeStyles.tuneBesideChat]}
        variant="ghost"
      >
        <Icon icon={PencilIcon} />
      </Button>
    );
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          aria-label={t`Home menu`}
          size="icon-xs"
          style={[homeStyles.tune, besideChat && homeStyles.tuneBesideChat]}
          variant="ghost"
        >
          <Icon icon={EllipsisIcon} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={onOpen}>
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
