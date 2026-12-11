import type { AppOverview, AppReach } from "@grasp-os/shared/apps";
import type { Opportunity } from "@grasp-os/shared/opportunities";
import { canBuild } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import { Badge } from "@grasp-os/ui/components/badge";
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
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@grasp-os/ui/components/tabs";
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
import { colors, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link, useRouter } from "@tanstack/react-router";
import { useState } from "react";

import { changeThenRefresh } from "../change-then-refresh.ts";
import { CalmPage } from "../frame/calm-page.tsx";
import { MakeStart } from "../make/make-start.tsx";
import { useCoreAction } from "../use-core-action.ts";
import { ProcessTile } from "../workflows/business-process.tsx";
import { AppCard, AppCardGrid, NewAppCard } from "./app-card/app-card.tsx";
import type { AppCardAction } from "./app-card/app-card.tsx";
import { buildsApp } from "./app-role.ts";
import { ArchiveDialog, statusOf } from "./app-status.tsx";
import type { Transition } from "./app-status.tsx";

// The Apps page: every App the person can open, newest first, in three
// tabs by how they reach it (`AppOverview.reach`): their own, shared with them,
// and the company's. Each is an App card (app-card/), an editorial gallery
// print three to a row on a desktop: its window on a stage of its own
// ground (kept by the App's ID), then its serif name, what it is for, where
// it stands as a pill and the process it serves; the card opens the App
// (/apps/$app), and its "…" opens it, opens it full page, leads to its
// settings and, for its builders, archives or restores it. The tabs and a
// search over the names share one baseline under the title, clear of the
// chat's toggle at the pane's top end: nothing stands at the header's end.
// For who builds, New app is the gallery's quiet first card (not among the
// Apps shared with them, nor while searching), which opens New app
// (`/apps/new`): the App's workspace with the chat that makes it beside.

const styles = stylex.create({
  // The tabs, with the search at the row's end, on one hairline across the
  // row: the tabs' own, drawn in the same pixel.
  bar: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "flex-end",
    justifyContent: "space-between",
    columnGap: space[4],
    boxShadow: `inset 0 calc(-1 * ${size.hairline}) 0 ${colors.border}`,
  },
  // The room between the bar and the cards: with the tab panel's own 16px,
  // the page gap (24px), as the Apps page's skeleton lays it.
  barRoom: { marginBlockEnd: space[2] },
  // The slim search stands on the baseline beside the tabs' words.
  search: { width: "100%", maxWidth: "15rem", marginBlockEnd: space[2] },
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
  const pill = {
    live: (
      <Badge size="sm" variant="success">
        {t({ message: "Published", context: "an App's status" })}
      </Badge>
    ),
    draft: (
      <Badge size="sm">
        {t({ message: "Draft", context: "an App's status" })}
      </Badge>
    ),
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
        draft={status === "draft"}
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
        asked === "" ? (
          <Empty>
            <EmptyHeader>
              <EmptyMedia illustration="nothing" />
              <EmptyDescription>{none[reach]}</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <Empty>
            <EmptyHeader>
              <EmptyMedia illustration="search" />
              <EmptyDescription>
                <Trans>No App is called “{asked}”</Trans>
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        )
      }
    >
      {apps.map((overview) => (
        <OneApp key={overview.app.id} overview={overview} />
      ))}
    </AppCardGrid>
  );
};

/**
 * The Apps page's body: `listed`, as core lists them for `viewer`; New app
 * for who builds.
 */
const NO_FINDINGS: readonly Opportunity[] = [];

export const AppsOverview = ({
  listed,
  viewer,
  findings = NO_FINDINGS,
}: {
  listed: readonly AppOverview[];
  viewer: Viewer;
  findings?: readonly Opportunity[];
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
          <Trans>Tools your company built with Grasp, ready to open.</Trans>
        }
        title={<Trans>Apps</Trans>}
      />
      {apps.length === 0 && builds ? (
        <MakeStart findings={findings} kind="app" />
      ) : null}
      {apps.length === 0 && !builds ? (
        <Empty size="lg">
          <EmptyHeader>
            <EmptyMedia illustration="nothing" />
            <EmptyTitle>{t`No Apps yet`}</EmptyTitle>
            <EmptyDescription>
              <Trans>Apps shared with you or your company show here.</Trans>
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : null}
      {apps.length === 0 ? null : (
        <Tabs
          onValueChange={(value) => {
            const chosen = REACHES.find((reach) => reach === value);
            if (chosen !== undefined) {
              setTab(chosen);
            }
          }}
          value={tab}
        >
          <div {...stylex.props(styles.bar, styles.barRoom)}>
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
