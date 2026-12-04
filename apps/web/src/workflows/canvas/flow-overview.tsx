import { Avatar, AvatarFallback } from "@grasp-os/ui/components/avatar";
import { Badge } from "@grasp-os/ui/components/badge";
import { BrandIcon } from "@grasp-os/ui/components/brand-icon";
import { Button } from "@grasp-os/ui/components/button";
import { Container } from "@grasp-os/ui/components/container";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { KeyValueList } from "@grasp-os/ui/components/key-value";
import { Link as TextLink } from "@grasp-os/ui/components/link";
import { PageHeader } from "@grasp-os/ui/components/page-header";
import { Section, SectionHeader } from "@grasp-os/ui/components/section-header";
import { StatGroup } from "@grasp-os/ui/components/stat";
import { Icon, MailIcon, UsersIcon } from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";

import { HubSpotLogo, MicrosoftLogo } from "../../connections/brand-logos.ts";
import { SectionCard } from "../../connections/section-card.tsx";
import { formatDay, formatNumber, formatPercent } from "../../format.ts";
import { processNames } from "../business-process.tsx";
import { sampleOverview } from "./sample.ts";

// Concept E's Overview (concept/workflow-canvas only): the workflow for
// someone who opens it and has never seen it. Its name and what it does
// head the page (PageHeader); then one card a topic, each row going
// where that thing is kept: how it has run (to its Runs), what starts it
// (to Settings, Triggers), the connectors it works through (to each
// connector's page), whom it is shared with (to Teams or Members) and
// the facts about it (its live version to Settings, History; its process
// to Settings, General). Sample figures; `sampleOverview` (sample.ts)
// names where each is read today. The links open the dev stack's own
// Client onboarding.

const styles = stylex.create({
  page: { flexGrow: 1, minHeight: 0, overflowY: "auto" },
  column: {
    display: "flex",
    flexDirection: "column",
    gap: space["10"],
    paddingBlock: space["10"],
    paddingInline: space["6"],
  },
});

const logos = { microsoft: MicrosoftLogo, hubspot: HubSpotLogo } as const;

