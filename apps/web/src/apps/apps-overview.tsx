import type { AppOverview, AppReach } from "@grasp-os/shared/apps";
import { canBuild } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@grasp-os/ui/components/empty";
import { IconTile } from "@grasp-os/ui/components/icon-tile";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@grasp-os/ui/components/input-group";
import { PageHeader } from "@grasp-os/ui/components/page-header";
import { toast } from "@grasp-os/ui/components/toast";
import {
  AppWindowIcon,
  ArchiveIcon,
  Icon,
  Maximize2Icon,
  SearchIcon,
  SettingsIcon,
  UndoIcon,
} from "@grasp-os/ui/lib/icons";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link, useRouter } from "@tanstack/react-router";
import { useState } from "react";

import { changeThenRefresh } from "../change-then-refresh.ts";
import { FirstRun, FirstRunTask } from "../first-run.tsx";
import { CalmPage } from "../frame/calm-page.tsx";
import { PillTabs } from "../frame/pill-tabs.tsx";
import { useCoreAction } from "../use-core-action.ts";
import { ProcessTile } from "../workflows/business-process.tsx";
import { AppCard, AppCardGrid, NewAppCard } from "./app-card/app-card.tsx";
import type { AppCardAction } from "./app-card/app-card.tsx";
import { appCardGroundOf } from "./app-card/ground.tsx";
import { buildsApp } from "./app-role.ts";
import { ArchiveDialog, statusOf } from "./app-status.tsx";
import type { Transition } from "./app-status.tsx";

// The Apps page: every App the person can open, newest first, in three
// tabs by how they reach it (`AppOverview.reach`): their own, shared with them,
// and the company's. Each is an App card (app-card/), an editorial gallery
// print up to four to a row on a desktop: its window on a stage of its own
// ground (kept by the App's ID), then its serif name, what it is for and
// where it stands as a pill; the card opens the App
// (/apps/$app), and its "…" opens it, opens it full page, leads to its
// settings and, for its builders, archives or restores it. The tabs and a
// search over the names share one baseline under the title, clear of the
// chat's toggle at the pane's top end: nothing stands at the header's end.
// For who builds, New app is the gallery's quiet first card (not among the
// Apps shared with them, nor while searching). It opens the New app workspace.

// The width under which the tabs and the search stack, measured on the page's
// own column, as Damsko's PageHeaderToolbar stacks its start and its end.
const BAR_NARROW = "@container (width < 40rem)";

const styles = stylex.create({
  exampleMark: { display: "block", width: "100%", height: "100%" },
  // The tabs, on their own hairline, with the search at the row's end; on a
  // narrow page the search under them, a toolbar's gap apart.
  bar: {
    display: "flex",
    flexDirection: { default: "row", [BAR_NARROW]: "column" },
    flexWrap: "wrap",
    alignItems: { default: "flex-end", [BAR_NARROW]: "flex-start" },
    justifyContent: "space-between",
    columnGap: space[4],
    rowGap: space[3],
  },
  // The grid row spans the page column, so the bar measures that width.
  // With the tab panel's own 16px, the margin below the bar gives us
  // the page gap (24px), as the Apps page's skeleton lays it.
  barRoom: { containerType: "inline-size", marginBlockEnd: space[2] },
  // The slim search stands on the baseline beside the tabs' words; on a
  // narrow page it spans the column, its edges the cards'.
  search: {
    width: "100%",
    maxWidth: { default: "15rem", [BAR_NARROW]: "none" },
  },
});

/** Who looks at the Apps: what they may make and change follows from it. */
export type Viewer = Pick<Identity, "role" | "userId">;

