import type { TriggerKind } from "@grasp-os/shared/workflow-triggers";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@grasp-os/ui/components/dropdown-menu";
import { useSidebar } from "@grasp-os/ui/components/sidebar";
import {
  EllipsisIcon,
  HistoryIcon,
  Icon,
  InboxIcon,
  SettingsIcon,
  WorkflowIcon,
} from "@grasp-os/ui/lib/icons";
import type { MessageDescriptor } from "@lingui/core";
import { msg, plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";

import { formatNumber } from "../format.ts";
import { usePagePanelShown } from "../frame/page-panel.tsx";
import type { TriggerBlock } from "./overview.ts";
import type { WorkflowView } from "./page-search.ts";

const styles = stylex.create({
  // On a phone the dot stays with the menu and the count. The reason is
  // still in the button's name and in the menu itself.
  words: {
    display: { default: "inline", "@container bar (width < 26rem)": "none" },
  },
});

const approvals: Record<
  TriggerKind,
  { label: MessageDescriptor; reason: MessageDescriptor }
> = {
  email: {
    label: msg`Email approval`,
    reason: msg`The email trigger needs approval.`,
  },
  schedule: {
    label: msg`Schedule approval`,
    reason: msg`The schedule needs approval.`,
  },
  connector: {
    label: msg`Trigger approval`,
    reason: msg`The connection trigger needs approval.`,
  },
  webhook: {
    label: msg`Webhook approval`,
    reason: msg`The webhook needs approval.`,
  },
};

const issueOf = (
  paused: boolean,
  blocked: TriggerBlock | null,
  admin: boolean
) => {
  if (paused) {
    return {
      action: null,
      label: msg({ message: "Paused", context: "a workflow someone paused" }),
      reason: msg`This workflow is paused, but existing runs can finish.`,
    };
  }
  if (blocked === null) {
    return null;
  }
  return blocked.why === "waiting"
    ? { ...approvals[blocked.kind], action: admin ? "review" : "triggers" }
    : {
        action: "triggers",
        label: msg`Trigger blocked`,
        reason: msg`The trigger can’t start this workflow.`,
      };
};

const MenuTrigger = ({
  label,
  waiting,
}: {
  label: string | undefined;
  waiting: number;
}) => {
  const { t } = useLingui();
  const menu =
    waiting > 0
      ? t`${plural(waiting, { one: "Workflow menu, # thing waiting for you", other: "Workflow menu, # things waiting for you" })}`
      : t`Workflow menu`;
  // Keep the tooltip mounted as the last answer goes and the button
  // becomes icon-only, so a focused trigger keeps its place.
  const name = label === undefined ? menu : t`${label} · ${menu}`;
  const count =
    waiting > 0 ? <Badge size="sm">{formatNumber(waiting)}</Badge> : null;
  return (
    <DropdownMenuTrigger asChild>
      <Button
        aria-label={name}
        tooltip={name}
        size={label === undefined && waiting === 0 ? "icon-sm" : "sm"}
        variant="ghost"
      >
        {label === undefined ? null : (
          <Badge dot variant="warning">
            <span {...stylex.props(styles.words)}>{label}</span>
          </Badge>
        )}
        <Icon icon={EllipsisIcon} />
        {count}
      </Button>
    </DropdownMenuTrigger>
  );
};

/** Runs is the canvas's panel, never the builder-only Runs and tests page. */
export const WorkflowMenu = ({
  workflow,
  view,
  admin,
  builder,
  paused,
  blocked,
  waiting,
}: {
  workflow: string;
  view: WorkflowView | undefined;
  admin: boolean;
  builder: boolean;
  paused: boolean;
  /** Only a live workflow whose triggers the viewer manages. */
  blocked: TriggerBlock | null;
  waiting: number;
}) => {
  const { t, i18n } = useLingui();
  const { shown, show } = usePagePanelShown();
  const { isMobile, open } = useSidebar();
  // Builders navigate in the sidebar. Readers keep the main sidebar.
  const navigation = !builder || isMobile || !open;
  const issue = issueOf(paused, blocked, admin);
  const runs = t`Recent runs`;
  if (view !== undefined && !navigation && issue === null && waiting === 0) {
    return null;
  }
  return (
    <DropdownMenu>
      <MenuTrigger
        label={issue === null ? undefined : i18n._(issue.label)}
        waiting={waiting}
      />
      <DropdownMenuContent align="end">
        {issue === null ? null : (
          <>
            <DropdownMenuGroup>
              <DropdownMenuLabel>{i18n._(issue.reason)}</DropdownMenuLabel>
              {issue.action === "review" ? (
                <DropdownMenuItem asChild icon={InboxIcon}>
                  <Link to="/inbox">{t`Review in Inbox`}</Link>
                </DropdownMenuItem>
              ) : null}
              {issue.action === "triggers" ? (
                <DropdownMenuItem asChild icon={SettingsIcon}>
                  <Link
                    to="/workflows/$workflow"
                    params={{ workflow }}
                    search={{ view: "settings", section: "triggers" }}
                  >{t`View triggers`}</Link>
                </DropdownMenuItem>
              ) : null}
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
          </>
        )}
        {view === undefined ? (
          <DropdownMenuCheckboxItem
            checked={shown}
            closeOnSelect
            label={runs}
            onCheckedChange={show}
          >
            {runs}
            {waiting > 0 ? (
              <Badge size="sm">{formatNumber(waiting)}</Badge>
            ) : null}
          </DropdownMenuCheckboxItem>
        ) : (
          <DropdownMenuItem asChild icon={WorkflowIcon}>
            <Link
              to="/workflows/$workflow"
              params={{ workflow }}
            >{t`Back to workflow`}</Link>
          </DropdownMenuItem>
        )}
        {navigation && builder && view !== "runs" ? (
          <DropdownMenuItem asChild icon={HistoryIcon}>
            <Link
              to="/workflows/$workflow"
              params={{ workflow }}
              search={{ view: "runs" }}
            >
              {t({
                message: "Runs and tests",
                context: "a workflow's builder view",
              })}
            </Link>
          </DropdownMenuItem>
        ) : null}
        {navigation && view !== "settings" ? (
          <DropdownMenuItem asChild icon={SettingsIcon}>
            <Link
              to="/workflows/$workflow"
              params={{ workflow }}
              search={{ view: "settings" }}
            >
              {t({ message: "Settings", context: "a workflow's view" })}
            </Link>
          </DropdownMenuItem>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
};
