import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@grasp-os/ui/components/tooltip";
import type { TooltipContentProps } from "@grasp-os/ui/components/tooltip";
import { useLingui } from "@lingui/react/macro";
import type { ReactElement } from "react";

import type { ModelsUnavailable } from "./global-chat.tsx";

export const useStarterReason = (
  unavailable: ModelsUnavailable | undefined,
  loading: boolean,
  busy: boolean
) => {
  const { t } = useLingui();
  if (unavailable?.why === "read") {
    return unavailable.offline
      ? t`Grasp can't be reached.`
      : t`Models didn't load.`;
  }
  if (unavailable?.why === "personal") {
    return unavailable.text;
  }
  if (unavailable?.why === "provider") {
    return t`No AI provider connected.`;
  }
  if (loading) {
    return t`Loading models…`;
  }
  return busy ? t`Sending a message…` : undefined;
};

// Keep the control in the tab order. While its action is unavailable a
// press only explains why, including on screens without hover.
export const StarterTip = ({
  reason,
  side,
  children,
}: {
  reason: string | undefined;
  side?: TooltipContentProps["side"];
  children: ReactElement;
}) => (
  <Tooltip disabled={reason === undefined} toggleable={reason !== undefined}>
    <TooltipTrigger
      asChild
      aria-disabled={reason === undefined ? undefined : true}
    >
      {children}
    </TooltipTrigger>
    <TooltipContent side={side}>{reason}</TooltipContent>
  </Tooltip>
);
