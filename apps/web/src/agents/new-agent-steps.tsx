import { agentJobMax, agentNameMax } from "@grasp-os/shared/agents";
import { companyToolClasses } from "@grasp-os/shared/connect";
import type { CompanyToolClass } from "@grasp-os/shared/connect";
import { Button } from "@grasp-os/ui/components/button";
import { Field, FieldError, FieldLabel } from "@grasp-os/ui/components/field";
import { Input } from "@grasp-os/ui/components/input";
import { Separator } from "@grasp-os/ui/components/separator";
import { Switch } from "@grasp-os/ui/components/switch";
import { Text } from "@grasp-os/ui/components/text";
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
import type { MessageDescriptor } from "@lingui/core";
import { msg, plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useId } from "react";
import type { Ref } from "react";

import { ProviderMark } from "../connections/provider-mark.tsx";
import { classNames } from "../settings/stephen-settings.tsx";
import { AgentFailure } from "./agent-facts.tsx";
import { agentTemplates } from "./agent-templates.ts";
import type { SetupConnector } from "./new-agent-connectors.ts";
import {
  ChoiceRows,
  InstructionsField,
  InstructionsRow,
  PalettePicker,
  schedules,
  StepCopy,
} from "./new-agent-stage.tsx";
import type { Schedule } from "./new-agent-stage.tsx";
import { newAgentStyles } from "./new-agent-styles.ts";
import type { AgentPalette } from "./orb/palette.ts";

// The words and controls of the New agent stage's four steps, each drawn
// under the one living Orb (new-agent-stage.tsx). What they change is the
// draft in new-agent.tsx; nothing here writes to core.

/** The agent as it is being shaped, across the four steps. */
export interface Draft {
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
  /** Whether the person is writing its instructions rather than starting from a template. */
  writing: boolean;
  /** Whether the person typed their own name (kept when switching starting points). */
  ownName: boolean;
  /** Whether the person explicitly picked a palette swatch. */
  ownPalette: boolean;
  /** Whether the person typed their own instructions. */
  ownInstructions: boolean;
}

/** What every step is given. */
interface StepProps {
  headingRef: Ref<HTMLHeadingElement>;
  /** Whether its words are on their way out. */
  leaving: boolean;
  onContinue: () => void;
}

/** One line for each tool class: short enough to stay one in every language. */
const toolClassDescriptions = {
  "read-own": msg`Mail, calendar and files`,
  "read-company": msg`Shared mail and files`,
  "change-own": msg`Drafts and events, once confirmed`,
  "change-company": msg`Company records, once confirmed`,
  "reach-others": msg`Mail and messages, once confirmed`,
  "read-others": msg`Chats and meetings they were in`,
} as const satisfies Record<CompanyToolClass, MessageDescriptor>;

const toolClassIcons: Record<CompanyToolClass, IconData> = {
  "read-own": MailIcon,
  "read-company": FolderIcon,
  "change-own": FilePenIcon,
  "change-company": DatabaseIcon,
  "reach-others": SendIcon,
  "read-others": MessageCircleIcon,
};

/** Step 1: meet your agent. */
export const MeetStep = ({ headingRef, leaving, onContinue }: StepProps) => {
  const { t } = useLingui();
  const rows: { icon: IconData; title: string; line: string }[] = [
    {
      icon: SparklesIcon,
      title: t`Built for real work`,
      line: t`It runs when you ask, or on a schedule.`,
    },
    {
      icon: CableIcon,
      title: t`Connected to your tools`,
      line: t`It uses only what you allow.`,
    },
    {
      icon: SlidersHorizontalIcon,
      title: t`Always in your control`,
      line: t`Change it, pause it or delete it anytime.`,
    },
  ];
  return (
    <StepCopy
      actions={
        <Button
          onClick={onContinue}
          shape="pill"
          size="lg"
          style={newAgentStyles.fullWidth}
        >
          {t`Continue`}
        </Button>
      }
      headingRef={headingRef}
      leaving={leaving}
      subtitle={t`A colleague that gets work done your way.`}
      title={t`Meet your agent`}
    >
      <ul {...stylex.props(newAgentStyles.valueList)}>
        {rows.map((row) => (
          <li key={row.title} {...stylex.props(newAgentStyles.valueRow)}>
            <span
              aria-hidden="true"
              {...stylex.props(newAgentStyles.valueIcon)}
            >
              <Icon icon={row.icon} />
            </span>
            <div>
              <Text as="div" color="default" size="sm" weight="medium">
                {row.title}
              </Text>
              <Text as="div" color="muted" size="sm">
                {row.line}
              </Text>
            </div>
          </li>
        ))}
      </ul>
    </StepCopy>
  );
};

