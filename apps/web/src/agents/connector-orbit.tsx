import { nothing, useReducedMotion } from "@grasp-os/ui/lib/utils";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useLayoutEffect, useRef } from "react";

import { ProviderMark } from "../connections/provider-mark.tsx";
import { orbitPlace, spreadOf } from "./connector-orbit-path.ts";
import { haloConnectorLimit } from "./new-agent-connectors.ts";
import type { SetupConnector } from "./new-agent-connectors.ts";
import { newAgentStyles } from "./new-agent-styles.ts";

/** Puts every mark of `ring` where it is at `seconds`, each `spreadAt` of the way out. */
const place = (
  ring: HTMLElement,
  seconds: number,
  spreadAt: (index: number) => number
) => {
  const marks = ring.querySelectorAll<HTMLElement>("[data-connector]");
  for (const [index, mark] of marks.entries()) {
    const { x, y, scale, opacity, front } = orbitPlace(
      index,
      marks.length,
      seconds,
      spreadAt(index)
    );
    mark.style.transform = `translate(-50%, -50%) translate(${x.toFixed(2)}px, ${y.toFixed(2)}px) scale(${scale.toFixed(3)})`;
    mark.style.opacity = opacity.toFixed(3);
    mark.style.zIndex = front ? "2" : "0";
  }
};

/**
 * The workspace's own connectors, up to five, flying out of the Orb and
 * drifting round it, before and behind; `out` false draws them back in.
 * Under reduced motion they stand still around it. Decoration: the card
 * under it says what the agent may use.
 */
export const ConnectorOrbit = ({
  connectors,
  out,
  active,
}: {
  connectors: readonly SetupConnector[];
  out: boolean;
  /** Whether any tool is on: the marks then stand out. */
  active: boolean;
}) => {
  const ring = useRef<HTMLDivElement>(null);
  const still = useReducedMotion();
  const outNow = useRef(out);
  useEffect(() => {
    outNow.current = out;
  }, [out]);
  useLayoutEffect(() => {
    const element = ring.current;
    if (element === null) {
      return nothing;
    }
    if (still) {
      place(element, 0, () => 1);
      return nothing;
    }
    place(element, 0, () => 0);
    let frame = 0;
    let previous: number | undefined;
    let seconds = 0;
    let sinceIn = 0;
    const step = (ms: number) => {
      // A tab come back to carries on from where it stood, with no leap.
      const dt = Math.min(0.05, (ms - (previous ?? ms)) / 1000);
      previous = ms;
      seconds += dt;
      sinceIn = outNow.current ? 0 : sinceIn + dt;
      place(element, seconds, (index) => spreadOf(index, seconds, sinceIn));
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [still]);
  return (
    <div aria-hidden="true" ref={ring} {...stylex.props(newAgentStyles.orbit)}>
      {connectors.slice(0, haloConnectorLimit).map((connector) => (
        <div
          key={connector.key}
          data-active={active ? "true" : undefined}
          data-connector={connector.id}
          data-slot="connector-halo-badge"
          {...stylex.props(newAgentStyles.orbitMark)}
        >
          <span
            {...stylex.props(
              newAgentStyles.orbitFace,
              active && newAgentStyles.orbitFaceActive
            )}
          >
            <ProviderMark
              decorative
              id={connector.id}
              logo={connector.logo}
              name={connector.name}
              size="sm"
            />
          </span>
        </div>
      ))}
    </div>
  );
};
