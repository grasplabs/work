import { agentJobMax, agentNameMax } from "@grasp-os/shared/agents";
import type { Agent } from "@grasp-os/shared/agents";
import { companyToolClasses } from "@grasp-os/shared/connect";
import type { CompanyToolClass } from "@grasp-os/shared/connect";
import {
  instructionFileErrors,
  instructionsMaxLength,
  instructionsTooLong,
} from "@grasp-os/shared/instruction-files";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@grasp-os/ui/components/field";
import { Heading } from "@grasp-os/ui/components/heading";
import { Input } from "@grasp-os/ui/components/input";
import { Switch } from "@grasp-os/ui/components/switch";
import { Text } from "@grasp-os/ui/components/text";
import { Textarea } from "@grasp-os/ui/components/textarea";
import {
  CableIcon,
  DatabaseIcon,
  FilePenIcon,
  FolderIcon,
  Icon,
  MailIcon,
  MessageCircleIcon,
  SendIcon,
  SlidersHorizontalIcon,
  SparklesIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { focusRing } from "@grasp-os/ui/lib/styles";
import { durations } from "@grasp-os/ui/lib/tokens.values";
import type { MessageDescriptor } from "@lingui/core";
import { msg, plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Navigate, useNavigate } from "@tanstack/react-router";
import { useEffect, useId, useRef, useState } from "react";
import type { Ref } from "react";

import { ProviderMark } from "../connections/provider-mark.tsx";
import { formatList } from "../format.ts";
import { PageNotLoaded } from "../frame/page-states.tsx";
import { useAnswered } from "../load-from-core.tsx";
import type { Loaded } from "../load-from-core.tsx";
import { appAudienceOf } from "../settings/stephen-audience.tsx";
import { classNames } from "../settings/stephen-settings.tsx";
import { useCoreAction } from "../use-core-action.ts";
import { briefOf, instructionsOf } from "./agent-brief.ts";
import { AgentFailure } from "./agent-facts.tsx";
import { agentTemplates } from "./agent-templates.ts";
import { cronOf } from "./agent-wakes.tsx";
import type { SetupConnector } from "./new-agent-connectors.ts";
import {
  ConnectorHalo,
  MiniPreviewCard,
  PalettePicker,
  PillChoiceGroup,
  SetupTopBar,
  setupSteps,
} from "./new-agent-stage.tsx";
import type { SetupStep } from "./new-agent-stage.tsx";
import { newAgentStyles } from "./new-agent-styles.ts";
import { AgentOrb } from "./orb/agent-orb.tsx";
import type { OrbState } from "./orb/engine.ts";
import { faceOf, paletteFrom } from "./orb/palette.ts";
import type { AgentPalette } from "./orb/palette.ts";
import { makeSetupAgent } from "./setup-agent.ts";
import {
  forgetUnsaved,
  saveFirstInstructions,
} from "./unsaved-instructions.ts";

// Guided full-screen stage for creating a new agent (4 steps: Meet, Shape,
// Tools, How it works). Every step is centered over the living 3D AgentOrb
// (`orb/agent-orb.tsx`). Nothing is written to core until Create is pressed:
// core creates the agent with access to nothing, then saves instructions,
// audience, explicitly toggled tool classes (`setAgentToolClass` with
// `appAudienceOf({ who: "same", teams: [] })`), and optional schedule wake.
// If any later save fails, `makeSetupAgent` deletes the unfinished agent on
// retry so changed answers never leave an orphan behind.

/** How often an agent created here runs on its own. */
const schedules = ["asked", "weekdays", "daily", "mondays"] as const;
type Schedule = (typeof schedules)[number];

/** The hour a schedule chosen here runs at, in the company's time zone. */
const scheduledAt = "09:00";

/** Plain one-line description for each tool class shown on Step 3. */
const toolClassDescriptions = {
  "read-own": msg`Their own mail, calendar and files.`,
  "read-company": msg`Shared mailboxes, colleagues' calendars and company files.`,
  "change-own": msg`Drafts, events and files of their own, after confirmation.`,
  "change-company": msg`Shared mailboxes and company records, after confirmation.`,
  "reach-others": msg`Mail and messages to other people, after confirmation.`,
  "read-others": msg`Chats and meetings they were in, summarised for them alone.`,
} as const satisfies Record<CompanyToolClass, MessageDescriptor>;

/** Icon for each tool class row on Step 3. */
const toolClassIcons: Record<CompanyToolClass, IconData> = {
  "read-own": MailIcon,
  "read-company": FolderIcon,
  "change-own": FilePenIcon,
  "change-company": DatabaseIcon,
  "reach-others": SendIcon,
  "read-others": MessageCircleIcon,
};

/** The agent draft across the four setup steps. */
interface Draft {
  template: string | undefined;
  name: string;
  job: string;
  palette: AgentPalette;
  /** `me`: one of the person's own. */
  audience: "everyone" | "nobody" | "me";
  schedule: Schedule;
  /** Tool classes explicitly turned on (empty by default). */
  toolClasses: ReadonlySet<CompanyToolClass>;
  instructions: string;
  /** Whether the person typed their own name (kept when switching starting points). */
  ownName: boolean;
  /** Whether the person explicitly picked a palette swatch. */
  ownPalette: boolean;
  /** Whether the person typed their own instructions. */
  ownInstructions: boolean;
}

/** What the route reads from core before showing the guided steps. */
export interface NewAgentData {
  /** The names other agents already have. */
  taken: readonly string[];
  /** Whether the company lets people make agents of their own. */
  ownOn: boolean;
  /** Workspace connectors (connected first, then offered) for Step 3's halo and list. */
  connectors?: readonly SetupConnector[];
}

const templateOf = (key: string | undefined) =>
  agentTemplates.find((each) => each.key === key);

/** Starting Orb palette before core responds (never evergreen, which is reserved for the first agent). */
const startingPalette = (
  key: string | undefined,
  i18n: ReturnType<typeof useLingui>["i18n"]
): AgentPalette => {
  const first = templateOf(key)?.names[0];
  return first === undefined ? paletteFrom("") : paletteFrom(i18n._(first));
};

/**
 * Brief celebration beat before navigating, skipped when reduced motion is
 * preferred and cancelled cleanly if the stage unmounts. Returns `true` when
 * the celebration completed without aborting.
 */
const waitForCelebration = async (
  ms: number,
  signal: AbortSignal
): Promise<boolean> => {
  if (signal.aborted) {
    return false;
  }
  if (
    ms <= 0 ||
    (typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches)
  ) {
    return true;
  }
  const { promise, resolve } = Promise.withResolvers<boolean>();
  const timer = setTimeout(() => {
    resolve(true);
  }, ms);
  const onAbort = () => {
    clearTimeout(timer);
    resolve(false);
  };
  signal.addEventListener("abort", onAbort, { once: true });
  const finished = await promise;
  signal.removeEventListener("abort", onAbort);
  return finished;
};

/** Step 1 — Meet your agent. */
const MeetStep = ({
  headingRef,
  palette,
  nodOn,
  onContinue,
}: {
  headingRef: Ref<HTMLHeadingElement>;
  palette: AgentPalette;
  nodOn: string;
  onContinue: () => void;
}) => {
  const { t } = useLingui();
  const valueRows: { icon: IconData; title: string; subtitle: string }[] = [
    {
      icon: SparklesIcon,
      title: t`Built for real work`,
      subtitle: t`Give it clear instructions and let it run on demand or on a schedule.`,
    },
    {
      icon: CableIcon,
      title: t`Connected to your tools`,
      subtitle: t`Choose which workspace connections and permissions it may use.`,
    },
    {
      icon: SlidersHorizontalIcon,
      title: t`Always in your control`,
      subtitle: t`Refine its instructions, adjust access, or pause it anytime on its page.`,
    },
  ];
  return (
    <div key="meet" {...stylex.props(newAgentStyles.column)}>
      <div
        data-slot="new-agent-head"
        {...stylex.props(newAgentStyles.heroSlot)}
      >
        <AgentOrb
          follow
          live
          nodOn={nodOn}
          palette={palette}
          size="lg"
          state="idle"
        />
      </div>
      <div {...stylex.props(newAgentStyles.intro)}>
        <Heading level={1} ref={headingRef} size="lg" tabIndex={-1}>
          {t`Meet your agent`}
        </Heading>
        <Text color="muted" size="default">
          {t`Your proactive colleague that gets work done your way.`}
        </Text>
      </div>
      <ul {...stylex.props(newAgentStyles.valueList)}>
        {valueRows.map((row) => (
          <li key={row.title} {...stylex.props(newAgentStyles.valueRow)}>
            <span
              aria-hidden="true"
              {...stylex.props(newAgentStyles.valueIcon)}
            >
              <Icon icon={row.icon} />
            </span>
            <div {...stylex.props(newAgentStyles.valueCopy)}>
              <Text as="div" color="default" size="sm" weight="medium">
                {row.title}
              </Text>
              <Text as="div" color="muted" size="sm">
                {row.subtitle}
              </Text>
            </div>
          </li>
        ))}
      </ul>
      <div {...stylex.props(newAgentStyles.actions)}>
        <Button
          onClick={onContinue}
          shape="pill"
          size="lg"
          style={newAgentStyles.fullWidth}
        >
          {t`Continue`}
        </Button>
      </div>
    </div>
  );
};

/** Step 2 — Shape your agent (look, starting point, name & job). */
const ShapeStep = ({
  headingRef,
  draft,
  nodOn,
  nameTaken,
  shapeReason,
  onPalette,
  onTemplate,
  onName,
  onJob,
  onContinue,
  onBack,
}: {
  headingRef: Ref<HTMLHeadingElement>;
  draft: Draft;
  nodOn: string;
  nameTaken: boolean;
  shapeReason: string | undefined;
  onPalette: (palette: AgentPalette) => void;
  onTemplate: (key: string) => void;
  onName: (name: string) => void;
  onJob: (job: string) => void;
  onContinue: () => void;
  onBack: () => void;
}) => {
  const { t, i18n } = useLingui();
  const trimmedName = draft.name.trim();
  const canContinue = shapeReason === undefined;
  return (
    <form
      key="shape"
      onSubmit={(event) => {
        event.preventDefault();
        if (canContinue) {
          onContinue();
        }
      }}
      {...stylex.props(newAgentStyles.column)}
    >
      <div
        data-slot="new-agent-head"
        {...stylex.props(newAgentStyles.heroSlot)}
      >
        <AgentOrb
          follow
          live
          nodOn={nodOn}
          palette={draft.palette}
          size="lg"
          state="listen"
        />
      </div>
      <PalettePicker onChange={onPalette} value={draft.palette} />
      <div {...stylex.props(newAgentStyles.intro)}>
        <Heading level={1} ref={headingRef} size="lg" tabIndex={-1}>
          {t`Shape your agent`}
        </Heading>
        <Text color="muted" size="default">
          {t`Pick a starting point or describe what it does in your own words.`}
        </Text>
      </div>
      <fieldset
        aria-label={t`Starting points`}
        {...stylex.props(newAgentStyles.fieldset, newAgentStyles.templateRow)}
      >
        {agentTemplates.map((template) => {
          const selected = draft.template === template.key;
          return (
            <button
              key={template.key}
              aria-pressed={selected}
              onClick={() => {
                onTemplate(template.key);
              }}
              type="button"
              {...stylex.props(
                newAgentStyles.templatePill,
                selected && newAgentStyles.templatePillActive,
                focusRing
              )}
            >
              {i18n._(template.label)}
            </button>
          );
        })}
      </fieldset>
      <div {...stylex.props(newAgentStyles.card)}>
        <Field data-invalid={nameTaken || undefined}>
          <FieldLabel>{t`Name`}</FieldLabel>
          <Input
            maxLength={agentNameMax}
            onValueChange={onName}
            placeholder={t`Invoice chaser`}
            value={draft.name}
          />
          {nameTaken ? (
            <FieldError match>
              {t`Another agent is called ${trimmedName}. Choose a different name.`}
            </FieldError>
          ) : null}
        </Field>
        <Field>
          <FieldLabel>{t`What it does`}</FieldLabel>
          <Input
            maxLength={agentJobMax}
            onValueChange={onJob}
            placeholder={t`Chases unpaid invoices and drafts the reminders.`}
            value={draft.job}
          />
        </Field>
      </div>
      <div {...stylex.props(newAgentStyles.actions)}>
        <Button
          disabled={!canContinue}
          focusableWhenDisabled
          shape="pill"
          size="lg"
          style={newAgentStyles.fullWidth}
          tooltip={shapeReason}
          type="submit"
        >
          {t`Continue`}
        </Button>
        <Button
          onClick={onBack}
          size="sm"
          style={newAgentStyles.backButton}
          type="button"
          variant="ghost"
        >
          {t`Back`}
        </Button>
      </div>
    </form>
  );
};

/** Step 3 card body: company tool switches or personal connected tools summary. */
const ToolsCard = ({
  isCompanyAgent,
  toolClasses,
  connectedConnectors,
  onToggleClass,
}: {
  isCompanyAgent: boolean;
  toolClasses: ReadonlySet<CompanyToolClass>;
  connectedConnectors: readonly SetupConnector[];
  onToggleClass: (toolClass: CompanyToolClass, checked: boolean) => void;
}) => {
  const { t, i18n } = useLingui();
  const idPrefix = useId();
  const connectedList = formatList(
    connectedConnectors.slice(0, 4).map(({ name }) => name)
  );
  if (isCompanyAgent) {
    return (
      <>
        <ul
          aria-label={t`Tool access`}
          {...stylex.props(newAgentStyles.toolList)}
        >
          {companyToolClasses.map((toolClass, index) => {
            const on = toolClasses.has(toolClass);
            const label = i18n._(classNames[toolClass]);
            const switchId = `${idPrefix}-${toolClass}`;
            const descId = `${idPrefix}-${toolClass}-desc`;
            return (
              <li
                key={toolClass}
                {...stylex.props(
                  newAgentStyles.toolRow,
                  index > 0 && newAgentStyles.toolRowDivided
                )}
              >
                <div {...stylex.props(newAgentStyles.toolLead)}>
                  <span
                    aria-hidden="true"
                    {...stylex.props(
                      newAgentStyles.toolIcon,
                      on && newAgentStyles.toolIconActive
                    )}
                  >
                    <Icon icon={toolClassIcons[toolClass]} />
                  </span>
                  <div {...stylex.props(newAgentStyles.toolCopy)}>
                    <label
                      htmlFor={switchId}
                      {...stylex.props(newAgentStyles.toolLabel)}
                    >
                      <Text as="span" color="default" size="sm" weight="medium">
                        {label}
                      </Text>
                    </label>
                    <Text as="div" color="muted" id={descId} size="xs">
                      {i18n._(toolClassDescriptions[toolClass])}
                    </Text>
                  </div>
                </div>
                <Switch
                  aria-describedby={descId}
                  aria-label={label}
                  checked={on}
                  id={switchId}
                  onCheckedChange={(checked) => {
                    onToggleClass(toolClass, checked);
                  }}
                />
              </li>
            );
          })}
        </ul>
        {connectedConnectors.length > 0 ? (
          <div {...stylex.props(newAgentStyles.toolConnectedStrip)}>
            <Text as="div" color="muted" size="xs">
              {t`Connected in your workspace: ${connectedList}`}
            </Text>
          </div>
        ) : null}
      </>
    );
  }
  if (connectedConnectors.length > 0) {
    return (
      <>
        <ul
          aria-label={t`Connected tools`}
          {...stylex.props(newAgentStyles.toolList)}
        >
          {connectedConnectors.slice(0, 5).map((connector, index) => (
            <li
              key={connector.key}
              {...stylex.props(
                newAgentStyles.toolRow,
                index > 0 && newAgentStyles.toolRowDivided
              )}
            >
              <div {...stylex.props(newAgentStyles.toolLead)}>
                <ProviderMark
                  decorative
                  id={connector.id}
                  logo={connector.logo}
                  name={connector.name}
                  size="sm"
                />
                <Text
                  as="div"
                  color="default"
                  size="sm"
                  truncate
                  weight="medium"
                >
                  {connector.name}
                </Text>
              </div>
              <Badge size="sm" variant="secondary">
                {t`Connected`}
              </Badge>
            </li>
          ))}
        </ul>
        <div {...stylex.props(newAgentStyles.toolConnectedStrip)}>
          <Text as="div" color="muted" size="xs">
            {t`Manage connections anytime in Connectors.`}
          </Text>
        </div>
      </>
    );
  }
  return (
    <div {...stylex.props(newAgentStyles.personalEmpty)}>
      <Text as="div" color="default" size="sm" weight="medium">
        {t`Workspace connections`}
      </Text>
      <Text as="div" color="muted" size="sm">
        {t`Manage which connections are available anytime in Connectors.`}
      </Text>
    </div>
  );
};

/** Step 3 — Let {name} stay ahead (orbiting connectors & explicit tool permissions). */
const ToolsStep = ({
  headingRef,
  agentName,
  palette,
  nodOn,
  isCompanyAgent,
  toolClasses,
  connectors,
  onToggleClass,
  onContinue,
  onContinueWithoutTools,
  onBack,
}: {
  headingRef: Ref<HTMLHeadingElement>;
  agentName: string;
  palette: AgentPalette;
  nodOn: string;
  isCompanyAgent: boolean;
  toolClasses: ReadonlySet<CompanyToolClass>;
  connectors: readonly SetupConnector[];
  onToggleClass: (toolClass: CompanyToolClass, checked: boolean) => void;
  onContinue: () => void;
  onContinueWithoutTools: () => void;
  onBack: () => void;
}) => {
  const { t } = useLingui();
  const toolCount = toolClasses.size;
  const connectedConnectors = connectors.filter(({ connected }) => connected);
  const continueLabel =
    isCompanyAgent && toolCount > 0
      ? plural(toolCount, {
          one: "Continue with # tool",
          other: "Continue with # tools",
        })
      : t`Continue`;
  return (
    <div key="tools" {...stylex.props(newAgentStyles.column)}>
      <ConnectorHalo
        active={isCompanyAgent && toolCount > 0}
        connectors={connectors}
        nodOn={nodOn}
        palette={palette}
        state={isCompanyAgent && toolCount > 0 ? "listen" : "idle"}
      />
      <div {...stylex.props(newAgentStyles.intro)}>
        <Heading level={1} ref={headingRef} size="lg" tabIndex={-1}>
          {agentName === ""
            ? t`Let your agent stay ahead`
            : t`Let ${agentName} stay ahead`}
        </Heading>
        <Text color="muted" size="default">
          {t`Start with access to nothing — turn on only the tools this agent needs.`}
        </Text>
      </div>
      <div {...stylex.props(newAgentStyles.toolCard)}>
        <ToolsCard
          connectedConnectors={connectedConnectors}
          isCompanyAgent={isCompanyAgent}
          onToggleClass={onToggleClass}
          toolClasses={toolClasses}
        />
      </div>
      <div {...stylex.props(newAgentStyles.actions)}>
        <Button
          onClick={onContinue}
          shape="pill"
          size="lg"
          style={newAgentStyles.fullWidth}
        >
          {continueLabel}
        </Button>
        {isCompanyAgent ? (
          <Button
            onClick={onContinueWithoutTools}
            shape="pill"
            size="lg"
            style={newAgentStyles.fullWidth}
            variant="outline"
          >
            {t`Continue without tools`}
          </Button>
        ) : null}
        <Button
          onClick={onBack}
          size="sm"
          style={newAgentStyles.backButton}
          variant="ghost"
        >
          {t`Back`}
        </Button>
      </div>
    </div>
  );
};

/** Orb pose and Create button status derived from save progress. */
const workStatusOf = (
  busy: boolean,
  completed: boolean,
  failure: string | undefined
): {
  orbState: OrbState;
  createStatus: "idle" | "loading" | "success" | "error";
} => {
  if (completed) {
    return { orbState: "complete", createStatus: "success" };
  }
  if (busy) {
    return { orbState: "think", createStatus: "loading" };
  }
  return {
    orbState: "idle",
    createStatus: failure === undefined ? "idle" : "error",
  };
};

/** Step 4 — How it works & Instructions (floating mini preview + audience, schedule, instructions). */
const WorkStep = ({
  headingRef,
  draft,
  nodOn,
  company,
  own,
  busy,
  completed,
  failure,
  onAudience,
  onSchedule,
  onInstructions,
  onCreate,
  onBack,
}: {
  headingRef: Ref<HTMLHeadingElement>;
  draft: Draft;
  nodOn: string;
  company: boolean;
  own: boolean;
  busy: boolean;
  completed: boolean;
  failure: string | undefined;
  onAudience: (audience: Draft["audience"]) => void;
  onSchedule: (schedule: Schedule) => void;
  onInstructions: (instructions: string) => void;
  onCreate: () => Promise<void>;
  onBack: () => void;
}) => {
  const { t } = useLingui();
  const trimmedName = draft.name.trim();
  const tooLong = instructionsTooLong(draft.instructions);
  const scheduleLabels: Record<Schedule, string> = {
    asked: t`Only when asked`,
    weekdays: t`Weekdays · 09:00`,
    daily: t`Every day · 09:00`,
    mondays: t`Mondays · 09:00`,
  };
  const previewScheduleLabels: Record<Schedule, string> = {
    asked: t`When asked`,
    weekdays: t`Weekdays · 09:00`,
    daily: t`Every day · 09:00`,
    mondays: t`Mondays · 09:00`,
  };
  const audienceOptions: { value: Draft["audience"]; label: string }[] = [
    { value: "everyone", label: t`Everyone in the company` },
    { value: "nobody", label: t`Nobody yet` },
    ...(own ? [{ value: "me" as const, label: t`Just for me` }] : []),
  ];
  const { orbState, createStatus } = workStatusOf(busy, completed, failure);
  const locked = busy || completed;
  return (
    <div key="work" {...stylex.props(newAgentStyles.column)}>
      <MiniPreviewCard
        name={trimmedName === "" ? t`New agent` : trimmedName}
        nodOn={nodOn}
        palette={draft.palette}
        scheduleLabel={
          draft.audience === "me"
            ? t`Just for you`
            : previewScheduleLabels[draft.schedule]
        }
        state={orbState}
      />
      <div {...stylex.props(newAgentStyles.intro)}>
        <Heading level={1} ref={headingRef} size="lg" tabIndex={-1}>
          {trimmedName === ""
            ? t`Choose how your agent works`
            : t`Choose how ${trimmedName} works`}
        </Heading>
        <Text color="muted" size="default">
          {draft.audience === "me"
            ? t`You can change its name, look, and instructions anytime on its page.`
            : t`You can change its schedule, audience, and instructions anytime on its page.`}
        </Text>
      </div>
      {failure === undefined ? null : (
        <div {...stylex.props(newAgentStyles.failureWrap)}>
          <AgentFailure>{failure}</AgentFailure>
        </div>
      )}
      <div {...stylex.props(newAgentStyles.card)}>
        {company ? (
          <div {...stylex.props(newAgentStyles.groupBlock)}>
            <Text as="div" color="default" size="sm" weight="medium">
              {t`Who can ask it`}
            </Text>
            <PillChoiceGroup
              disabled={locked}
              label={t`Who can ask it`}
              onChange={onAudience}
              options={audienceOptions}
              value={draft.audience}
            />
          </div>
        ) : null}
        {draft.audience === "me" ? null : (
          <div {...stylex.props(newAgentStyles.groupBlock)}>
            <Text as="div" color="default" size="sm" weight="medium">
              {t`When it runs`}
            </Text>
            <PillChoiceGroup
              disabled={locked}
              label={t`When it runs`}
              onChange={onSchedule}
              options={schedules.map((each) => ({
                value: each,
                label: scheduleLabels[each],
              }))}
              value={draft.schedule}
            />
          </div>
        )}
        <Field data-invalid={tooLong || undefined} disabled={locked}>
          <FieldLabel>{t`Instructions`}</FieldLabel>
          <Textarea
            onValueChange={onInstructions}
            placeholder={t`Describe its goal, rules, and how it should respond.`}
            rows={4}
            value={draft.instructions}
          />
          {tooLong ? (
            <FieldError match>
              {t`These instructions are too long. Shorten them.`}
            </FieldError>
          ) : null}
          <FieldDescription>
            {t`Editable anytime on the agent's page.`}
          </FieldDescription>
        </Field>
      </div>
      <div {...stylex.props(newAgentStyles.actions)}>
        <Button
          disabled={locked}
          errorText={t`Couldn't create it`}
          loadingText={t`Creating…`}
          onClick={() => {
            void onCreate();
          }}
          shape="pill"
          size="lg"
          status={createStatus}
          style={newAgentStyles.fullWidth}
        >
          {trimmedName === "" ? t`Create agent` : t`Create ${trimmedName}`}
        </Button>
        <Button
          disabled={locked}
          focusableWhenDisabled={busy}
          onClick={onBack}
          size="sm"
          style={newAgentStyles.backButton}
          tooltip={busy ? t`The agent is being created.` : undefined}
          variant="ghost"
        >
          {t`Back`}
        </Button>
      </div>
    </div>
  );
};

/** The 4-step guided stage once core's initial read is ready. */
const NewAgentStage = ({
  initialTemplate,
  personId,
  taken,
  company,
  own,
  connectors,
  celebrateMs,
}: {
  initialTemplate?: string | undefined;
  personId: string;
  taken: readonly string[];
  company: boolean;
  own: boolean;
  connectors: readonly SetupConnector[];
  celebrateMs: number;
}) => {
  const { t, i18n } = useLingui();
  const navigate = useNavigate();
  const { busy, clear, failure, run } = useCoreAction();

  const isTaken = (name: string): boolean => {
    const trimmed = name.trim();
    return (
      trimmed !== "" &&
      taken.some(
        (other) =>
          other.localeCompare(trimmed, undefined, { sensitivity: "base" }) === 0
      )
    );
  };

  const freeNames = (key: string | undefined): string[] =>
    (templateOf(key)?.names ?? [])
      .map((name) => i18n._(name))
      .filter((name) => !isTaken(name));

  const applyTemplate = (from: Draft, key: string): Draft => {
    const chosen = templateOf(key);
    if (chosen === undefined) {
      return from;
    }
    const keepName = from.ownName && from.name.trim() !== "";
    const name = keepName ? from.name : (freeNames(chosen.key)[0] ?? "");
    const keepInstructions =
      from.ownInstructions && from.instructions.trim() !== "";
    return {
      ...from,
      template: chosen.key,
      name,
      job: i18n._(chosen.job),
      palette: from.ownPalette ? from.palette : paletteFrom(name),
      instructions: keepInstructions
        ? from.instructions
        : instructionsOf(briefOf(chosen, i18n), i18n),
      ownName: keepName,
      ownInstructions: keepInstructions,
    };
  };

  const started = templateOf(initialTemplate);
  const empty: Draft = {
    template: undefined,
    name: "",
    job: "",
    palette: paletteFrom(""),
    audience: company ? "everyone" : "me",
    schedule: "asked",
    toolClasses: new Set<CompanyToolClass>(),
    instructions: "",
    ownName: false,
    ownPalette: false,
    ownInstructions: false,
  };

  const [draft, setDraft] = useState<Draft>(() =>
    started === undefined ? empty : applyTemplate(empty, started.key)
  );
  // Skip Step 1 straight to Step 2 when arriving with a starting point.
  const [step, setStep] = useState<SetupStep>(
    started === undefined ? "meet" : "shape"
  );
  const [maxReached, setMaxReached] = useState<number>(
    started === undefined ? 0 : 1
  );
  // Incrementing cue makes the living Orb nod happily on in-step interactions.
  const [nods, setNods] = useState(0);
  // Celebrates with a smile and nod right after creation succeeds.
  const [completed, setCompleted] = useState(false);
  // The unfinished agent created by an earlier failed try, deleted on retry.
  const [created, setCreated] = useState<Agent>();

  const mountedRef = useRef(true);
  const celebrationAbortRef = useRef<AbortController | null>(null);
  const inFlightRef = useRef(false);
  const stepHeadingRef = useRef<HTMLHeadingElement>(null);
  const lastFocusedStepRef = useRef<SetupStep>(step);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      celebrationAbortRef.current?.abort();
    };
  }, []);

  // Move focus to the new step's h1 on user-triggered step transitions, never
  // on initial mount, so keyboard focus never drops to document.body.
  useEffect(() => {
    if (lastFocusedStepRef.current !== step) {
      lastFocusedStepRef.current = step;
      stepHeadingRef.current?.focus();
    }
  }, [step]);

  const nod = () => {
    setNods((count) => count + 1);
  };

  const goTo = (next: SetupStep) => {
    clear();
    setStep(next);
    const nextIndex = setupSteps.indexOf(next);
    setMaxReached((highest) => Math.max(highest, nextIndex));
  };

  const trimmedName = draft.name.trim();
  const nameTaken = isTaken(draft.name);
  let shapeReason: string | undefined;
  if (trimmedName === "") {
    shapeReason = t`Give your agent a name first.`;
  } else if (nameTaken) {
    shapeReason = t`Another agent is called ${trimmedName}. Choose a different name.`;
  }
  const canLeaveShape = shapeReason === undefined;
  const isCompanyAgent = company && draft.audience !== "me";

  const make = async (): Promise<void> => {
    if (inFlightRef.current || completed) {
      return;
    }
    inFlightRef.current = true;
    const { instructions } = draft;
    const mine = draft.audience === "me";
    const previousId = created?.id;
    const made = await run(async (session) => {
      if (instructionsTooLong(instructions)) {
        throw instructionFileErrors.create("instructions.too_large", {
          maxLength: instructionsMaxLength,
        });
      }
      const input = {
        name: trimmedName,
        job: draft.job.trim(),
        face: faceOf(draft.palette),
        model: null,
        modelRole: null,
      };
      const agent = await makeSetupAgent(
        session.connections,
        input,
        mine,
        created,
        () => {
          if (previousId !== undefined) {
            forgetUnsaved(previousId);
          }
          if (mountedRef.current) {
            setCreated(undefined);
          }
        }
      );
      if (mountedRef.current) {
        setCreated(agent);
      }
      const told =
        instructions.trim() === "" ||
        (await saveFirstInstructions(session, agent.id, instructions));
      if (mine) {
        return { agent, told };
      }
      if (draft.audience === "everyone") {
        await session.connections.setAgentReach(agent.id, true, {
          who: "everyone",
        });
      }
      const enabledClasses = companyToolClasses.filter((toolClass) =>
        draft.toolClasses.has(toolClass)
      );
      if (enabledClasses.length > 0) {
        const sameAsCompany = appAudienceOf({ who: "same", teams: [] });
        await Promise.all(
          enabledClasses.map(async (toolClass) => {
            await session.connections.setAgentToolClass(
              agent.id,
              toolClass,
              sameAsCompany
            );
          })
        );
      }
      const cron =
        draft.schedule === "asked"
          ? undefined
          : cronOf(draft.schedule, scheduledAt);
      if (cron !== undefined) {
        await session.connections.makeAgentWake(agent.id, {
          cron,
          personId,
          opening: draft.job.trim() === "" ? trimmedName : draft.job.trim(),
        });
      }
      return { agent, told };
    });
    if (made === undefined || !mountedRef.current) {
      inFlightRef.current = false;
      return;
    }
    setCompleted(true);
    const controller = new AbortController();
    celebrationAbortRef.current = controller;
    const celebrated = await waitForCelebration(celebrateMs, controller.signal);
    if (!celebrated || !mountedRef.current) {
      inFlightRef.current = false;
      return;
    }
    const chooseAccess = made.told && draft.audience === "nobody";
    await navigate({
      to: "/agents/$agent",
      params: { agent: made.agent.id },
      search: chooseAccess ? { tab: "access" } : {},
    });
  };

  return (
    <div {...stylex.props(newAgentStyles.page)}>
      <SetupTopBar
        canAdvance={canLeaveShape}
        disabled={busy || completed}
        maxReached={maxReached}
        onSelectStep={goTo}
        step={step}
      />
      <section
        aria-label={t`New agent`}
        {...stylex.props(newAgentStyles.stage)}
      >
        {step === "meet" ? (
          <MeetStep
            headingRef={stepHeadingRef}
            nodOn={String(nods)}
            onContinue={() => {
              goTo("shape");
            }}
            palette={draft.palette}
          />
        ) : null}

        {step === "shape" ? (
          <ShapeStep
            draft={draft}
            headingRef={stepHeadingRef}
            nameTaken={nameTaken}
            nodOn={String(nods)}
            onBack={() => {
              goTo("meet");
            }}
            onContinue={() => {
              goTo("tools");
            }}
            onJob={(job) => {
              setDraft((current) => ({ ...current, job }));
            }}
            onName={(name) => {
              setDraft((current) => ({
                ...current,
                name,
                ownName: name.trim() !== "",
                palette: current.ownPalette
                  ? current.palette
                  : paletteFrom(name.trim()),
              }));
            }}
            onPalette={(palette) => {
              setDraft((current) => ({
                ...current,
                palette,
                ownPalette: true,
              }));
              nod();
            }}
            onTemplate={(key) => {
              setDraft((current) =>
                current.template === key
                  ? { ...current, template: undefined }
                  : applyTemplate(current, key)
              );
              nod();
            }}
            shapeReason={shapeReason}
          />
        ) : null}

        {step === "tools" ? (
          <ToolsStep
            agentName={trimmedName}
            connectors={connectors}
            headingRef={stepHeadingRef}
            isCompanyAgent={isCompanyAgent}
            nodOn={String(nods)}
            onBack={() => {
              goTo("shape");
            }}
            onContinue={() => {
              goTo("work");
            }}
            onContinueWithoutTools={() => {
              setDraft((current) => ({
                ...current,
                toolClasses: new Set<CompanyToolClass>(),
              }));
              goTo("work");
            }}
            onToggleClass={(toolClass, checked) => {
              setDraft((current) => {
                const next = new Set(current.toolClasses);
                if (checked) {
                  next.add(toolClass);
                } else {
                  next.delete(toolClass);
                }
                return { ...current, toolClasses: next };
              });
              if (checked) {
                nod();
              }
            }}
            palette={draft.palette}
            toolClasses={draft.toolClasses}
          />
        ) : null}

        {step === "work" ? (
          <WorkStep
            busy={busy}
            company={company}
            completed={completed}
            draft={draft}
            failure={failure}
            headingRef={stepHeadingRef}
            nodOn={String(nods)}
            onAudience={(audience) => {
              clear();
              setDraft((current) => ({
                ...current,
                audience,
                toolClasses:
                  audience === "me"
                    ? new Set<CompanyToolClass>()
                    : current.toolClasses,
              }));
              nod();
            }}
            onBack={() => {
              goTo("tools");
            }}
            onCreate={make}
            onInstructions={(instructions) => {
              clear();
              setDraft((current) => ({
                ...current,
                instructions,
                ownInstructions: true,
              }));
            }}
            onSchedule={(schedule) => {
              clear();
              setDraft((current) => ({ ...current, schedule }));
              nod();
            }}
            own={own}
          />
        ) : null}
      </section>
    </div>
  );
};

