import { AgentOrb } from "./agents/orb/agent-orb.tsx";
import { stephensPalette } from "./agents/orb/palette.ts";

export const FirstRunFigure = () => (
  <AgentOrb follow live palette={stephensPalette} size="xl" />
);
