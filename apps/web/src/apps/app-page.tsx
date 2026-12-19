import type { ViewedApp } from "@grasp-os/shared/apps";
import type { Identity } from "@grasp-os/shared/rpc";
import { Button } from "@grasp-os/ui/components/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@grasp-os/ui/components/empty";
import {
  AppWindowIcon,
  ArchiveIcon,
  Icon,
  Maximize2Icon,
  RefreshCwIcon,
  SettingsIcon,
} from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link, useRouter } from "@tanstack/react-router";
import { useRef, useState } from "react";

import { useChatPage } from "../chat/global-chat.tsx";
import type { LinkedCrumb } from "../frame/crumb.tsx";
import { ItemBar, ItemShell } from "../frame/item-shell.tsx";
import { pageHref, useAppAddress } from "../pages/app-address.ts";
import { FrameStatusLine } from "../pages/frame-status.tsx";
import type { FrameStatus } from "../pages/frame-status.tsx";
import { dropFrame, PageFrame } from "../pages/page-frame.tsx";
import type { FrameGuard } from "../pages/page-frame.tsx";
import type {
  AppWorkspace,
  ReadOnlyShown,
  WorkspaceEnv,
  WorkspaceView,
} from "./app-workspace.tsx";
import type { AppSettingsSection } from "./settings-sections.ts";
import { UnboundResourcesBanner } from "./unbound-resources-banner.tsx";
import { OpensOn } from "./workspace-search.ts";

// An App at its address (/apps/$app): its workspace for who builds it
// (app-workspace.tsx); for anyone else the live App, its current version,
// with nothing that builds it: the whole canvas under the one bar every
// App has (frame/item-shell.tsx), edge to edge as the workspace draws it
// (preview-canvas.tsx), the bar naming it and saying what its frame is
// doing. At its end, as plain icons, Reload, the open page at full size
// and its settings, for everyone who opens it, each section as they may
// see it (app-settings.tsx): someone who uses an App needs no toolbar in
// the bar's middle, as one who builds it does for its preview. An archived App opens nothing for them, as
// nobody uses one until it is restored.

const styles = stylex.create({
  // The App under its bar: the whole canvas, nothing round it.
  canvas: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minHeight: 0,
    minWidth: 0,
  },
  strip: { flexShrink: 0 },
  place: {
    display: "flex",
    flexGrow: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: space[6],
  },
});

/** While a page is open, Reload and the page at full size (its address, `full`), beside its settings. */
const AppControls = ({
  full,
  onReload,
}: {
  full: string;
  onReload: () => void;
}) => {
  const { t } = useLingui();
  return (
    <>
      <Button
        aria-label={t`Reload`}
        onClick={onReload}
        size="icon-xs"
        variant="ghost"
      >
        <Icon icon={RefreshCwIcon} />
      </Button>
      <Button
        aria-label={t`Open full page`}
        size="icon-xs"
        variant="ghost"
        asChild
      >
        {/* Outside the shell: a document of its own. */}
        <a aria-label={t`Open full page`} href={full}>
          <Icon icon={Maximize2Icon} />
        </a>
      </Button>
    </>
  );
};

/** The bar's end: the App's settings. */
const AppSettingsLink = ({ app }: { app: string }) => {
  const { t } = useLingui();
  return (
    <Button aria-label={t`Settings`} size="icon-xs" variant="ghost" asChild>
      <Link aria-label={t`Settings`} params={{ app }} to="/apps/$app/settings">
        <Icon icon={SettingsIcon} />
      </Link>
    </Button>
  );
};

