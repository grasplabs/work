/**
 * An organization's Setup: the company's own Grasp as the admin runs it,
 * from the admin's own records (apps/deployer/src/clients/setup.ts), tab by tab, each
 * its own address: how it stands and what needs a look, and what the
 * admin's audit log keeps of it (src/admin/setup-status.tsx), the
 * releases it gets, and its settings. Set on the page as the product sets
 * one: a group's name over its facts and what staff do about them.
 *
 * What someone at Grasp does to it, where it shows
 * (src/admin/setup-actions.tsx): resume setting it up, pin it, move it to
 * another channel, change how its people sign in, apply its settings,
 * rotate its secrets, set its chat apps up, offboard it. Its account now
 * (reach, drift, shared secrets) is read live once the Status shows, and
 * said only when something is off.
 */
import type { AiStatusReport } from "@grasp-os/shared/ai-status-report";
import { channelWords } from "@grasp-os/shared/deployer/channel-words";
import type {
  ClientHostingView,
  ProvisioningProgress,
} from "@grasp-os/shared/deployer/hosting";
import type {
  ClientSetup,
  SealedSecretName,
} from "@grasp-os/shared/deployer/organizations";
import type { ClientProgress } from "@grasp-os/shared/deployer/rollout";
import type { MailLimits } from "@grasp-os/shared/mail-limits";
import { microsoftApprovalLink } from "@grasp-os/shared/microsoft-approval";
import { stageOfHost } from "@grasp-os/shared/names";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@grasp-os/ui/components/collapsible";
import { CopyButton } from "@grasp-os/ui/components/copy-button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { TabsLink, TabsNav } from "@grasp-os/ui/components/tabs";
import { Text } from "@grasp-os/ui/components/text";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { useReducer } from "react";
import type { ReactNode } from "react";

import { ClientHosting } from "./client-hosting.tsx";
import { UnreadPart, UnreadSection } from "./failure.tsx";
import { NotLive, useLive } from "./live.tsx";
import { WhenItTakesReleases } from "./maintenance-window.tsx";
import { clientWords } from "./rollout-words.ts";
import { partValue } from "./settled.tsx";
import type { Part } from "./settled.tsx";
import {
  ApplySettings,
  ChannelChange,
  MailChange,
  PinRelease,
  RotateSecrets,
  SealedSecretChange,
  SignInChange,
  TeamsBotChange,
  TeamsPackageDownload,
  useRefreshSetup,
} from "./setup-actions.tsx";
import type { Refresh } from "./setup-actions.tsx";
import { Actions, Facts, Group, Quiet } from "./setup-parts.tsx";
import type { Fact } from "./setup-parts.tsx";
import {
  dayOf,
  deployWords,
  History,
  setupNeedsOf,
  placedOf,
  releaseOf,
  secretsWaiting,
  Status,
} from "./setup-status.tsx";
import { slackAppManifest, slackRequestUrl } from "./slack-app.ts";
import { formatDate } from "./words.ts";

const styles = stylex.create({
  // The tabs, then the tab's parts a step further apart than the lines within each.
  page: { display: "flex", flexDirection: "column", gap: space["8"] },
  parts: { display: "flex", flexDirection: "column", gap: space["10"] },
});

/** The section's tabs, in order: how it stands first. */
export const setupTabs = ["status", "history", "releases", "settings"] as const;
export type SetupTab = (typeof setupTabs)[number];

const tabWords: Record<SetupTab, string> = {
  status: "Status",
  history: "History",
  releases: "Releases",
  settings: "Settings",
};

/** Its last deploy, in a few words. */
const deployFact = (deploy: NonNullable<ClientSetup["deploy"]>): string =>
  `${deploy.releaseId}: ${deployWords[deploy.status]}${deploy.error === null ? "" : ` (${deploy.error})`}`;

/** That a change reaches it with its next deploy, while one waits: a fact for a group's facts. */
const liveFact = (setup: ClientSetup): Fact[] =>
  setup.configPending
    ? [{ label: "Live", value: "With the next deploy", attention: true }]
    : [];

// ---- Releases -----------------------------------------------------------