/** One App: its card. */
const OneApp = ({
  overview: { app, contents, picture },
}: {
  overview: AppOverview;
}) => {
  const { t } = useLingui();
  const router = useRouter();
  const { busy, run } = useCoreAction();
  const [archiving, setArchiving] = useState(false);
  const { name } = app;
  const status = statusOf(app);
  const { tone, finish } = appCardGroundOf(app.id);
  const pill = {
    live: (
      <Badge size="sm" variant="success">
        {t({ message: "Published", context: "an App's status" })}
      </Badge>
    ),
    draft: <Badge size="sm">{t`Draft`}</Badge>,
    archived: (
      <Badge size="sm" variant="secondary">
        {t({ message: "Archived", context: "an App put away" })}
      </Badge>
    ),
  };
  // Archives or restores it, then reads the Apps again; why not, in a toast.
  const move = (transition: Transition): void => {
    void run(
      async (session) => {
        await changeThenRefresh(
          async () => await session.apps[transition](app.id),
          async () => {
            await router.invalidate({ sync: true });
          }
        );
      },
      (reason) => {
        toast.error(reason);
      }
    );
  };
  // Only a live App with a page has one to run in its window.
  const runs = status === "live" && contents.pages;
  const full = `/apps/${app.id}/full`;
  const putAway: AppCardAction = app.archived
    ? {
        label: t`Restore`,
        icon: UndoIcon,
        disabled: busy,
        onSelect: () => {
          move("restore");
        },
      }
    : {
        label: t`Archive`,
        icon: ArchiveIcon,
        disabled: busy,
        onSelect: () => {
          setArchiving(true);
        },
      };
  const actions: AppCardAction[] = [
    {
      label: t`Open`,
      icon: AppWindowIcon,
      render: <Link params={{ app: app.id }} to="/apps/$app" />,
    },
    // Outside the shell: a document of its own.
    ...(runs
      ? [{ label: t`Open full page`, icon: Maximize2Icon, href: full }]
      : []),
    {
      label: t`Settings`,
      icon: SettingsIcon,
      // A link, so it also opens in a new tab.
      render: <Link params={{ app: app.id }} to="/apps/$app/settings" />,
    },
    ...(buildsApp(app) ? [putAway] : []),
  ];
  return (
    <>
      <AppCard
        actions={actions}
        app={app.id}
        description={app.description}
        finish={finish}
        status={pill[status]}
        mark={
          app.process === null ? (
            <IconTile icon={AppWindowIcon} size="sm" />
          ) : (
            <ProcessTile process={app.process} />
          )
        }
        picture={picture}
        title={name}
        tone={tone}
      />
      <ArchiveDialog
        name={name}
        onArchive={() => {
          setArchiving(false);
          move("archive");
        }}
        onOpenChange={setArchiving}
        open={archiving}
      />
    </>
  );
};

/** The Apps, the newest first. */
const newestFirst = (apps: readonly AppOverview[]): AppOverview[] =>
  apps.toSorted((one, other) =>
    other.app.createdAt.localeCompare(one.app.createdAt)
  );

/** The tabs, in order: the first with Apps in it is shown first. */
const REACHES: readonly AppReach[] = ["mine", "shared", "company"];

/** One tab's Apps, or why it has none. */
const AppsTab = ({
  apps,
  asked,
  builds,
  reach,
}: {
  apps: readonly AppOverview[];
  asked: string;
  builds: boolean;
  reach: AppReach;
}) => {
  const { t } = useLingui();
  const none = {
    mine: t`Apps you build or answer for stand here.`,
    shared: t`No one has shared an App with you yet.`,
    company: t`Your company has no other Apps yet.`,
  };
  // A new App is the person's own: not offered among those shared with them, nor while searching.
  const offers = builds && asked === "" && reach !== "shared";
  return (
    <AppCardGrid
      lead={
        offers ? (
          <NewAppCard
            line={t`Describe it and Grasp builds it.`}
            title={t`New app`}
          />
        ) : undefined
      }
      empty={
        <Empty>
          <EmptyHeader>
            <EmptyMedia illustration={asked === "" ? "nothing" : "search"} />
            <EmptyDescription>
              {asked === "" ? (
                none[reach]
              ) : (
                <Trans>No App is called “{asked}”</Trans>
              )}
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      }
    >
      {apps.map((overview) => (
        <OneApp key={overview.app.id} overview={overview} />
      ))}
    </AppCardGrid>
  );
};

