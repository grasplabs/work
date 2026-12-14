import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import { Text } from "@grasp-os/ui/components/text";
import { ArrowLeftIcon, Icon } from "@grasp-os/ui/lib/icons";
import { focusRing } from "@grasp-os/ui/lib/styles";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";

import { ProviderMark } from "../connections/provider-mark.tsx";
import { CrumbBand } from "../frame/calm-page.tsx";
import { usePaletteNames } from "./agent-look.tsx";
import { haloConnectorLimit } from "./new-agent-connectors.ts";
import type { SetupConnector } from "./new-agent-connectors.ts";
import { newAgentStyles, swatchColourStyles } from "./new-agent-styles.ts";
import { AgentOrb } from "./orb/agent-orb.tsx";
import type { OrbState } from "./orb/engine.ts";
import { agentPalettes } from "./orb/palette.ts";
import type { AgentPalette } from "./orb/palette.ts";

/** The four guided stages of creating a new agent, in order. */
export const setupSteps = ["meet", "shape", "tools", "work"] as const;
export type SetupStep = (typeof setupSteps)[number];

/**
 * The palettes offered when creating a new agent: every palette except
 * `evergreen`, which is reserved for the company's first agent (`orb/palette.ts`).
 */
export const selectablePalettes: readonly AgentPalette[] = agentPalettes.filter(
  (palette) => palette !== "evergreen"
);

type HaloSlot = "farLeft" | "upperLeft" | "top" | "upperRight" | "farRight";

const haloSlotStyles = {
  farLeft: newAgentStyles.haloFarLeft,
  upperLeft: newAgentStyles.haloUpperLeft,
  top: newAgentStyles.haloTop,
  upperRight: newAgentStyles.haloUpperRight,
  farRight: newAgentStyles.haloFarRight,
} as const;

/** Symmetrical semicircular slot assignments for 1 to 5 orbiting badges. */
const slotsFor = (count: number): readonly HaloSlot[] => {
  switch (count) {
    case 1: {
      return ["top"];
    }
    case 2: {
      return ["upperLeft", "upperRight"];
    }
    case 3: {
      return ["farLeft", "top", "farRight"];
    }
    case 4: {
      return ["farLeft", "upperLeft", "upperRight", "farRight"];
    }
    default: {
      return ["farLeft", "upperLeft", "top", "upperRight", "farRight"];
    }
  }
};

/**
 * Calm persistent top bar: back link to Agents on the left and a quiet
 * 4-dot progress indicator on the right (completed steps are clickable).
 */
export const SetupTopBar = ({
  step,
  maxReached,
  canAdvance,
  disabled,
  onSelectStep,
}: {
  step: SetupStep;
  /** Highest step index reached so far. */
  maxReached: number;
  /** Whether the active step is valid enough to jump forward to an already-visited step. */
  canAdvance: boolean;
  disabled: boolean;
  onSelectStep?: (target: SetupStep) => void;
}) => {
  const { t } = useLingui();
  const activeIndex = setupSteps.indexOf(step);
  const labels: Record<SetupStep, string> = {
    meet: t`Step 1: Meet your agent`,
    shape: t`Step 2: Shape your agent`,
    tools: t`Step 3: Tools`,
    work: t`Step 4: How it works`,
  };
  return (
    <CrumbBand>
      <div {...stylex.props(newAgentStyles.topBar)}>
        <Button asChild size="sm" variant="ghost">
          <Link to="/agents">
            <Icon icon={ArrowLeftIcon} />
            {t`Agents`}
          </Link>
        </Button>
        <nav
          aria-label={t`Setup steps`}
          {...stylex.props(newAgentStyles.dotsNav)}
        >
          {setupSteps.map((each, index) => {
            const active = each === step;
            const completed = index < activeIndex;
            const reachable =
              !disabled &&
              !active &&
              (index < activeIndex ||
                (index <= maxReached && (index <= 1 || canAdvance)));
            return (
              <button
                key={each}
                aria-current={active ? "step" : undefined}
                aria-label={labels[each]}
                disabled={!reachable}
                onClick={() => {
                  if (reachable) {
                    onSelectStep?.(each);
                  }
                }}
                type="button"
                {...stylex.props(newAgentStyles.dotButton, focusRing)}
              >
                <span
                  aria-hidden="true"
                  {...stylex.props(
                    newAgentStyles.dotPill,
                    completed && newAgentStyles.dotCompleted,
                    active && newAgentStyles.dotActive
                  )}
                />
              </button>
            );
          })}
        </nav>
      </div>
    </CrumbBand>
  );
};

