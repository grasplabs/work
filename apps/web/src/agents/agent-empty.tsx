import { Button } from "@grasp-os/ui/components/button";
import {
  Empty,
  EmptyHeader,
  EmptyContent,
  EmptyMedia,
  EmptyTitle,
} from "@grasp-os/ui/components/empty";
import { Text } from "@grasp-os/ui/components/text";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";

import { FirstRunFigure } from "../first-run-figure.tsx";

const styles = stylex.create({
  waiting: { width: "auto", height: "auto" },
});
export const EmptyAgents = ({
  canCreate,
  organization,
}: {
  canCreate: boolean;
  organization: boolean;
}) => {
  const { t } = useLingui();
  return (
    <Empty size="lg">
      <EmptyHeader>
        <EmptyMedia style={styles.waiting}>
          <FirstRunFigure />
        </EmptyMedia>
        <EmptyTitle level={1}>
          {canCreate ? t`Set up your first agent` : t`No agents yet`}
        </EmptyTitle>
        <Text
          color="muted"
          size="sm"
        >{t`Agents don't answer in chats or Teams yet.`}</Text>
      </EmptyHeader>
      {canCreate ? (
        <EmptyContent>
          <Button asChild size="lg" shape="pill">
            <Link to="/agents/new">{t`New agent`}</Link>
          </Button>
          {organization ? (
            <Button asChild variant="secondary" shape="pill" size="lg">
              <Link
                to="/agents"
                search={{ tab: "organization" }}
              >{t`See your organization's agents`}</Link>
            </Button>
          ) : null}
        </EmptyContent>
      ) : null}
    </Empty>
  );
};
