import { instructionsTooLong } from "@grasp-os/shared/instruction-files";
import { Button } from "@grasp-os/ui/components/button";
import { Field, FieldError } from "@grasp-os/ui/components/field";
import { Heading } from "@grasp-os/ui/components/heading";
import { Text } from "@grasp-os/ui/components/text";
import { Textarea } from "@grasp-os/ui/components/textarea";
import {
  ArrowLeftIcon,
  CheckIcon,
  ChevronDownIcon,
  Icon,
  XIcon,
} from "@grasp-os/ui/lib/icons";
import { focusRing, visuallyHidden } from "@grasp-os/ui/lib/styles";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { useId, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode, Ref } from "react";

import { calmPageStyles } from "../frame/calm-page-styles.ts";
import { usePaletteNames } from "./agent-look.tsx";
import { ConnectorOrbit } from "./connector-orbit.tsx";
import type { SetupConnector } from "./new-agent-connectors.ts";
import { newAgentStyles, swatchColourStyles } from "./new-agent-styles.ts";
import { AgentOrb } from "./orb/agent-orb.tsx";
import type { OrbState } from "./orb/engine.ts";
import { agentPalettes } from "./orb/palette.ts";
import type { AgentPalette } from "./orb/palette.ts";
import type { BeatPhase } from "./stage-beats.ts";

/** What is on the stage: the four steps, then the agent itself, made. */
export type SetupStep = "meet" | "shape" | "tools" | "work" | "made";

/** How often an agent created here runs on its own. */
export const schedules = ["asked", "weekdays", "daily", "mondays"] as const;
export type Schedule = (typeof schedules)[number];

/**
 * The palettes offered when creating a new agent: every palette except
 * `evergreen`, which is reserved for the company's first agent (`orb/palette.ts`).
 */
export const selectablePalettes: readonly AgentPalette[] = agentPalettes.filter(
  (palette) => palette !== "evergreen"
);

/** The days of a week, Monday first, each schedule runs on. */
const daysOn: Record<Schedule, number> = {
  asked: 0,
  weekdays: 5,
  daily: 7,
  mondays: 1,
};

const week = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;

/** The one way out, top-left: closes the stage on its first step, goes a step back after it. */
export const StageCorner = ({
  onBack,
  busy,
}: {
  /** None on the first step, which closes the stage instead. */
  onBack: (() => void) | undefined;
  busy: boolean;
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
          disabled={busy}
          focusableWhenDisabled
          onClick={onBack}
          shape="pill"
          size="icon-sm"
          tooltip={busy ? t`The agent is being created.` : undefined}
          variant="ghost"
        >
          <Icon icon={ArrowLeftIcon} />
        </Button>
      )}
    </div>
  );
};

/** The small workplace the Orb settles into on the last step: when it works, on which days, and its name. */
const Workspace = ({
  name,
  schedule,
  when,
  leaving,
}: {
  name: string;
  /** None for an agent of the person's own, which runs on no schedule. */
  schedule: Schedule | undefined;
  when: string;
  leaving: boolean;
}) => (
  <div
    aria-hidden="true"
    data-slot="agent-preview-card"
    {...stylex.props(
      newAgentStyles.workspace,
      leaving && newAgentStyles.workspaceLeaving
    )}
  >
    <div {...stylex.props(newAgentStyles.workspaceHead)}>
      <span key={when} {...stylex.props(newAgentStyles.appear)}>
        <Text as="span" color="muted" size="xs" weight="medium">
          <span data-slot="preview-schedule">{when}</span>
        </Text>
      </span>
      {schedule === undefined ? null : (
        <span {...stylex.props(newAgentStyles.week)}>
          {week.map((day, index) => (
            <span
              key={day}
              {...stylex.props(
                newAgentStyles.day,
                index < daysOn[schedule] && newAgentStyles.dayOn
              )}
            />
          ))}
        </span>
      )}
    </div>
    <div {...stylex.props(newAgentStyles.nameTab)}>
      <Text as="div" color="default" size="xs" truncate weight="medium">
        {name}
      </Text>
    </div>
  </div>
);