/** Step 2: its look, its name, what it does, and a starting point or the person's own words. */
export const ShapeStep = ({
  headingRef,
  leaving,
  onContinue,
  draft,
  nameTaken,
  reason,
  onPalette,
  onTemplate,
  onWrite,
  onName,
  onJob,
  onInstructions,
}: StepProps & {
  draft: Draft;
  nameTaken: boolean;
  /** Why it can't go on yet; none when it can. */
  reason: string | undefined;
  onPalette: (palette: AgentPalette) => void;
  onTemplate: (key: string) => void;
  onWrite: () => void;
  onName: (name: string) => void;
  onJob: (job: string) => void;
  onInstructions: (instructions: string) => void;
}) => {
  const { t, i18n } = useLingui();
  const form = useId();
  const trimmedName = draft.name.trim();
  return (
    <StepCopy
      actions={
        <Button
          disabled={reason !== undefined}
          focusableWhenDisabled
          form={form}
          shape="pill"
          size="lg"
          style={newAgentStyles.fullWidth}
          tooltip={reason}
          type="submit"
        >
          {t`Continue`}
        </Button>
      }
      headingRef={headingRef}
      leaving={leaving}
      subtitle={t`Pick a starting point, or write your own.`}
      title={t`Shape your agent`}
    >
      <PalettePicker onChange={onPalette} value={draft.palette} />
      <fieldset
        aria-label={t`Starting points`}
        {...stylex.props(newAgentStyles.fieldset, newAgentStyles.chipRow)}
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
                newAgentStyles.chip,
                selected && newAgentStyles.chipChosen,
                focusRing
              )}
            >
              {i18n._(template.label)}
            </button>
          );
        })}
        <button
          aria-pressed={draft.writing}
          onClick={onWrite}
          type="button"
          {...stylex.props(
            newAgentStyles.chip,
            draft.writing && newAgentStyles.chipChosen,
            focusRing
          )}
        >
          {t`Write my own`}
        </button>
      </fieldset>
      <form
        id={form}
        onSubmit={(event) => {
          event.preventDefault();
          if (reason === undefined) {
            onContinue();
          }
        }}
        {...stylex.props(newAgentStyles.body)}
      >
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
        {draft.writing ? (
          <div {...stylex.props(newAgentStyles.appear)}>
            <InstructionsField
              focused
              onChange={onInstructions}
              value={draft.instructions}
            />
          </div>
        ) : null}
      </form>
    </StepCopy>
  );
};

/** The company's tool classes, each a switch, all off until turned on. */
const ToolSwitches = ({
  toolClasses,
  onToggle,
}: {
  toolClasses: ReadonlySet<CompanyToolClass>;
  onToggle: (toolClass: CompanyToolClass, on: boolean) => void;
}) => {
  const { t, i18n } = useLingui();
  const prefix = useId();
  return (
    <ul aria-label={t`Tool access`} {...stylex.props(newAgentStyles.toolList)}>
      {companyToolClasses.map((toolClass) => {
        const on = toolClasses.has(toolClass);
        const label = i18n._(classNames[toolClass]);
        const switchId = `${prefix}-${toolClass}`;
        const lineId = `${switchId}-line`;
        return (
          <li key={toolClass} {...stylex.props(newAgentStyles.toolRow)}>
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
              <Text as="div" color="muted" id={lineId} size="xs">
                {i18n._(toolClassDescriptions[toolClass])}
              </Text>
            </div>
            <Switch
              aria-describedby={lineId}
              aria-label={label}
              checked={on}
              id={switchId}
              onCheckedChange={(checked) => {
                onToggle(toolClass, checked);
              }}
            />
          </li>
        );
      })}
    </ul>
  );
};

/** The person's own connected apps, which an agent of their own works with. */
const OwnTools = ({ connected }: { connected: readonly SetupConnector[] }) => {
  const { t } = useLingui();
  if (connected.length === 0) {
    return (
      <div {...stylex.props(newAgentStyles.personalEmpty)}>
        <Text as="div" color="default" size="sm" weight="medium">
          {t`Nothing connected yet`}
        </Text>
        <Text as="div" color="muted" size="sm">
          {t`Connect your apps anytime in Connectors.`}
        </Text>
      </div>
    );
  }
  return (
    <ul
      aria-label={t`Connected tools`}
      {...stylex.props(newAgentStyles.toolList)}
    >
      {connected.slice(0, 5).map((connector) => (
        <li key={connector.key} {...stylex.props(newAgentStyles.toolRow)}>
          <ProviderMark
            decorative
            id={connector.id}
            logo={connector.logo}
            name={connector.name}
            size="sm"
          />
          <div {...stylex.props(newAgentStyles.toolCopy)}>
            <Text as="div" color="default" size="sm" truncate weight="medium">
              {connector.name}
            </Text>
          </div>
          <Text as="span" color="muted" size="xs">
            {t`Connected`}
          </Text>
        </li>
      ))}
    </ul>
  );
};