/** The states "Where it is" names on an organization's Setup. */
const wherePlaces: ReadonlySet<ClientProgress["state"]> = new Set([
  "deploying",
  "waiting",
  "window",
  "set_aside",
]);

/**
 * The release it should run, marked while it waits for the admin to be
 * updated: "Where it is" says so.
 */
const shouldRunFact = ({ target, targetWaitsForAdmin }: ClientSetup): Fact => ({
  label: "Target release",
  value: target ?? "No release on this channel yet",
  attention: target === null || targetWaitsForAdmin,
});

/**
 * What it runs now: nothing while it's taken back; while a deploy is
 * checked, the release before, which it still serves.
 */
const runsNowWords = (
  setup: ClientSetup,
  runs: string | null,
  returning: boolean
): string => {
  if (returning) {
    return "Nothing running yet: organization is being restored";
  }
  return setup.deploy?.status === "deploying"
    ? (setup.movingFrom ?? runs ?? "–")
    : (runs ?? "–");
};

/** Where it gets its releases: its channel and pin, what it runs and should, and changing either. */
const WhereReleases = ({
  clientId,
  setup,
  imported,
  refresh,
}: {
  clientId: string;
  setup: ClientSetup;
  imported: readonly { id: string; notes: string }[];
  refresh: Refresh;
}) => {
  const { provisioning, deploy } = setup;
  const { client, state } = provisioning;
  const runs = releaseOf(setup);
  const pinned = client?.pinnedReleaseId ?? null;
  // Taken back, it runs nothing until its release is up again, and its
  // last deploy is from before.
  const returning = state.setup === "returning";
  return (
    <Group
      description="A pinned organization stays on that release and skips channel promotions."
      id="where"
      title="Release channel and pin"
    >
      <Facts
        rows={[
          {
            label: "Channel",
            value: client === null ? "–" : channelWords[client.channel],
          },
          {
            label: "Release",
            value:
              pinned === null
                ? "Follows channel"
                : `Pinned to ${pinned} (skips channel promotions)`,
            attention: pinned !== null,
          },
          {
            label: "Running now",
            value: runsNowWords(setup, runs, returning),
          },
          shouldRunFact(setup),
          // Only while it says more than the facts around it: a failure is
          // the last deploy's, a pin the release's.
          ...(setup.standing === null || !wherePlaces.has(setup.standing.state)
            ? []
            : [
                {
                  label: "Rollout status",
                  value: clientWords(setup.standing, setup.readAt),
                  attention: setup.standing.state === "set_aside",
                },
              ]),
          ...(returning
            ? []
            : [
                {
                  label: "Last deploy",
                  value: deploy === null ? "None yet" : deployFact(deploy),
                  attention: deploy?.status === "failed",
                },
              ]),
        ]}
      />
      {client === null ? null : (
        <ChannelChange
          channel={client.channel}
          clientId={clientId}
          pinned={pinned}
          refresh={refresh}
        />
      )}
      {/* Only a live company is pinned: one being set up gets the release it was added with. */}
      {state.live ? (
        <PinRelease
          channel={client.channel}
          clientId={clientId}
          pinned={pinned}
          refresh={refresh}
          releases={imported}
        />
      ) : null}
    </Group>
  );
};