/** No page to show: archived, or nothing built yet. */
const NoPage = ({ archived }: { archived: boolean }) => {
  const { t } = useLingui();
  return (
    <div {...stylex.props(styles.place)}>
      {archived ? (
        <Empty>
          <EmptyHeader>
            <EmptyMedia icon={ArchiveIcon} />
            <EmptyTitle>{t`This App is archived`}</EmptyTitle>
            <EmptyDescription>
              {t`It is kept as it was, and nobody works on it, until a builder restores it.`}
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <Empty>
          <EmptyHeader>
            <EmptyMedia icon={AppWindowIcon} />
            <EmptyTitle>{t`No page yet`}</EmptyTitle>
            <EmptyDescription>{t`This App has nothing to open yet.`}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}
    </div>
  );
};

/**
 * The live App, for one who uses it: its bar, then its pages, running as
 * one single page app in the frame that fills the canvas, routed by the
 * App's own router; where it is goes in the address
 * (pages/app-address.ts). The frame has no bar of its own: the App's
 * names it, and says what the frame is doing. Reload starts its pages
 * afresh on its current version, where they were, asking first as leaving
 * does while its page holds unsaved edits (`FrameGuard`); Open full page opens
 * the route open now outside the shell (apps.$app.full.tsx).
 */
const LiveApp = ({
  app,
  back,
  identity,
  pages,
}: {
  app: ViewedApp;
  back: LinkedCrumb;
  identity: Identity;
  pages: boolean;
}) => {
  const { id, name } = app;
  // The person's own chat stays beside it, told which App they have open.
  useChatPage(app.archived ? undefined : { kind: "app", id }, name, "reading");
  const router = useRouter();
  const address = useAppAddress({
    root: `/apps/${id}`,
    sub: `/apps/${id}/pages`,
  });
  const [reloads, setReloads] = useState(0);
  // Reload asks the frame first, while its page holds edits (`FrameGuard`).
  const frame = useRef<FrameGuard>(null);
  const [status, setStatus] = useState<FrameStatus>();
  const opens = pages && !app.archived;
  const reloadLive = (): void => {
    dropFrame(frame.current, () => {
      setReloads((before) => before + 1);
      // Its current version is read again too.
      void router.invalidate();
    });
  };
  return (
    <ItemShell
      bar={
        <ItemBar
          actions={
            <>
              {opens ? (
                <AppControls
                  // Where the App is, its search and hash as the App wrote
                  // them, full page.
                  full={pageHref(
                    { root: `/apps/${id}/full`, sub: `/apps/${id}/full` },
                    address.at ?? "/"
                  )}
                  onReload={reloadLive}
                />
              ) : null}
              <AppSettingsLink app={id} />
            </>
          }
          back={back}
          name={name}
          // The sidebar keeps its main list for who only uses the App.
          title={name}
          // What its frame is doing, in the bar, never over the App.
          status={opens ? <FrameStatusLine status={status} /> : undefined}
        />
      }
    >
      {opens ? (
        <div {...stylex.props(styles.canvas)}>
          <UnboundResourcesBanner
            app={app}
            identity={identity}
            onConnected={reloadLive}
            style={styles.strip}
            within="page"
          />
          <PageFrame
            app={id}
            name={name}
            at={address.at}
            // The App's bar names it: none of the frame's own.
            bare
            embedded
            key={reloads}
            ref={frame}
            onMoved={address.handleMoved}
            // Loading the App again reads its current version again too.
            onReload={() => {
              void router.invalidate();
            }}
            onStatus={setStatus}
            ownPath={address.own}
          />
        </div>
      ) : (
        <NoPage archived={app.archived} />
      )}
    </ItemShell>
  );
};

/**
 * An App, opened at its address: its workspace for one who builds it,
 * with Grasp's chat about it beside, its code handed over by the App's
 * route (`workspace`, routes/_shell.apps.$app.tsx), so it draws with the
 * page's first render; the live App, with nothing that builds it, for
 * anyone else, who loads none of the workspace.
 */
export const OpenedApp = ({
  app,
  back,
  pages,
  identity,
  handedOver,
  env,
  opensOn,
  workspace: Workspace,
  ...at
}: {
  app: ViewedApp;
  back: LinkedCrumb;
  /** Whether it has pages to open. */
  pages: boolean;
  identity: Identity;
  /** The chat the address names, to carry on beside the App if it is about it. */
  handedOver: string | undefined;
  view: WorkspaceView;
  /** Draft or Live, where the address names one. */
  env: WorkspaceEnv | undefined;
  /** Which of them it opens on otherwise, as the page was read. */
  opensOn: WorkspaceEnv;
  shown: ReadOnlyShown | undefined;
  section: AppSettingsSection | undefined;
  /** The workspace, for one who builds the App; none for anyone else. */
  workspace: typeof AppWorkspace | undefined;
}) => {
  // As the person came: reading the page again, once the draft changed or
  // was published, never turns it to the other under them.
  const [opened, setOpened] = useState({ app: app.id, on: opensOn });
  if (opened.app !== app.id) {
    setOpened({ app: app.id, on: opensOn });
  }
  return Workspace === undefined ? (
    <LiveApp app={app} back={back} identity={identity} pages={pages} />
  ) : (
    <OpensOn value={opened.on}>
      <Workspace
        app={app}
        back={back}
        env={env ?? opened.on}
        handedOver={handedOver}
        identity={identity}
        {...at}
      />
    </OpensOn>
  );
};
