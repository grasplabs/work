// The ground a panel's content stands on, set by the panels' card in each of its states and read
// by what fades into it (chat/thread/soul-line.tsx). Outside the panels it is the page card's own
// ground (`sidebarCard`).
import { colors } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

export const panelGround = stylex.defineVars({ color: colors.sidebarCard });