/** The newest releases, each a row to its own page, the one it runs and the one it is pinned to marked. */
const RecentReleases = ({ setup }: { setup: ClientSetup }) => {
  const { releases, provisioning } = setup;
  const runs = releaseOf(setup);
  const pinned = provisioning.client?.pinnedReleaseId ?? null;
  return (
    <Group
      actions={
        <Button asChild size="xs" variant="ghost">
          <Link to="/platform/releases">All releases</Link>
        </Button>
      }
      description={
        setup.moreReleases
          ? `Showing the latest ${releases.length} releases. View older ones under All releases.`
          : undefined
      }
      id="recent"
      title="Recent releases"
    >
      {releases.length === 0 ? (
        <Quiet>No releases imported yet.</Quiet>
      ) : (
        <ItemGroup aria-labelledby="recent" separated>
          {releases.map((release) => (
            <Item asChild key={release.id}>
              <Link
                params={{ releaseId: release.id }}
                to="/platform/releases/$releaseId"
              >
                <ItemContent>
                  <ItemTitle>{release.id}</ItemTitle>
                  <ItemDescription>
                    {release.notes === ""
                      ? dayOf(release.builtAt)
                      : `${dayOf(release.builtAt)} · ${release.notes}`}
                  </ItemDescription>
                </ItemContent>
                {release.id === runs || release.id === pinned ? (
                  <ItemActions>
                    {release.id === runs ? (
                      <Badge variant="success">Running</Badge>
                    ) : null}
                    {release.id === pinned ? (
                      <Badge variant="outline">Pinned</Badge>
                    ) : null}
                  </ItemActions>
                ) : null}
              </Link>
            </Item>
          ))}
        </ItemGroup>
      )}
    </Group>
  );
};

// ---- Settings -----------------------------------------------------------

/** Who set client's sealed secret `name` and when, as a fact; null while it isn't set. */
const sealedFact = (
  setup: ClientSetup,
  name: SealedSecretName,
  label: string
): Fact | null => {
  const secret = setup.sealedSecrets.find((each) => each.name === name);
  return secret === undefined
    ? null
    : { label, value: `Set on ${dayOf(secret.setAt)} by ${secret.setBy}` };
};

/**
 * A setting staff change now and then (how its people sign in, a chat app
 * of its own, which most companies never have): what of it is set, and
 * setting it, folded under "Set up" or "Change", so the tab reads as facts
 * first. What staff typed stays while it is folded, between refreshes.
 */
const FoldedChange = ({
  id,
  title,
  none,
  facts,
  children,
}: {
  id: string;
  title: string;
  /** Nothing of it set yet: what the group says instead of its facts. */
  none: string | null;
  facts: readonly Fact[];
  children: ReactNode;
}) => (
  <Collapsible>
    <Group
      actions={
        <CollapsibleTrigger asChild>
          <Button size="xs" variant="outline">
            {none === null ? "Change" : "Set up"}
          </Button>
        </CollapsibleTrigger>
      }
      id={id}
      title={title}
    >
      {none === null ? <Facts rows={facts} /> : <Quiet>{none}</Quiet>}
      <CollapsibleContent asChild>
        <div {...stylex.props(styles.parts)}>{children}</div>
      </CollapsibleContent>
    </Group>
  </Collapsible>
);

/**
 * The link its IT admin approves Grasp's four apps at Microsoft with, in
 * its own tenant, on the auth host of the stage it is served in
 * (apps/router/src/microsoft-approval.ts): what it lacks, while the link
 * can't be made. Nothing for an on-prem install, which signs in with its
 * own apps, never Grasp's; so no link while where it is hosted can't be
 * read.
 */
const MicrosoftApproval = ({
  setup,
  hosting,
}: {
  setup: ClientSetup;
  hosting: Part<ClientHostingView | null>;
}) => {
  if (hosting.status === "rejected") {
    return <UnreadSection id="microsoft-approval" title="Microsoft approval" />;
  }
  if (hosting.value?.hosting.hosting === "on_prem") {
    return null;
  }
  const { hostname } = setup.provisioning;
  const tenantId = setup.signIn?.entraTenantId;
  const link =
    hostname === null || tenantId === undefined
      ? null
      : microsoftApprovalLink(stageOfHost(hostname), tenantId);
  return (
    <Group
      actions={
        link === null ? null : (
          <CopyButton size="xs" value={link} variant="outline">
            Copy link
          </CopyButton>
        )
      }
      description="Send this link to the organization's IT admin before the onboarding. It leads them through approving Grasp's four Microsoft apps, without a Grasp account."
      id="microsoft-approval"
      title="Microsoft approval"
    >
      {link === null ? (
        <Quiet>
          {tenantId === undefined
            ? "No Microsoft Entra tenant ID yet. If this organization uses Microsoft, add it under Sign-in to get the link."
            : "Configure a domain for this organization first to get the link."}
        </Quiet>
      ) : (
        <Facts
          rows={[
            { label: "Entra tenant ID", value: tenantId, mono: true },
            { label: "Link", value: link, mono: true },
          ]}
        />
      )}
    </Group>
  );
};