/**
 * The Orb and what stands round it: nothing, the workspace's connectors,
 * or its small workplace. The Orb is mounted once and lives through every
 * step, so it is the same agent all along.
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
  name,
  schedule,
  when,
}: {
  ref: Ref<HTMLDivElement>;
  step: SetupStep;
  phase: BeatPhase;
  palette: AgentPalette;
  state: OrbState;
  nodOn: string;
  connectors: readonly SetupConnector[];
  toolsOn: boolean;
  name: string;
  schedule: Schedule | undefined;
  when: string;
}) => {
  const leaving = phase === "leaving";
  return (
    <div
      ref={ref}
      {...stylex.props(
        newAgentStyles.scene,
        step === "tools" && connectors.length > 0 && newAgentStyles.sceneOrbit,
        step === "work" && newAgentStyles.sceneWorkspace
      )}
    >
      {step === "work" ? (
        <Workspace
          leaving={leaving}
          name={name}
          schedule={schedule}
          when={when}
        />
      ) : null}
      {step === "tools" ? (
        <ConnectorOrbit
          active={toolsOn}
          connectors={connectors}
          out={!leaving}
        />
      ) : null}
      <div data-slot="new-agent-head" {...stylex.props(newAgentStyles.orb)}>
        <div
          {...stylex.props(
            newAgentStyles.orb,
            phase === "alone" && step !== "work" && newAgentStyles.orbAlone,
            step === "made" && newAgentStyles.orbAlone,
            step === "work" && newAgentStyles.orbWorking
          )}
        >
          <AgentOrb
            follow
            live
            nodOn={nodOn}
            palette={palette}
            size="lg"
            state={state}
            turnOn={step === "made" ? "work" : step}
          />
        </div>
      </div>
    </div>
  );
};

/** One step's words and controls: they rise in group by group, and sink away together. */
export const StepCopy = ({
  title,
  headingRef,
  subtitle,
  leaving,
  actions,
  children,
}: {
  title: ReactNode;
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
    <div
      {...stylex.props(
        newAgentStyles.body,
        newAgentStyles.rise,
        newAgentStyles.riseSecond
      )}
    >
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

/** Tactile circular palette swatches; the Orb above takes the colour at once. */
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

/** One choice of a few, a quiet row each, ticked when chosen. */
export const ChoiceRows = <Value extends string>({
  label,
  value,
  options,
  disabled,
  onChange,
}: {
  label: string;
  value: Value;
  options: readonly { value: Value; label: string }[];
  disabled: boolean;
  onChange: (value: Value) => void;
}) => (
  <fieldset
    aria-label={label}
    {...stylex.props(newAgentStyles.fieldset, newAgentStyles.group)}
  >
    <div {...stylex.props(newAgentStyles.groupLabel)}>
      <Text as="div" color="muted" size="xs">
        {label}
      </Text>
    </div>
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
            newAgentStyles.choice,
            selected && newAgentStyles.choiceChosen,
            focusRing
          )}
        >
          {option.label}
          {selected ? (
            <span {...stylex.props(newAgentStyles.appear)}>
              <Icon icon={CheckIcon} />
            </span>
          ) : null}
        </button>
      );
    })}
  </fieldset>
);

/** What the agent is told, typed here and kept as its instruction file. */
export const InstructionsField = ({
  value,
  onChange,
  disabled = false,
  focused = false,
}: {
  value: string;
  onChange: (instructions: string) => void;
  disabled?: boolean;
  /** Whether it takes the keyboard as it opens. */
  focused?: boolean;
}) => {
  const { t } = useLingui();
  const box = useRef<HTMLTextAreaElement>(null);
  const takes = useRef(focused);
  useLayoutEffect(() => {
    if (takes.current) {
      box.current?.focus();
    }
  }, []);
  const tooLong = instructionsTooLong(value);
  return (
    <Field data-invalid={tooLong || undefined} disabled={disabled}>
      <Textarea
        aria-label={t`Instructions`}
        onValueChange={onChange}
        placeholder={t`Describe its goal, rules, and how it should respond.`}
        ref={box}
        rows={5}
        value={value}
      />
      {tooLong ? (
        <FieldError match>
          {t`These instructions are too long. Shorten them.`}
        </FieldError>
      ) : null}
    </Field>
  );
};

/** The last step's instructions: one quiet row that opens to the text itself. */
export const InstructionsRow = ({
  value,
  onChange,
  disabled,
}: {
  value: string;
  onChange: (instructions: string) => void;
  disabled: boolean;
}) => {
  const { t } = useLingui();
  const panel = useId();
  const [open, setOpen] = useState(false);
  // Never folded away while it is what stops the agent being made.
  const shown = open || instructionsTooLong(value);
  return (
    <div {...stylex.props(newAgentStyles.group)}>
      <button
        aria-controls={shown ? panel : undefined}
        aria-expanded={shown}
        onClick={() => {
          setOpen(!open);
        }}
        type="button"
        {...stylex.props(newAgentStyles.choice, focusRing)}
      >
        {value.trim() === "" ? t`Add instructions` : t`Edit instructions`}
        <span
          {...stylex.props(
            newAgentStyles.chevron,
            shown && newAgentStyles.chevronOpen
          )}
        >
          <Icon icon={ChevronDownIcon} />
        </span>
      </button>
      {shown ? (
        <div
          id={panel}
          {...stylex.props(newAgentStyles.told, newAgentStyles.appear)}
        >
          <InstructionsField
            disabled={disabled}
            focused={open}
            onChange={onChange}
            value={value}
          />
        </div>
      ) : null}
    </div>
  );
};

/** Said to a screen reader while the Orb has the canvas to itself. */
export const StageStatus = ({ children }: { children: string }) => (
  <output {...stylex.props(visuallyHidden)}>{children}</output>
);
