import { Button } from "@grasp-os/ui/components/button";
import {
  Empty,
  EmptyContent,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@grasp-os/ui/components/empty";
import { Text } from "@grasp-os/ui/components/text";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";

import { FirstRunFigure } from "../first-run-figure.tsx";
import { FirstRun, FirstRunTask } from "../first-run.tsx";
import { pageTransitionAs, useCodeAhead } from "../navigation.ts";
import { WorkMark } from "../work-objects.tsx";
import { agentTemplates } from "./agent-templates.ts";

const styles = stylex.create({
  waiting: { width: "auto", height: "auto" },
  full: { width: "100%" },
});

// The first-run rows share the starting points’ labels and add a short detail.
const examples = [
  { key: "inbox", mark: "mail", detail: msg`Sorts mail and drafts replies.` },
  {
    key: "meetings",
    mark: "calendar",
    detail: msg`Gathers what you need to know.`,
  },
  {
    key: "report",
    mark: "report",
    detail: msg`Sums up the week for your team.`,
  },
] as const;

const tasks = agentTemplates.flatMap(({ key, label }) => {
  const example = examples.find((item) => item.key === key);
  return example === undefined ? [] : [{ ...example, label }];
});

/** The starting points a first run shows, by key: a new agent's chat offers the same. */
export const firstStartingPoints: readonly string[] = tasks.map(
  ({ key }) => key
);

export const EmptyAgents = ({
  canCreate,
  disabledReason,
  organization,
}: {
  canCreate: boolean;
  disabledReason?: string | undefined;
  organization: boolean;
}) => {
  const { t, i18n } = useLingui();
  // The new agent's page is there before New agent or a task is pressed,
  // so its Orb glides at once (navigation.ts).
  useCodeAhead("/_shell/agents/new");
  if (!canCreate) {
    return (
      <Empty size="lg">
        <EmptyHeader>
          <EmptyMedia style={styles.waiting}>
            <FirstRunFigure />
          </EmptyMedia>
          <EmptyTitle level={1}>{t`No agents yet`}</EmptyTitle>
          <Text
            color="muted"
            size="sm"
          >{t`Agents don't answer in chats or Teams yet.`}</Text>
        </EmptyHeader>
        <EmptyContent>
          <Button
            disabled
            focusableWhenDisabled
            shape="pill"
            size="lg"
            tooltip={disabledReason}
          >
            {t`New agent`}
          </Button>
        </EmptyContent>
      </Empty>
    );
  }
  return (
    <FirstRun
      tasks
      title={t`Set up your first agent`}
      description={t`Choose a task or start from scratch.`}
      items={["chat", "bell", "calendar", "person", "report", "mail"]}
      primary={
        <>
          <Text
            color="muted"
            size="xs"
          >{t`Agents don't answer in chats or Teams yet.`}</Text>
          <Button asChild size="lg" shape="pill" style={styles.full}>
            {/* Its Orb becomes the new agent's at the chat's top-left (styles.css `agent-new`). */}
            <Link to="/agents/new" {...pageTransitionAs("agent-new")}>
              {t`New agent`}
            </Link>
          </Button>
        </>
      }
      secondary={
        organization ? (
          <Button
            asChild
            variant="secondary"
            shape="pill"
            size="lg"
            style={styles.full}
          >
            <Link
              to="/agents"
              search={{ tab: "organization" }}
            >{t`See your organization's agents`}</Link>
          </Button>
        ) : null
      }
    >
      {tasks.map(({ key, label, detail, mark }) => (
        <li key={key}>
          <FirstRunTask
            to="/agents/new"
            search={{ template: key }}
            {...pageTransitionAs("agent-new")}
            label={i18n._(label)}
            detail={i18n._(detail)}
            mark={<WorkMark kind={mark} />}
          />
        </li>
      ))}
    </FirstRun>
  );
};