/**
 * The client's own Teams bot: its app id, tenant and secret's expiry, and
 * whether its secret is set; setting each, and its app package for its IT.
 */
const TeamsBot = ({
  clientId,
  setup,
  refresh,
}: {
  clientId: string;
  setup: ClientSetup;
  refresh: Refresh;
}) => {
  const bot = setup.teamsBot;
  const secret = sealedFact(setup, "TEAMS_BOT_SECRET", "Secret");
  return (
    <FoldedChange
      facts={[
        ...(bot === null
          ? []
          : [
              { label: "App ID", value: bot.appId, mono: true },
              { label: "Tenant ID", value: bot.tenantId, mono: true },
              {
                label: "Secret expires",
                value: formatDate(bot.secretExpiresOn),
              },
            ]),
        secret ?? { label: "Secret", value: "Not set", attention: true },
        ...liveFact(setup),
      ]}
      id="teams"
      none={bot === null && secret === null ? "No Teams bot configured." : null}
      title="Teams bot"
    >
      {bot === null ? null : <TeamsPackageDownload clientId={clientId} />}
      <TeamsBotChange bot={bot} clientId={clientId} refresh={refresh} />
      <SealedSecretChange
        clientId={clientId}
        description="Client secret from the bot app registration in this organization's Entra tenant. Sealed on save and never shown again. Connect receives it on the next deploy."
        label="Client secret"
        name="TEAMS_BOT_SECRET"
        refresh={refresh}
        set={secret !== null}
      />
    </FoldedChange>
  );
};

/**
 * The client's own Slack app: whether its bot token and signing secret
 * are set; the manifest to create it from, and setting them.
 */
const SlackApp = ({
  clientId,
  clientName,
  setup,
  refresh,
}: {
  clientId: string;
  clientName: string;
  setup: ClientSetup;
  refresh: Refresh;
}) => {
  const { hostname } = setup.provisioning;
  const token = sealedFact(setup, "SLACK_BOT_TOKEN", "Bot token");
  const signing = sealedFact(setup, "SLACK_SIGNING_SECRET", "Signing secret");
  const set = [token, signing].filter((fact) => fact !== null);
  return (
    <FoldedChange
      facts={[...set, ...liveFact(setup)]}
      id="slack"
      none={set.length === 0 ? "No bot token or signing secret set." : null}
      title="Slack app"
    >
      {hostname === null ? (
        <Quiet>
          Configure a domain for this organization first so Slack can send
          events to it.
        </Quiet>
      ) : (
        <>
          <Facts
            rows={[
              {
                label: "Request URL",
                value: slackRequestUrl(hostname),
                mono: true,
              },
            ]}
          />
          <Actions>
            <CopyButton
              size="sm"
              value={() =>
                JSON.stringify(slackAppManifest(hostname, clientName), null, 2)
              }
              variant="outline"
            >
              Copy app manifest
            </CopyButton>
            <Text as="span" color="muted" size="sm">
              Create a Slack app from this manifest in the organization&apos;s
              workspace, install it, then enter the bot token and signing secret
              below.
            </Text>
          </Actions>
        </>
      )}
      <SealedSecretChange
        clientId={clientId}
        description="Bot User OAuth Token (xoxb-) from OAuth & Permissions after installing the app. Sealed on save and never shown again. Connect receives it on the next deploy."
        label="Bot token"
        name="SLACK_BOT_TOKEN"
        refresh={refresh}
        set={token !== null}
      />
      <SealedSecretChange
        clientId={clientId}
        description="Signing Secret from Basic Information in the Slack app settings. Sealed on save and never shown again. Core receives it on the next deploy."
        label="Signing secret"
        name="SLACK_SIGNING_SECRET"
        refresh={refresh}
        set={signing !== null}
      />
    </FoldedChange>
  );
};

/**
 * Where its Grasp is hosted: for a company being set up, or one placed
 * already. When it couldn't be read, whether it is placed can't be told
 * either, so the part shows for every company and says so.
 */
