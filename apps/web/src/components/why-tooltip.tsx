import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@grasp-os/ui/components/tooltip";
import type { ReactElement } from "react";

/**
 * A control in Damsko's Tooltip, which says `why` it can't be used now on
 * hover and focus, and opens not at all while it can be. Always the same
 * tree, so the control is not drawn anew, and focus kept, as `why` comes
 * and goes (giving and taking a Button's own `tooltip` draws it anew). Its
 * words are there only while there is a reason: the control's description
 * (`aria-describedby`) never names one it doesn't have.
 */
export const Why = ({
  why,
  children,
}: {
  why: string | undefined;
  children: ReactElement;
}) => (
  <Tooltip disabled={why === undefined}>
    <TooltipTrigger asChild>{children}</TooltipTrigger>
    {why === undefined ? null : <TooltipContent>{why}</TooltipContent>}
  </Tooltip>
);