// The workspace accepts a chat ID only. It offers these same examples as
// editable drafts once the person opens it.
const FirstApp = () => {
  const { t } = useLingui();
  const examples = [
    {
      mark: "invoice",
      label: t`Track invoice approvals`,
      detail: t`See who needs to approve each invoice.`,
    },
    {
      mark: "quote",
      label: t`Track open quotes`,
      detail: t`See which clients need a follow-up.`,
    },
    {
      mark: "checklist",
      label: t`Onboard new hires`,
      detail: t`Give each new hire a checklist for their first week.`,
    },
  ] as const;
  return (
    <CalmPage>
      <FirstRun
        tasks
        title={t`Build your first App`}
        description={t`Describe your App in chat to get a plan you can review.`}
        items={["report", "bell", "calendar", "mail"]}
        primary={
          <Button asChild size="lg" shape="pill">
            <Link to="/apps/new">
              {t`New app`}
              <span
                {...stylex.props(visuallyHidden)}
              >{t`Describe it and Grasp builds it.`}</span>
            </Link>
          </Button>
        }
      >
        {examples.map(({ mark, label, detail }) => (
          <li key={mark}>
            <FirstRunTask
              to="/apps/new"
              mark={
                <img
                  alt=""
                  aria-hidden="true"
                  src={`/first-run/${mark}.webp`}
                  width={256}
                  height={256}
                  {...stylex.props(styles.exampleMark)}
                />
              }
              label={label}
              detail={detail}
            />
          </li>
        ))}
      </FirstRun>
    </CalmPage>
  );
};

/**
 * The Apps page's body: `listed`, as core lists them for `viewer`; New app
 * for who builds.
 */
export const AppsOverview = ({
  listed,
  viewer,
}: {
  listed: readonly AppOverview[];
  viewer: Viewer;
}) => {
  const { t } = useLingui();
  const [query, setQuery] = useState("");
  const builds = canBuild(viewer.role);
  const apps = newestFirst(listed);
  const reached = (reach: AppReach) =>
    apps.filter((overview) => overview.reach === reach);
  const [tab, setTab] = useState<AppReach>(
    () => REACHES.find((reach) => reached(reach).length > 0) ?? "mine"
  );
  if (apps.length === 0 && builds) {
    return <FirstApp />;
  }
  const asked = query.trim();
  const needle = asked.toLocaleLowerCase();
  const found = (reach: AppReach) =>
    reached(reach).filter(
      ({ app }) =>
        needle === "" || app.name.toLocaleLowerCase().includes(needle)
    );
  const tabName = {
    mine: t`My apps`,
    shared: t`Shared apps`,
    company: t`Company apps`,
  };
  return (
    <CalmPage>
      {/* Nothing at the header's end: New app is the gallery's first card. */}
      <PageHeader
        description={
          apps.length === 0 ? undefined : (
            <Trans>Tools your company built with Grasp, ready to open.</Trans>
          )
        }
        title={<Trans>Apps</Trans>}
      />
      {apps.length === 0 ? (
        <Empty size="lg">
          <EmptyHeader>
            <EmptyMedia illustration="nothing" />
            <EmptyTitle>{t`No Apps yet`}</EmptyTitle>
          </EmptyHeader>
        </Empty>
      ) : (
        <PillTabs
          label={t`Apps`}
          onChange={setTab}
          tabs={REACHES.map((reach) => ({
            value: reach,
            label: tabName[reach],
          }))}
          trailing={
            <InputGroup size="sm" style={styles.search}>
              <InputGroupAddon>
                <Icon icon={SearchIcon} />
              </InputGroupAddon>
              <InputGroupInput
                aria-label={t`Search the Apps`}
                onValueChange={(value: string) => {
                  setQuery(value);
                }}
                placeholder={t`Search`}
                value={query}
              />
            </InputGroup>
          }
          value={tab}
        >
          <div {...stylex.props(styles.barRoom)}>
            <div {...stylex.props(styles.bar)}>
              <TabsList aria-label={t`Apps`} variant="line">
                {REACHES.map((reach) => (
                  <TabsTrigger key={reach} value={reach}>
                    {tabName[reach]}
                  </TabsTrigger>
                ))}
              </TabsList>
              <InputGroup size="sm" style={styles.search}>
                <InputGroupAddon>
                  <Icon icon={SearchIcon} />
                </InputGroupAddon>
                <InputGroupInput
                  aria-label={t`Search the Apps`}
                  onValueChange={(value: string) => {
                    setQuery(value);
                  }}
                  placeholder={t`Search`}
                  value={query}
                />
              </InputGroup>
            </div>
          </div>
          {REACHES.map((reach) => (
            <TabsContent key={reach} value={reach}>
              <AppsTab
                apps={found(reach)}
                asked={asked}
                builds={builds}
                reach={reach}
              />
            </TabsContent>
          ))}
        </Tabs>
      )}
    </CalmPage>
  );
};
