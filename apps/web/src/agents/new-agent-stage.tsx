import { Button } from "@grasp-os/ui/components/button";
import { Heading } from "@grasp-os/ui/components/heading";
import { Text } from "@grasp-os/ui/components/text";
import { ArrowLeftIcon, Icon, XIcon } from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import type { ReactNode, Ref } from "react";

import { calmPageStyles } from "../frame/calm-page-styles.ts";
import { ConnectorOrbit } from "./connector-orbit.tsx";
import type { SetupConnector } from "./new-agent-connectors.ts";
import { newAgentStyles } from "./new-agent-styles.ts";
import { AgentOrb } from "./orb/agent-orb.tsx";
import type { OrbState } from "./orb/engine.ts";
import type { AgentPalette } from "./orb/palette.ts";
import type { BeatPhase } from "./stage-beats.ts";

/** What is on the stage: the agent alone, its connections, then its chat. */
export type SetupStep = "meet" | "tools" | "chat";

/** The one way out, top-left: a step back, or off the stage. */
export const StageCorner = ({
  onBack,
}: {
  /** None where there is no step to go back to: it closes the stage. */
  onBack: (() => void) | undefined;
}) => {
  const { t } = useLingui();
  return (
    <div {...stylex.props(newAgentStyles.corner, calmPageStyles.clearance)}>
      {onBack === undefined ? (
        <Button
          asChild
          aria-label={t`Close`}
          shape="pill"
          size="icon-sm"
          variant="ghost"
        >
          <Link to="/agents">
            <Icon icon={XIcon} />
          </Link>
        </Button>
      ) : (
        <Button
          aria-label={t`Back`}
          onClick={onBack}
          shape="pill"
          size="icon-sm"
          variant="ghost"
        >
          <Icon icon={ArrowLeftIcon} />
        </Button>
      )}
    </div>
  );
};

/**
 * The Orb and what stands round it: nothing, or the workspace's
 * connectors. The Orb is mounted once and lives through every step, so it
 * is the same agent all along; `children` lie over it, as the button that
 * opens its look once it is made.
 */
export const StageScene = ({
  ref,
  step,
  phase,
  palette,
  state,
  nodOn,
  connectors,
  toolsOn,
  children,
}: {
  ref: Ref<HTMLDivElement>;
  step: SetupStep;
  phase: BeatPhase;
  palette: AgentPalette;
  state: OrbState;
  nodOn: string;
  connectors: readonly SetupConnector[];
  toolsOn: boolean;
  children?: ReactNode;
}) => (
  <div
    ref={ref}
    {...stylex.props(
      newAgentStyles.scene,
      step === "tools" && connectors.length > 0 && newAgentStyles.sceneOrbit,
      step === "chat" && newAgentStyles.sceneChat
    )}
  >
    {step === "tools" ? (
      <ConnectorOrbit
        active={toolsOn}
        connectors={connectors}
        out={phase !== "leaving"}
      />
    ) : null}
    <div
      data-slot="new-agent-head"
      {...stylex.props(
        newAgentStyles.orb,
        phase === "alone" && step !== "chat" && newAgentStyles.orbAlone,
        step === "chat" && newAgentStyles.orbChat
      )}
    >
      <AgentOrb
        follow
        live
        nodOn={nodOn}
        palette={palette}
        size="lg"
        state={state}
        turnOn={step}
      />
      {children}
    </div>
  </div>
);

/** One step's words and controls: they rise in group by group, and sink away together. */
export const StepCopy = ({
  title,
  headingRef,
  subtitle,
  leaving,
  actions,
  children,
}: {
  title: string;
  headingRef: Ref<HTMLHeadingElement>;
  subtitle: string;
  leaving: boolean;
  actions: ReactNode;
  children: ReactNode;
}) => (
  <div
    {...stylex.props(
      newAgentStyles.copy,
      leaving && newAgentStyles.copyLeaving
    )}
  >
    <div {...stylex.props(newAgentStyles.intro, newAgentStyles.rise)}>
      <Heading level={1} ref={headingRef} size="lg" tabIndex={-1}>
        {title}
      </Heading>
      <Text color="muted" size="default">
        {subtitle}
      </Text>
    </div>
    <div {...stylex.props(newAgentStyles.rise, newAgentStyles.riseSecond)}>
      {children}
    </div>
    <div
      {...stylex.props(
        newAgentStyles.actions,
        newAgentStyles.rise,
        newAgentStyles.riseThird
      )}
    >
      {actions}
    </div>
  </div>
);
