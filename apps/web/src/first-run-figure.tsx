import { AgentFigure } from "./agents/figure/agent-figure.tsx";
import { stephensLook } from "./agents/figure/look.ts";
import { useLessMotion } from "./brain/less-motion.ts";

export const FirstRunFigure = () => {
  const still = useLessMotion();
  return <AgentFigure look={stephensLook} size="lg" still={still} />;
};