/** Centered horizontal row of tactile circular Orb palette swatches. */
export const PalettePicker = ({
  value,
  onChange,
}: {
  value: AgentPalette;
  onChange: (palette: AgentPalette) => void;
}) => {
  const { t } = useLingui();
  const paletteNames = usePaletteNames();
  return (
    <fieldset
      aria-label={t`Colours`}
      {...stylex.props(newAgentStyles.fieldset, newAgentStyles.swatchRow)}
    >
      {selectablePalettes.map((palette) => {
        const selected = palette === value;
        return (
          <button
            key={palette}
            aria-label={paletteNames[palette]}
            aria-pressed={selected}
            data-palette={palette}
            onClick={() => {
              onChange(palette);
            }}
            type="button"
            {...stylex.props(newAgentStyles.swatchButton, focusRing)}
          >
            <span
              aria-hidden="true"
              {...stylex.props(
                newAgentStyles.swatchDot,
                swatchColourStyles[palette],
                selected && newAgentStyles.swatchSelected
              )}
            />
          </button>
        );
      })}
    </fieldset>
  );
};

/**
 * Living Orb framed by a calm semicircular halo of up to 5 real workspace
 * connector marks that subtly highlight when tools are toggled on.
 */
export const ConnectorHalo = ({
  palette,
  state,
  nodOn,
  connectors,
  active,
}: {
  palette: AgentPalette;
  state: OrbState;
  nodOn: string;
  connectors: readonly SetupConnector[];
  active: boolean;
}) => {
  const shown = connectors.slice(0, haloConnectorLimit);
  const slots = slotsFor(shown.length);
  return (
    <div
      {...stylex.props(
        newAgentStyles.haloStage,
        shown.length === 0 && newAgentStyles.haloStageSolo
      )}
    >
      {shown.map((connector, index) => {
        const slot = slots[index] ?? "top";
        return (
          <div
            key={connector.key}
            aria-hidden="true"
            data-active={active ? "true" : undefined}
            data-connector={connector.id}
            data-slot="connector-halo-badge"
            {...stylex.props(
              newAgentStyles.haloBadge,
              haloSlotStyles[slot],
              active && newAgentStyles.haloBadgeActive
            )}
          >
            <ProviderMark
              decorative
              id={connector.id}
              logo={connector.logo}
              name={connector.name}
              size="sm"
            />
          </div>
        );
      })}
      <div
        data-slot="new-agent-head"
        {...stylex.props(
          newAgentStyles.heroSlot,
          shown.length > 0 && newAgentStyles.haloOrbWrap
        )}
      >
        <AgentOrb
          follow
          live
          nodOn={nodOn}
          palette={palette}
          size="lg"
          state={state}
        />
      </div>
    </div>
  );
};

/**
 * Floating miniature preview card above Step 4: tiny window bar, living mini
 * Orb, agent name, and a live schedule pill that updates immediately.
 */
export const MiniPreviewCard = ({
  palette,
  state,
  nodOn,
  name,
  scheduleLabel,
}: {
  palette: AgentPalette;
  state: OrbState;
  nodOn: string;
  name: string;
  scheduleLabel: string;
}) => (
  <div
    data-slot="agent-preview-card"
    {...stylex.props(newAgentStyles.miniWindow)}
  >
    <div aria-hidden="true" {...stylex.props(newAgentStyles.miniBar)}>
      <span {...stylex.props(newAgentStyles.miniDot)} />
      <span {...stylex.props(newAgentStyles.miniDot)} />
      <span {...stylex.props(newAgentStyles.miniDot)} />
    </div>
    <div {...stylex.props(newAgentStyles.miniBody)}>
      <div
        data-slot="new-agent-head"
        {...stylex.props(newAgentStyles.heroSlot)}
      >
        <AgentOrb
          follow
          live
          nodOn={nodOn}
          palette={palette}
          size="sm"
          state={state}
        />
      </div>
      <div {...stylex.props(newAgentStyles.miniMeta)}>
        <Text as="div" color="default" size="sm" truncate weight="medium">
          {name}
        </Text>
        <Badge size="sm" variant="secondary">
          <span data-slot="preview-schedule">{scheduleLabel}</span>
        </Badge>
      </div>
    </div>
  </div>
);

/** Crisp rounded-full pill choice group for Audience and Schedule choices. */
export const PillChoiceGroup = <Value extends string>({
  label,
  value,
  options,
  disabled = false,
  onChange,
}: {
  label: string;
  value: Value;
  options: readonly { value: Value; label: string }[];
  disabled?: boolean;
  onChange: (value: Value) => void;
}) => (
  <fieldset
    aria-label={label}
    {...stylex.props(newAgentStyles.fieldset, newAgentStyles.pillGroup)}
  >
    {options.map((option) => {
      const selected = option.value === value;
      return (
        <button
          key={option.value}
          aria-pressed={selected}
          disabled={disabled}
          onClick={() => {
            onChange(option.value);
          }}
          type="button"
          {...stylex.props(
            newAgentStyles.choicePill,
            selected && newAgentStyles.choicePillSelected,
            focusRing
          )}
        >
          {option.label}
        </button>
      );
    })}
  </fieldset>
);
