import { Button } from "@grasp-os/ui/components/button";
import {
  Empty,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@grasp-os/ui/components/empty";
import { Text } from "@grasp-os/ui/components/text";
import { ChevronRightIcon, Icon } from "@grasp-os/ui/lib/icons";
import { colors, font, radius, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";

import { FirstRunFigure } from "../first-run-figure.tsx";
import { FirstRun } from "../first-run.tsx";
import { WorkMark } from "../work-objects.tsx";
import { agentTemplates } from "./agent-templates.ts";

const styles = stylex.create({
  waiting: { width: "auto", height: "auto" },
  task: {
    display: "flex",
    alignItems: "center",
    gap: space[3],
    marginInline: `calc(-1 * ${space[2]})`,
    marginBlock: `calc(-1 * ${space[1]})`,
    paddingInline: space[2],
    paddingBlock: space[1],
    borderRadius: radius.lg,
    textDecoration: "none",
    color: {
      default: colors.bodyForeground,
      ":hover": colors.foreground,
      ":focus-visible": colors.foreground,
    },
    backgroundColor: {
      default: "transparent",
      ":hover": colors.muted,
      ":focus-visible": colors.muted,
    },
    outlineColor: colors.ring,
    outlineOffset: 2,
    outlineStyle: { default: "none", ":focus-visible": "solid" },
    outlineWidth: 2,
  },
  mark: { width: space[8], height: space[8], flexShrink: 0 },
  words: { flexGrow: 1, fontSize: font.textSm, lineHeight: font.textSmLine },
  title: { fontWeight: font.weightMedium },
  notice: {
    textAlign: "center",
    textWrap: "balance",
    marginBlockStart: space[3],
  },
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
          <EmptyTitle>{t`No agents yet`}</EmptyTitle>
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
      title={t`Set up your first agent`}
      description={t`Pick a task to get a draft you can edit, or start from scratch.`}
      items={["chat", "bell", "calendar", "person", "report", "mail"]}
      primary={
        <>
          <Button asChild size="lg">
            <Link to="/agents/new">{t`New agent`}</Link>
          </Button>
          <div {...stylex.props(styles.notice)}>
            <Text
              color="muted"
              size="xs"
            >{t`You can set up agents now, but they don't answer in chats or Teams yet.`}</Text>
          </div>
        </>
      }
      secondary={
        organization ? (
          <Button asChild variant="ghost">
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
          <Link
            to="/agents/new"
            search={{ way: "manual", template: key }}
            {...stylex.props(styles.task)}
          >
            {key === "inbox" ? (
              <img
                src="/logos/microsoft-outlook.svg"
                alt=""
                {...stylex.props(styles.mark)}
              />
            ) : (
              <span {...stylex.props(styles.mark)}>
                <WorkMark kind={key === "meetings" ? "calendar" : "report"} />
              </span>
            )}
            <div {...stylex.props(styles.words)}>
              <span {...stylex.props(styles.title)}>{i18n._(label)}</span>
              <Text color="muted" size="sm">
                {i18n._(description)}
              </Text>
            </div>
            <Icon icon={ChevronRightIcon} />
          </Link>
        </li>
      ))}
    </FirstRun>
  );
};
