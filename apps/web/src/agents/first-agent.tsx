import { Button } from "@grasp-os/ui/components/button";
import { useLingui } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";

import { brands } from "../connections/brands.ts";
import type { Brand } from "../connections/brands.ts";
import { ProviderMark } from "../connections/provider-mark.tsx";
import { FirstRun } from "../first-run.tsx";
import { agentTemplates } from "./agent-templates.ts";

const mark = (id: Brand) => (
  <ProviderMark id={id} logo={null} name={brands[id].name} size="default" />
);

export const FirstAgent = () => {
  const { t, i18n } = useLingui();
  return (
    <FirstRun
      title={t`Set up your first agent`}
      description={t`Pick a job or describe your own. Agents don't answer in chats or Teams yet.`}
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