/** Step 3: what it may use, under the workspace's connectors drifting round the Orb. */
export const ToolsStep = ({
  headingRef,
  leaving,
  onContinue,
  agentName,
  forCompany,
  toolClasses,
  connectors,
  onToggle,
}: StepProps & {
  agentName: string;
  /** Whether it is the company's: its tools are the company's classes, switched on here. */
  forCompany: boolean;
  toolClasses: ReadonlySet<CompanyToolClass>;
  connectors: readonly SetupConnector[];
  onToggle: (toolClass: CompanyToolClass, on: boolean) => void;
}) => {
  const { t } = useLingui();
  const count = toolClasses.size;
  const without = forCompany && count === 0;
  let words = t`Continue`;
  if (without) {
    words = t`Continue without tools`;
  } else if (forCompany) {
    words = plural(count, {
      one: "Continue with # tool",
      other: "Continue with # tools",
    });
  }
  return (
    <StepCopy
      actions={
        <Button
          onClick={onContinue}
          shape="pill"
          size="lg"
          style={newAgentStyles.fullWidth}
          variant={without ? "secondary" : "default"}
        >
          {words}
        </Button>
      }
      headingRef={headingRef}
      leaving={leaving}
      subtitle={
        forCompany
          ? t`Everything is off until you turn it on.`
          : t`It works with the apps you connected.`
      }
      title={t`Let ${agentName} stay ahead`}
    >
      <div {...stylex.props(newAgentStyles.card)}>
        {forCompany ? (
          <ToolSwitches onToggle={onToggle} toolClasses={toolClasses} />
        ) : (
          <OwnTools
            connected={connectors.filter(({ connected }) => connected)}
          />
        )}
      </div>
    </StepCopy>
  );
};

/** What each schedule is called. */
export const useScheduleNames = (): Record<Schedule, string> => {
  const { t } = useLingui();
  return {
    asked: t`When asked`,
    weekdays: t`Weekdays · 09:00`,
    daily: t`Every day · 09:00`,
    mondays: t`Mondays · 09:00`,
  };
};

/** Where the Create button stands while the agent is being made. */
const createStatusOf = (busy: boolean, failure: string | undefined) => {
  if (busy) {
    return "loading";
  }
  return failure === undefined ? "idle" : "error";
};

/** Step 4: whom it works for, when it runs, and a last look at its instructions. */
export const WorkStep = ({
  headingRef,
  leaving,
  onContinue,
  draft,
  company,
  own,
  busy,
  failure,
  onAudience,
  onSchedule,
  onInstructions,
}: StepProps & {
  draft: Draft;
  company: boolean;
  own: boolean;
  busy: boolean;
  failure: string | undefined;
  onAudience: (audience: Draft["audience"]) => void;
  onSchedule: (schedule: Schedule) => void;
  onInstructions: (instructions: string) => void;
}) => {
  const { t } = useLingui();
  const scheduleNames = useScheduleNames();
  const agentName = draft.name.trim();
  const audiences: { value: Draft["audience"]; label: string }[] = [
    { value: "everyone", label: t`Everyone in the company` },
    { value: "nobody", label: t`Nobody yet` },
    ...(own ? [{ value: "me" as const, label: t`Just for me` }] : []),
  ];
  return (
    <StepCopy
      actions={
        <Button
          disabled={busy}
          errorText={t`Couldn't create it`}
          loadingText={t`Creating…`}
          onClick={onContinue}
          shape="pill"
          size="lg"
          status={createStatusOf(busy, failure)}
          style={newAgentStyles.fullWidth}
        >
          {t`Create agent`}
        </Button>
      }
      headingRef={headingRef}
      leaving={leaving}
      subtitle={t`You can change all of this later.`}
      title={t`Choose how ${agentName} works`}
    >
      <AgentFailure>{failure}</AgentFailure>
      <div {...stylex.props(newAgentStyles.card)}>
        {company ? (
          <>
            <ChoiceRows
              disabled={busy}
              label={t`Who can ask it`}
              onChange={onAudience}
              options={audiences}
              value={draft.audience}
            />
            <Separator decorative />
          </>
        ) : null}
        {draft.audience === "me" ? null : (
          <>
            <ChoiceRows
              disabled={busy}
              label={t`When it runs`}
              onChange={onSchedule}
              options={schedules.map((each) => ({
                value: each,
                label: scheduleNames[each],
              }))}
              value={draft.schedule}
            />
            <Separator decorative />
          </>
        )}
        <InstructionsRow
          disabled={busy}
          onChange={onInstructions}
          value={draft.instructions}
        />
      </div>
    </StepCopy>
  );
};