const HostingPart = ({
  hosting,
  settingUp,
}: {
  hosting: Part<ClientHostingView | null>;
  settingUp: boolean;
}) => {
  if (hosting.status === "rejected") {
    return <UnreadSection id="hosting" title="Hosting" />;
  }
  const view = hosting.value;
  return view !== null && (placedOf(view) || settingUp) ? (
    <Group id="hosting" title="Hosting">
      <ClientHosting view={view} />
    </Group>
  ) : null;
};

const counted = new Intl.NumberFormat("en");

/** Its mail, as the gateway keeps it: what it sent today against its limit, and whether it is stopped. */
const MailPart = ({
  clientId,
  mail,
  refresh,
}: {
  clientId: string;
  mail: Part<MailLimits | null>;
  refresh: Refresh;
}) => {
  if (mail.status === "rejected") {
    return <UnreadSection id="mail" title="Mail" />;
  }
  const limits = mail.value;
  return limits === null ? null : (
    <Group
      description="Sent through Grasp's mail service."
      id="mail"
      title="Mail"
    >
      <Facts
        rows={[
          {
            label: "Sent today",
            value: `${counted.format(limits.sentToday)} of ${counted.format(limits.cap)}`,
            attention: limits.sentToday >= limits.cap,
          },
          {
            label: "Status",
            value: limits.stopped ? "Stopped" : "Sending",
            attention: limits.stopped,
          },
        ]}
      />
      <MailChange clientId={clientId} mail={limits} refresh={refresh} />
    </Group>
  );
};

const Settings = ({
  clientId,
  setup,
  mail,
  hosting,
  refresh,
}: {
  clientId: string;
  setup: ClientSetup;
  mail: Part<MailLimits | null>;
  hosting: Part<ClientHostingView | null>;
  refresh: Refresh;
}) => {
  const { signIn, account } = setup;
  const { client } = setup.provisioning;
  const waiting = secretsWaiting(account);
  const signInFacts: Fact[] = [
    {
      label: "Last changed",
      value:
        account?.configChangedAt === null ||
        account?.configChangedAt === undefined
          ? "Not changed since setup"
          : dayOf(account.configChangedAt),
    },
    ...liveFact(setup),
  ];
  const apply =
    client === null ? null : (
      <Group id="apply" title="Apply settings">
        <ApplySettings
          active={setup.provisioning.state.live}
          clientId={clientId}
          configPending={setup.configPending}
          pinned={client.pinnedReleaseId}
          refresh={refresh}
        />
      </Group>
    );
  // A change that waits for a deploy is the tab's one thing to do: first.
  const applyFirst = setup.configPending;
  return (
    <div {...stylex.props(styles.parts)}>
      {applyFirst ? apply : null}
      {client === null ? (
        <Group id="sign-in" title="Sign-in">
          {signIn === null ? (
            <Quiet>Not configured yet.</Quiet>
          ) : (
            <Facts rows={signInFacts} />
          )}
        </Group>
      ) : (
        <FoldedChange
          facts={signInFacts}
          id="sign-in"
          none={signIn === null ? "Not configured yet." : null}
          title="Sign-in"
        >
          <SignInChange clientId={clientId} refresh={refresh} signIn={signIn} />
        </FoldedChange>
      )}
      <MicrosoftApproval hosting={hosting} setup={setup} />
      {applyFirst ? null : apply}
      <Group
        description="Rotated secrets take effect on the next deploy. Previous secrets keep working briefly during the rollout."
        id="secrets"
        title="Secrets"
      >
        {account === null ? (
          <Quiet>Created when this organization is provisioned.</Quiet>
        ) : (
          <>
            <Facts
              rows={[
                { label: "Generation", value: String(account.generation) },
                {
                  label: "Last rotated",
                  value:
                    account.rotatedAt === null
                      ? "Never"
                      : dayOf(account.rotatedAt),
                },
                {
                  label: "Live",
                  value: waiting ? "With the next deploy" : "Yes",
                  attention: waiting,
                },
              ]}
            />
            <RotateSecrets clientId={clientId} refresh={refresh} />
          </>
        )}
      </Group>
      {client === null ? null : (
        <MailPart clientId={clientId} mail={mail} refresh={refresh} />
      )}
      {client === null ? null : (
        <>
          <TeamsBot clientId={clientId} refresh={refresh} setup={setup} />
          <SlackApp
            clientId={clientId}
            clientName={client.name}
            refresh={refresh}
            setup={setup}
          />
        </>
      )}
      <HostingPart
        hosting={hosting}
        settingUp={setup.provisioning.state.setup !== null}
      />
    </div>
  );
};