/** The workflow explained: what it does, how it runs, what it reaches, whom it serves. */
export const FlowOverview = () => {
  const { t, i18n } = useLingui();
  const overview = sampleOverview;
  const workflow = { workflow: overview.workflowId } as const;
  const runs: Readonly<Record<keyof typeof overview.runs, number>> =
    overview.runs;
  const ended = runs.completed + runs.failed;
  const roles = { user: t`Uses it`, builder: t`Builds it` } as const;
  return (
    <div {...stylex.props(styles.page)}>
      <Container align="center">
        <div {...stylex.props(styles.column)}>
          <PageHeader
            description={overview.summary}
            size="sm"
            title={overview.name}
          />
          {/* The figures stand on their own box: a card round it would be a card in a card. */}
          <Section aria-labelledby="overview-runs">
            <SectionHeader
              actions={
                <Button asChild size="sm" variant="outline">
                  <Link
                    params={workflow}
                    search={{ view: "runs" }}
                    to="/workflows/$workflow"
                  >
                    {t`See its runs`}
                  </Link>
                </Button>
              }
              description={t`The last 30 days.`}
              headingLevel={2}
              id="overview-runs"
              title={t`Runs`}
              variant="group"
            />
            <StatGroup
              aria-label={t`Runs, the last 30 days`}
              items={[
                { label: t`Started`, value: formatNumber(runs.started) },
                {
                  label: t`Succeeded`,
                  value:
                    ended === 0 ? "–" : formatPercent(runs.completed / ended),
                  change: t`${plural(runs.failed, { one: "# failed", other: "# failed" })}`,
                  variant: runs.failed > 0 ? "warning" : "default",
                },
                {
                  label: t`Done without a person`,
                  value:
                    runs.completed === 0
                      ? "–"
                      : formatPercent(runs.completedAlone / runs.completed),
                },
              ]}
            />
          </Section>
          <SectionCard flush title={t`Starts when`} variant="grouped">
            <ItemGroup separated>
              {overview.triggers.map((trigger) => (
                <Item asChild key={trigger.id} size="xs">
                  <Link
                    params={workflow}
                    search={{ view: "settings", section: "triggers" }}
                    to="/workflows/$workflow"
                  >
                    <ItemMedia variant="icon">
                      <Icon icon={MailIcon} />
                    </ItemMedia>
                    <ItemContent>
                      <ItemTitle>{trigger.words}</ItemTitle>
                    </ItemContent>
                  </Link>
                </Item>
              ))}
            </ItemGroup>
          </SectionCard>
          <SectionCard flush title={t`Connectors`} variant="grouped">
            <ItemGroup separated>
              {overview.connectors.map((connector) => (
                <Item asChild key={connector.key} size="xs">
                  <Link
                    params={{ integration: connector.key }}
                    to="/connectors/$integration"
                  >
                    <ItemMedia align="center">
                      <BrandIcon
                        decorative
                        logo={
                          connector.brand === null
                            ? undefined
                            : logos[connector.brand]
                        }
                        name={connector.name}
                        size="sm"
                      />
                    </ItemMedia>
                    <ItemContent>
                      <ItemTitle>{connector.name}</ItemTitle>
                      <ItemDescription>
                        {connector.account ?? t`No account connected`}
                      </ItemDescription>
                    </ItemContent>
                    {connector.connected ? null : (
                      <ItemActions>
                        <Badge variant="warning">{t`Needs connecting`}</Badge>
                      </ItemActions>
                    )}
                  </Link>
                </Item>
              ))}
            </ItemGroup>
          </SectionCard>
          <SectionCard flush title={t`Shared with`} variant="grouped">
            <ItemGroup separated>
              {overview.members.map((member) => (
                <Item asChild key={member.id} size="xs">
                  <Link
                    to={
                      member.type === "team"
                        ? "/settings/teams"
                        : "/settings/members"
                    }
                  >
                    <ItemMedia align="center">
                      {member.type === "team" ? (
                        <Icon icon={UsersIcon} />
                      ) : (
                        <Avatar decorative name={member.name} size="xs">
                          <AvatarFallback />
                        </Avatar>
                      )}
                    </ItemMedia>
                    <ItemContent>
                      <ItemTitle>{member.name}</ItemTitle>
                    </ItemContent>
                    <ItemActions>
                      <Badge variant="secondary">{roles[member.role]}</Badge>
                    </ItemActions>
                  </Link>
                </Item>
              ))}
            </ItemGroup>
          </SectionCard>
          <SectionCard title={t`About it`} variant="grouped">
            <KeyValueList
              items={[
                {
                  id: "live",
                  label: t`Live version`,
                  value: (
                    <TextLink asChild>
                      <Link
                        params={workflow}
                        search={{ view: "settings", section: "history" }}
                        to="/workflows/$workflow"
                      >
                        {t`Version ${overview.liveVersion}`}
                      </Link>
                    </TextLink>
                  ),
                },
                {
                  id: "process",
                  label: t`Business process`,
                  value: (
                    <TextLink asChild>
                      <Link
                        params={workflow}
                        search={{ view: "settings", section: "general" }}
                        to="/workflows/$workflow"
                      >
                        {i18n._(processNames[overview.process])}
                      </Link>
                    </TextLink>
                  ),
                },
                {
                  id: "builtBy",
                  label: t`Built by`,
                  value: (
                    <TextLink asChild>
                      <Link to="/settings/members">{overview.builtBy}</Link>
                    </TextLink>
                  ),
                },
                {
                  id: "made",
                  label: t`Made`,
                  value: formatDay(overview.createdAt),
                },
              ]}
              orientation="horizontal"
            />
          </SectionCard>
        </div>
      </Container>
    </div>
  );
};
