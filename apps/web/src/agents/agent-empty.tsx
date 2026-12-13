import { Button } from "@grasp-os/ui/components/button";
import {
  Empty,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@grasp-os/ui/components/empty";
import { Text } from "@grasp-os/ui/components/text";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";

import { FirstRunFigure } from "../first-run-figure.tsx";
import { FirstRun, FirstRunTask } from "../first-run.tsx";
import { WorkMark } from "../work-objects.tsx";
import { agentTemplates } from "./agent-templates.ts";

const styles = stylex.create({
  waiting: { width: "auto", height: "auto" },
  full: { width: "100%" },
});

const tasks = agentTemplates.filter(({ key }) =>
  ["inbox", "meetings", "report"].includes(key)
);

export const EmptyAgents = ({
  canCreate,
  organization,
}: {
  canCreate: boolean;
  organization: boolean;
}) => {
  const { t, i18n } = useLingui();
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
      </Empty>
    );
  }
  return (
    <FirstRun
      tasks
      title={t`Set up your first agent`}
      description={t`Pick a task to get a draft you can edit, or start from scratch.`}
      items={["chat", "bell", "calendar", "person", "report", "mail"]}
      primary={
        <>
          <Text
            color="muted"
            size="xs"
          >{t`You can set up agents now, but they don't answer in chats or Teams yet.`}</Text>
          <Button asChild size="lg" shape="pill" style={styles.full}>
            <Link to="/agents/new">{t`New agent`}</Link>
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
      {tasks.map(({ key, label, description }) => (
        <li key={key}>
          <FirstRunTask
            to="/agents/new"
            search={{ way: "manual", template: key }}
            label={i18n._(label)}
            detail={i18n._(description)}
            mark={
              key === "inbox" ? (
                <img
                  src="/logos/microsoft-outlook.svg"
                  alt=""
                  width={26}
                  height={26}
                />
              ) : (
                <WorkMark kind={key === "meetings" ? "calendar" : "report"} />
              )
            }
          />
        </li>
      ))}
    </FirstRun>
  );
};