// ---- Following it ---------------------------------------------------------

/** What a Setup holds stays as it was first given. */
const keep = <T,>(held: T): T => held;

/** One tab: a link to the Setup with its search, as each tab has its own address. */
const TabLink = ({
  clientId,
  tab,
  current,
}: {
  clientId: string;
  tab: SetupTab;
  current: boolean;
}) => (
  <TabsLink asChild current={current}>
    <Link
      params={{ clientId }}
      search={tab === "status" ? {} : { tab }}
      to="/organizations/$clientId/setup"
    >
      {tabWords[tab]}
    </Link>
  </TabsLink>
);

/**
 * The company's own Grasp, tab by tab: how it stands, its history, its
 * releases and its settings, from what the admin recorded, so it shows
 * whether or not its core answers, and read again, its own route alone
 * (`useRefreshSetup`), whenever the admin says something of it or of the
 * platform changed (`useLive`). Each part its loader read on its own: one
 * that couldn't be read says so in its place.
 */
export const OrgSetup = ({
  clientId,
  setup: setupPart,
  tab,
  aiStatus,
  progress,
  mail,
  hosting,
}: {
  clientId: string;
  setup: Part<ClientSetup>;
  tab: SetupTab;
  /** Its mail as the gateway keeps it; null when there's no such client. */
  mail: Part<MailLimits | null>;
  /** Its AI as its core reports it, read live and not awaited; null when unknown. */
  aiStatus: Promise<AiStatusReport | null>;
  hosting: Part<ClientHostingView | null>;
  /** Its setting up, line by line; null when there's no such client. */
  progress: Part<ProvisioningProgress | null>;
}) => {
  // Its AI as first read, never replaced: the Setup reads itself again
  // without asking its core again each time (the route's loader).
  const [ai] = useReducer(keep, aiStatus);
  const refresh = useRefreshSetup();
  const setup = partValue(setupPart);
  const live = useLive(
    (topic) => topic === `org:${clientId}` || topic === "platform",
    refresh
  );
  return (
    <div {...stylex.props(styles.page)}>
      {live ? null : <NotLive read={refresh} />}
      <TabsNav aria-label="Setup sections" variant="line">
        {setupTabs.map((each) => (
          <TabLink
            clientId={clientId}
            current={each === tab}
            key={each}
            tab={each}
          />
        ))}
      </TabsNav>
      {setup === undefined ? <UnreadPart /> : null}
      {setup !== undefined && tab === "status" ? (
        <Status
          aiStatus={ai}
          clientId={clientId}
          needs={setupNeedsOf(setup)}
          progress={progress}
          setup={setup}
        />
      ) : null}
      {setup !== undefined && tab === "history" ? (
        <History setup={setup} />
      ) : null}
      {setup !== undefined && tab === "releases" ? (
        <div {...stylex.props(styles.parts)}>
          <WhereReleases
            clientId={clientId}
            imported={setup.pinChoices}
            refresh={refresh}
            setup={setup}
          />
          {setup.provisioning.state.live ? (
            <WhenItTakesReleases
              clientId={clientId}
              refresh={refresh}
              runs={releaseOf(setup)}
              setup={setup}
            />
          ) : null}
          <RecentReleases setup={setup} />
        </div>
      ) : null}
      {setup !== undefined && tab === "settings" ? (
        <Settings
          clientId={clientId}
          hosting={hosting}
          mail={mail}
          refresh={refresh}
          setup={setup}
        />
      ) : null}
    </div>
  );
};
