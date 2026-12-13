import { Button } from "@grasp-os/ui/components/button";
import {
  Empty,
  EmptyContent,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@grasp-os/ui/components/empty";
import { UserSparklesIcon } from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";

import { brands } from "../connections/brands.ts";
import type { Brand } from "../connections/brands.ts";
import { ProviderMark } from "../connections/provider-mark.tsx";
import { FirstRun } from "../first-run.tsx";
import { agentTemplates } from "./agent-templates.ts";

const mark = (id: Brand) => (
  <ProviderMark id={id} logo={null} name={brands[id].name} size="default" />
);

export const EmptyAgents = ({
  makesOwn,
  companyAction,
}: {
  makesOwn: boolean;
  /** Only on an empty page, never inside My agents. */
  companyAction?: ReactNode;
}) => {
  const { t, i18n } = useLingui();
  if (!makesOwn) {
    return (
      <Empty size="lg">
        <EmptyHeader>
          <EmptyMedia icon={UserSparklesIcon} />
          <EmptyTitle>{t`No agents yet`}</EmptyTitle>
        </EmptyHeader>
        {companyAction === undefined ? null : (
          <EmptyContent>{companyAction}</EmptyContent>
        )}
      </Empty>
    );
  }
  return (
    <FirstRun
      title={t`Set up your first agent`}
      description={t`Choose a task you'd like your agent to handle for you.`}
      headingLevel={2}
      items={[
        mark("microsoft"),
        mark("linear"),
        mark("google"),
        mark("notion"),
        mark("hubspot"),
      ]}
      examples={agentTemplates
        .filter(({ key }) => ["inbox", "meetings", "report"].includes(key))
        .map(({ icon, label, description }) => ({
          icon,
          title: i18n._(label),
          description: i18n._(description),
        }))}
      primary={
        <Button asChild size="lg">
          <Link to="/agents/new">{t`New agent`}</Link>
        </Button>
      }
    />
  );
};