/**
 * The new agent's page, drawn immediately: the calm top bar and centered living
 * Orb mount before core answers so the view transition (`styles.css` `agent-new`)
 * lands cleanly. Once `page` resolves, the 4-step guided stage appears.
 */
export const NewAgent = ({
  page,
  initialTemplate,
  personId,
  company,
  celebrateMs = durations.ui,
}: {
  page: Promise<Loaded<NewAgentData>>;
  initialTemplate?: string | undefined;
  /** The person making it: a schedule chosen here works for them. */
  personId: string;
  /** Whether they may make one for the company: its admins. */
  company: boolean;
  /** Celebration duration before navigating on creation; tests may pass 0. */
  celebrateMs?: number;
}) => {
  const { i18n, t } = useLingui();
  const answer = useAnswered(page);
  // Keep the last ready read so sidebar-driven router invalidations never reset
  // the person's progress mid-setup.
  const [read, setRead] = useState<Loaded<NewAgentData>>();
  const keeps = read?.state === "ready" && answer?.state !== "ready";
  if (answer !== undefined && answer !== read && !keeps) {
    setRead(answer);
  }
  if (read !== undefined && read.state !== "ready") {
    return (
      <PageNotLoaded
        crumbs={[{ label: t`Agents`, to: "/agents" }, { label: t`New agent` }]}
        page={read}
      />
    );
  }
  if (read !== undefined && !read.data.ownOn && !company) {
    return <Navigate replace to="/agents" />;
  }
  if (read === undefined) {
    const initialStep: SetupStep =
      templateOf(initialTemplate) === undefined ? "meet" : "shape";
    return (
      <div {...stylex.props(newAgentStyles.page)}>
        <SetupTopBar
          canAdvance={false}
          disabled
          maxReached={0}
          step={initialStep}
        />
        <section
          aria-label={t`New agent`}
          {...stylex.props(newAgentStyles.stage)}
        >
          <div
            data-slot="new-agent-head"
            {...stylex.props(newAgentStyles.heroSlot)}
          >
            <AgentOrb
              follow
              live
              palette={startingPalette(initialTemplate, i18n)}
              size="lg"
              state="idle"
            />
          </div>
        </section>
      </div>
    );
  }
  return (
    <NewAgentStage
      celebrateMs={celebrateMs}
      company={company}
      connectors={read.data.connectors ?? []}
      initialTemplate={initialTemplate}
      own={read.data.ownOn}
      personId={personId}
      taken={read.data.taken}
    />
  );
};
