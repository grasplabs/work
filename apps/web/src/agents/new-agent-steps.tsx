import { companyToolClasses } from "@grasp-os/shared/connect";
import type { CompanyToolClass } from "@grasp-os/shared/connect";
import { Button } from "@grasp-os/ui/components/button";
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
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { useId } from "react";
import type { Ref } from "react";

import { ProviderMark } from "../connections/provider-mark.tsx";
import { classNames } from "../settings/stephen-settings.tsx";
import type { SetupConnector } from "./new-agent-connectors.ts";
import { StepCopy } from "./new-agent-stage.tsx";
import { newAgentStyles } from "./new-agent-styles.ts";

// The two beats before a new agent's chat, each drawn under the one living
// Orb (new-agent-stage.tsx): who it is, and what it may use. Nothing here
// writes to core; what is switched on goes along with the chat.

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

/** The first beat: meet your agent. */
export const MeetStep = ({ headingRef, leaving, onContinue }: StepProps) => {
  const { t } = useLingui();
  const rows: { icon: IconData; title: string; line: string }[] = [
    {
      icon: SparklesIcon,
      title: t`Built for real work`,
      line: t`Tell it what to do in your own words.`,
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

/** The company's tool classes, each a switch, all off until turned on. */
const ToolSwitches = ({
  toolClasses,
  onToggle,
}: {
  toolClasses: readonly CompanyToolClass[];
  onToggle: (toolClass: CompanyToolClass, on: boolean) => void;
}) => {
  const { t, i18n } = useLingui();
  const prefix = useId();
  return (
    <ul aria-label={t`Tool access`} {...stylex.props(newAgentStyles.toolList)}>
      {companyToolClasses.map((toolClass) => {
        const on = toolClasses.includes(toolClass);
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

/** The person's apps, which an agent of their own works with: the connected ones, and the way to connect more. */
const OwnTools = ({
  connectors,
}: {
  connectors: readonly SetupConnector[];
}) => {
  const { t } = useLingui();
  if (connectors.length === 0) {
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
      aria-label={t`Your connections`}
      {...stylex.props(newAgentStyles.toolList)}
    >
      {connectors.slice(0, 5).map(({ key, id, logo, name, connected }) => (
        <li key={key} {...stylex.props(newAgentStyles.toolRow)}>
          <ProviderMark decorative id={id} logo={logo} name={name} size="sm" />
          <div {...stylex.props(newAgentStyles.toolCopy)}>
            <Text as="div" color="default" size="sm" truncate weight="medium">
              {name}
            </Text>
          </div>
          {connected ? (
            <Text as="span" color="muted" size="xs">
              {t`Connected`}
            </Text>
          ) : (
            <Button
              asChild
              aria-label={t`Connect ${name}`}
              size="sm"
              variant="outline"
            >
              <Link params={{ integration: key }} to="/connectors/$integration">
                {t`Connect`}
              </Link>
            </Button>
          )}
        </li>
      ))}
    </ul>
  );
};

/** The second beat: what it may use, under the workspace's connectors drifting round the Orb. */
export const ToolsStep = ({
  headingRef,
  leaving,
  onContinue,
  onWithout,
  forCompany,
  toolClasses,
  connectors,
  onToggle,
}: StepProps & {
  /** Goes on with nothing switched on. */
  onWithout: () => void;
  /** Whether the person makes agents for the company: what one may use is the company's classes of tools, switched on here. */
  forCompany: boolean;
  toolClasses: readonly CompanyToolClass[];
  connectors: readonly SetupConnector[];
  onToggle: (toolClass: CompanyToolClass, on: boolean) => void;
}) => {
  const { t } = useLingui();
  return (
    <StepCopy
      actions={
        <>
          <Button
            onClick={onContinue}
            shape="pill"
            size="lg"
            style={newAgentStyles.fullWidth}
          >
            {t`Continue`}
          </Button>
          <Button
            onClick={onWithout}
            shape="pill"
            size="lg"
            style={newAgentStyles.fullWidth}
            variant="ghost"
          >
            {forCompany
              ? t`Continue without tools`
              : t`Continue without connecting`}
          </Button>
        </>
      }
      headingRef={headingRef}
      leaving={leaving}
      subtitle={
        forCompany
          ? t`Everything is off until you turn it on.`
          : t`It works with the apps you connected.`
      }
      title={t`Let your agent stay ahead`}
    >
      <div {...stylex.props(newAgentStyles.card)}>
        {forCompany ? (
          <ToolSwitches onToggle={onToggle} toolClasses={toolClasses} />
        ) : (
          <OwnTools connectors={connectors} />
        )}
      </div>
    </StepCopy>
  );
};
