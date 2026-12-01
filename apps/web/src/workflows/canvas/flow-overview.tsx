import { Badge } from "@grasp-os/ui/components/badge";
import { BrandIcon } from "@grasp-os/ui/components/brand-icon";
import { Heading } from "@grasp-os/ui/components/heading";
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
import { StatGroup } from "@grasp-os/ui/components/stat";
import { Text } from "@grasp-os/ui/components/text";
import {
  CircleUserIcon,
  Icon,
  FolderIcon,
  UsersIcon,
  ZapIcon,
} from "@grasp-os/ui/lib/icons";
import { font, space } from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { HubSpotLogo, MicrosoftLogo } from "../../connections/brand-logos.ts";
import { SectionCard } from "../../connections/section-card.tsx";
import { formatDay, formatNumber, formatPercent } from "../../format.ts";
import { ProcessBadge } from "../business-process.tsx";
import { sampleOverview } from "./sample.ts";

// Concept E's Overview (concept/workflow-canvas only): what a workflow is
// for someone who opens it and has never seen it, in one column of
// cards: what it does, how it has run, the apps it works in, whom it is
// shared with, and who built it and which version is live. Sample
// figures; `sampleOverview` (sample.ts) names where each is read today.

const styles = stylex.create({
  page: {
    // The text the reference's shell gives a page.
    fontSize: font.textBase,
    lineHeight: font.textBaseLine,
    flexGrow: 1,
    minHeight: 0,
    overflowY: "auto",
  },
  column: {
    display: "flex",
    flexDirection: "column",
    gap: space["8"],
    boxSizing: "border-box",
    width: "100%",
    maxWidth: "48rem",
    marginInline: "auto",
    paddingBlock: space["10"],
    paddingInline: space["6"],
  },
  intro: { display: "flex", flexDirection: "column", gap: space["3"] },
  starts: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["3"],
  },
});

const logos = { microsoft: MicrosoftLogo, hubspot: HubSpotLogo } as const;

const memberIcons = {
  person: CircleUserIcon,
  team: UsersIcon,
  project: FolderIcon,
} as const;

/** The workflow explained: what it does, how it runs, what it reaches, whom it serves. */
export const FlowOverview = () => {
  const { t } = useLingui();
  const overview = sampleOverview;
  const runs: Readonly<Record<keyof typeof overview.runs, number>> =
    overview.runs;
  const { started, completed, failed, completedAlone, waiting } = runs;
  const ended = completed + failed;
  const roles = { user: t`Uses it`, builder: t`Builds it` } as const;
  const memberTypes = {
    person: t`Person`,
    team: t`Team`,
    project: t`Project`,
  } as const;
  return (
    <div {...stylex.props(styles.page)}>
      <div {...stylex.props(styles.column)}>
        <section {...stylex.props(styles.intro)}>
          <Heading level={2} size="sm">{t`What it does`}</Heading>
          <Text size="lg">{overview.summary}</Text>
          <span {...stylex.props(styles.starts)}>
            <Badge icon={ZapIcon} variant="outline">
              {overview.starts}
            </Badge>
            <ProcessBadge process={overview.process} />
          </span>
        </section>
        <StatGroup
          aria-label={t`The last 30 days`}
          items={[
            { label: t`Runs`, value: formatNumber(started) },
            {
              label: t`Succeeded`,
              value: ended === 0 ? "–" : formatPercent(completed / ended),
              change: t`${plural(failed, { one: "# failed", other: "# failed" })}`,
              variant: failed > 0 ? "warning" : "default",
            },
            {
              label: t`Without a person`,
              value:
                completed === 0
                  ? "–"
                  : formatPercent(completedAlone / completed),
            },
            {
              label: t`Waiting on people`,
              value: formatNumber(waiting),
              variant: waiting > 0 ? "info" : "default",
            },
          ]}
        />
        <SectionCard
          description={t`What it reads and changes, and through which account.`}
          flush
          title={t`Apps it works in`}
          variant="grouped"
        >
          <ItemGroup separated>
            {overview.apps.map((app) => (
              <Item key={app.name}>
                <ItemMedia>
                  <BrandIcon
                    decorative
                    logo={app.brand === null ? undefined : logos[app.brand]}
                    name={app.name}
                    size="sm"
                  />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>{app.name}</ItemTitle>
                  <ItemDescription>
                    {app.account ?? t`No account connected yet`}
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  {app.connected ? (
                    <Badge dot variant="success">{t`Connected`}</Badge>
                  ) : (
                    <Badge dot variant="warning">{t`Needs a connection`}</Badge>
                  )}
                </ItemActions>
              </Item>
            ))}
          </ItemGroup>
        </SectionCard>
        <SectionCard
          description={t`Who can run it and see its runs, and who can change it.`}
          flush
          title={t`Shared with`}
          variant="grouped"
        >
          <ItemGroup separated>
            {overview.members.map((member) => (
              <Item key={`${member.type}:${member.name}`}>
                <ItemMedia variant="icon">
                  <Icon icon={memberIcons[member.type]} />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>{member.name}</ItemTitle>
                  <ItemDescription>{memberTypes[member.type]}</ItemDescription>
                </ItemContent>
                <ItemActions>
                  <Badge variant="secondary">{roles[member.role]}</Badge>
                </ItemActions>
              </Item>
            ))}
          </ItemGroup>
        </SectionCard>
        <SectionCard title={t`About`} variant="grouped">
          <KeyValueList
            items={[
              { id: "builtBy", label: t`Built by`, value: overview.builtBy },
              {
                id: "live",
                label: t`Live version`,
                value: t`Version ${overview.version.live}`,
              },
              {
                id: "published",
                label: t`Published`,
                value: t`${formatDay(overview.version.publishedAt)} by ${overview.version.publishedBy}`,
              },
              {
                id: "created",
                label: t`Made`,
                value: formatDay(overview.createdAt),
              },
            ]}
            orientation="horizontal"
          />
        </SectionCard>
      </div>
    </div>
  );
};
