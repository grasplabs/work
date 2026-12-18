import { isAppPageFile } from "@grasp-os/shared/app-limits";
import type { App, ViewedApp } from "@grasp-os/shared/apps";
import type { ChatWork } from "@grasp-os/shared/chat";
import type { Draft, DraftRead } from "@grasp-os/shared/drafts";
import type { PreviewStartReason } from "@grasp-os/shared/pages";
import type { Identity } from "@grasp-os/shared/rpc";
import type { SubjectMember } from "@grasp-os/shared/subject-members";
import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
} from "@grasp-os/ui/components/alert";
import { Button } from "@grasp-os/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@grasp-os/ui/components/dropdown-menu";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@grasp-os/ui/components/empty";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@grasp-os/ui/components/toggle-group";
import {
  AppWindowIcon,
  ArchiveIcon,
  EllipsisIcon,
  Icon,
  Maximize2Icon,
  RefreshCwIcon,
  SparklesIcon,
  UsersIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { colors, space } from "@grasp-os/ui/lib/tokens.stylex";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import {
  Link,
  useNavigate,
  useRouter,
  useRouterState,
} from "@tanstack/react-router";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import type { ReactNode, Ref, RefObject } from "react";

import type { PageStance } from "../chat/active-chat.ts";
import { closePlan, usePlanOpen } from "../chat/app-plan.ts";
import { useChatAbout, useGlobalChat } from "../chat/global-chat.tsx";
import { ConfirmChange, useDraftChange } from "../drafts/draft-history.tsx";
import type { Asked } from "../drafts/draft-history.tsx";
import {
  ShareWithTeam,
  showsUnpublishedChanges,
  UnpublishedChanges,
} from "../drafts/share-with-team.tsx";
import { useMembersRead } from "../drafts/sharing.tsx";
import { hasChanges, useDraft } from "../drafts/use-draft.ts";
import type { DraftHeard } from "../drafts/use-draft.ts";
import type { LinkedCrumb } from "../frame/crumb.tsx";
import { ItemBar } from "../frame/item-shell.tsx";
import { LoadingLines } from "../frame/page-states.tsx";
import { SettingUpBar } from "../frame/setting-up.tsx";
import type { Loaded } from "../load-from-core.tsx";
import { appHref, isSubPath, pageHref } from "../pages/app-address.ts";
import type { FrameHelp } from "../pages/call-failed.tsx";
import { takeCardPicture } from "../pages/card-picture.ts";
import type { OfferedFix } from "../pages/fix-button.tsx";
import { FrameCover } from "../pages/frame-cover.tsx";
import { FrameStatusLine } from "../pages/frame-status.tsx";
import type { FrameRepair, FrameStatus } from "../pages/frame-status.tsx";
import { dropFrame, PageFrame } from "../pages/page-frame.tsx";
import type { FrameGuard } from "../pages/page-frame.tsx";
import { useCore } from "../use-core.ts";
import { AppBuilding } from "./app-building/app-building.tsx";
import { loadAppCode } from "./app-code-load.ts";
import { AppDataModel } from "./app-data-model.tsx";
import { AppData } from "./app-data.tsx";
import { sharesApp } from "./app-role.ts";
import { AppSettings, Read } from "./app-settings.tsx";
import { AppStart } from "./app-start.tsx";
import { useStatusMove } from "./app-status.tsx";
import { DraftPreview, DraftPreviewLoading } from "./draft-preview.tsx";
import { fixQuestion } from "./fix-with-grasp.ts";
import { dismissMadeTip, showsMadeTip } from "./made-tip.ts";
import { PreviewCanvas } from "./preview-canvas.tsx";
import {
  pageFinder,
  PreviewControls,
  shownKey,
  usePreviewControls,
} from "./preview-controls.tsx";
import type {
  PreviewControlsProps,
  PreviewWidth,
} from "./preview-controls.tsx";
import type { AppSettingsSection } from "./settings-sections.ts";
import { StudioShell } from "./studio-frame.tsx";
import { StudioViews } from "./studio-views.tsx";
import {
  TestDataEmptied,
  useAskForTestData,
  useAskUnavailable,
  useTurnsEnded,
} from "./test-data.tsx";
import {
  MissingAccess,
  UnboundResourcesBanner,
} from "./unbound-resources-banner.tsx";
import { readTables, useAppRead } from "./use-app-read.ts";
import { useCoreRead } from "./use-core-read.ts";
import { useWorkspaceSearch, versionSearch } from "./workspace-search.ts";

// The Code view, with its renderer and highlighter, loads once it opens
// (app-code-load.ts).
const AppCode = lazy(async () => {
  const { AppCode: code } = await loadAppCode();
  return { default: code };
});

// The App's plan, over its preview while the person reviews it
// (chat/app-plan.ts): its Markdown loads only then.
const AppPlanView = lazy(async () => {
  const { AppPlanView: view } = await import("./app-plan-view.tsx");
  return { default: view };
});

// An App's workspace, where its builders change it, at the App's own
// address (/apps/$app): its people get the App itself there. One bar, the
// App's (frame/item-shell.tsx): its views at its start, Preview, Code,
// Data and General (studio-views.tsx), the preview's own controls in its
// middle (preview-controls.tsx), Share, and Publish, the page's one main
// action (drafts/share-with-team.tsx), which says where it stands. The
// sidebar stays the product's own. General is the App's settings, whose
// own tabs open their sections (app-settings.tsx). The main area
// always shows the App: an App with no page yet asks what it should do
// (app-start.tsx), and one just made says what to do next, once
// (made-tip.ts).
// The workspace is a studio (studio-frame.tsx): the bar on its soft
// surface, the main area a framed stage under it.
// The main area shows the builders' version, the App as its draft has
// it: the compiled pages of core's draft, shared by all its builders, on
// test data they share; Data shows that test data, and Code the draft's
// files. While nothing is changed over the team's version, the draft is
// that version, so the preview shows it all the same, in the one frame
// every change of the draft then comes into in place, the chat's first
// too. Live (`?env=live`) shows the published page as the person, on
// real data, as /apps/$app runs it. Data shows its real records and Code
// its files. An App that is live with nothing changed over it opens on
// Live, any other on the draft (`OpensOn`, workspace-search.ts). Code and
// Data offer the switch on the line of changes or in
// More, which holds Fix with Grasp in every view. A banner warns that changes to live data are real. The App's
// link is set in Settings, the chat opens as a page from its own head,
// and the App full page from the preview's controls. The chat that builds
// it is Grasp's own (chat/global-chat.tsx), about this App
// (chat/chat-subject.ts): the App's chat, docked open
// beside the workspace, and the person's own while it shows Live.
//
// Publishing is what gives the team the changes, and sharing is who the
// team is: Share asks who gets the App, Publish says where it stands and
// makes the changes live, or the version live again as it is where a
// Grasp update left it unable to open; once shared and live, a line
// under the bar says how many changes only its builders see, with Undo
// (drafts/share-with-team.tsx). The
// chat's agent never publishes or shares.
// History, in Settings, steps the changes back and goes back to an
// earlier version (drafts/draft-history.tsx); its Preview opens a
// checkpoint or a version here, read-only (`?point=`, `?version=`).

/** What the main area shows. */
export type WorkspaceView = "preview" | "code" | "data" | "settings";

/** What Preview, Code and Data show: the builders' version, or what the team sees. */
export type WorkspaceEnv = "draft" | "live";

/** A checkpoint of the draft, or a version, the preview shows read-only. */
export type ReadOnlyShown = { point: number } | { version: number };

const styles = stylex.create({
  // A state in place of the preview, on the page's soft ground.
  place: {
    display: "flex",
    flexGrow: 1,
    minHeight: 0,
    alignItems: "center",
    justifyContent: "center",
    padding: space[6],
    backgroundColor: colors.muted,
  },
  // The first build, filling the preview's place.
  building: {
    display: "flex",
    flexGrow: 1,
    minHeight: 0,
  },
  // Where App building stands: the whole room, its own grid inside (a
  // layout only places it, never sets how it lays itself out).
  buildingPlace: {
    flexGrow: 1,
    minHeight: 0,
  },
  column: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minHeight: 0,
    minWidth: 0,
  },
  fill: {
    display: "flex",
    flexDirection: "column",
    height: "100%",
    minHeight: 0,
    minWidth: 0,
  },
  hidden: { display: "none" },
  stage: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minHeight: 0,
  },
  strip: { flexShrink: 0 },
  padded: { padding: space[4] },
});

/**
 * What else the workspace does, in every view of it: the preview's Reload
 * and full page, which its controls have no room for on a phone
 * (`preview`), what the team sees, where nothing else leads there
 * (`team`), and Fix with Grasp (`fix`), whatever the page says of the App.
 */
const MoreMenu = ({
  app,
  preview,
  team,
  fix,
}: {
  app: string;
  preview: PreviewControlsProps | undefined;
  team: boolean;
  fix: OfferedFix;
}) => {
  const { t } = useLingui();
  const held = useWorkspaceSearch();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button aria-label={t`More`} variant="ghost" size="icon-xs">
          <Icon icon={EllipsisIcon} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {preview === undefined ? null : (
          <DropdownMenuItem
            icon={RefreshCwIcon}
            onSelect={() => {
              preview.onReload();
            }}
          >
            {t`Reload`}
          </DropdownMenuItem>
        )}
        {preview?.opens === undefined ? null : (
          <DropdownMenuItem asChild icon={Maximize2Icon}>
            {/* Outside the shell: a document of its own. */}
            <a
              href={pageHref(
                { root: preview.opens, sub: preview.opens },
                preview.at ?? "/"
              )}
            >
              {t`Open full page`}
            </a>
          </DropdownMenuItem>
        )}
        {team ? (
          <DropdownMenuItem asChild icon={UsersIcon}>
            <Link
              params={{ app }}
              replace
              search={versionSearch(held, "live")}
              to="/apps/$app"
            >
              {t`See what your team sees`}
            </Link>
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuItem
          disabled={fix.unavailable !== undefined}
          icon={SparklesIcon}
          onSelect={() => {
            fix.onFix();
          }}
        >
          {t`Fix with Grasp`}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

/** The same address as Publish's live link, with a history entry for each switch. */
const PreviewVersion = ({ env }: { env: WorkspaceEnv }) => {
  const { t } = useLingui();
  const navigate = useNavigate({ from: "/apps/$app" });
  const held = useWorkspaceSearch();
  return (
    <ToggleGroup
      aria-label={t`App version`}
      onValueChange={([next]) => {
        if ((next === "draft" || next === "live") && next !== env) {
          void navigate({
            search: versionSearch(held, next),
          });
        }
      }}
      value={[env]}
    >
      <ToggleGroupItem value="draft">{t`Draft`}</ToggleGroupItem>
      <ToggleGroupItem value="live">
        {t({ message: "Live", context: "where an App stands" })}
      </ToggleGroupItem>
    </ToggleGroup>
  );
};

/** The workspace's bar: the App's one bar, with the preview's controls, Share and Publish. */
const WorkspaceBar = ({
  app,
  back,
  view,
  draft,
  members,
  running = false,
  settingUp = false,
  onShared,
  preview,
  status,
  repair,
  version,
  team = false,
}: {
  app: ViewedApp;
  back: LinkedCrumb;
  view: WorkspaceView;
  /** The selected version when Preview can switch between draft and live. */
  version?: WorkspaceEnv | undefined;
  /** Whether "…" leads to what the team sees: nothing else on the page does. */
  team?: boolean;
  /** The preview's own controls, beside the views while it shows. */
  preview?: PreviewControlsProps | undefined;
  /** What the preview's frame is doing besides showing the App. */
  status?: FrameStatus | undefined;
  /** The App's chat, and asking it to fix the App; none for an archived one. */
  repair?: FrameRepair | undefined;
  /** The App's changes, as read last; none while they are read, or archived. */
  draft: DraftRead | undefined;
  /** Whom it is shared with; none while they are read. */
  members: readonly SubjectMember[] | undefined;
  /** Whether the chat's agent is at work on it, or checking it. */
  running?: boolean;
  /** Whether Grasp sets up a new App still (`useSettingUp`): its name alone, and Share off. */
  settingUp?: boolean;
  /** Told once it was shared or published from here. */
  onShared?: () => void;
}) => {
  const shares = sharesApp(app);
  const previewing = view === "preview" && preview !== undefined;
  if (settingUp) {
    return <SettingUpBar back={back} name={app.name} />;
  }
  return (
    <ItemBar
      actions={
        <>
          {repair === undefined ? null : (
            <MoreMenu
              app={app.id}
              fix={repair}
              preview={previewing ? preview : undefined}
              team={team}
            />
          )}
          {shares ? (
            <ShareWithTeam
              app={app}
              draft={draft}
              members={members ?? []}
              running={running}
              shared={{
                subject: { kind: "app", id: app.id },
                name: app.name,
                owner: app.owner,
                live: app.currentVersion,
                liveLabel: app.liveLabel,
              }}
              {...(onShared === undefined ? {} : { onShared })}
            />
          ) : null}
        </>
      }
      back={back}
      // Its views where the way back would stand (studio-views.tsx): the
      // sidebar stays the product's own, Apps marked in it.
      lead={<StudioViews view={view} withVersion={version !== undefined} />}
      middle={
        previewing ? (
          <>
            {version === undefined ? null : <PreviewVersion env={version} />}
            <PreviewControls {...preview} />
          </>
        ) : undefined
      }
      wrapCenter={version !== undefined}
      name={app.name}
      seamless
      // What the preview is doing, after its controls, never over the App:
      // there while it shows, so a screen reader hears each change and
      // nothing moves as it speaks.
      status={
        previewing ? (
          <FrameStatusLine repair={repair} status={status} />
        ) : undefined
      }
    />
  );
};

/** A state of the preview with nothing to preview: what it is, and what to do. */
const PreviewState = ({
  icon,
  title,
  children,
  action,
  variant = "default",
}: {
  icon?: IconData;
  title: string;
  children: ReactNode;
  action?: ReactNode;
  variant?: "default" | "destructive";
}) => (
  <div {...stylex.props(styles.place)}>
    <Empty variant={variant}>
      <EmptyHeader>
        {icon === undefined ? null : <EmptyMedia icon={icon} />}
        <EmptyTitle>{title}</EmptyTitle>
        <EmptyDescription>{children}</EmptyDescription>
      </EmptyHeader>
      {action === undefined ? null : <EmptyContent>{action}</EmptyContent>}
    </Empty>
  </div>
);

/**
 * Grasp building or fixing the App with no version of it to show: Grasp's
 * Orbs assembling an App in the preview's place (app-building/), and
 * one calm line, `step`. Only for work under way: a preview that merely
 * opens shows the frame's spinner (frame-cover.tsx).
 */
const GraspAtWork = ({
  paused = false,
  step,
}: {
  paused?: boolean;
  step: string;
}) => {
  const { t } = useLingui();
  return (
    <div {...stylex.props(styles.building)}>
      <AppBuilding
        aria-label={t`Grasp is building`}
        paused={paused}
        style={styles.buildingPlace}
        step={step}
      />
    </div>
  );
};

/** The first build, until there is something to see — paused while waiting on the person in chat. */
const FirstBuild = ({ waiting = false }: { waiting?: boolean }) => {
  const { t } = useLingui();
  return (
    <GraspAtWork
      paused={waiting}
      step={
        waiting
          ? t`Waiting for your answer in the chat.`
          : t`It shows here as soon as there is something to see.`
      }
    />
  );
};

/**
 * A preview that broke while Grasp's turn still runs, with no version that
 * works to show: a write on the way, never the error itself, which the
 * next write's start tries again.
 */
const StillWorking = () => {
  const { t } = useLingui();
  return <GraspAtWork step={t`Grasp is still working on it.`} />;
};

/** Whether the draft contains at least one non-deleted page file under `src/routes/`. */
const hasDraftPage = (draft: Draft): boolean => {
  const deleted = new Set(draft.deleted);
  return draft.changed.some(
    (path) => !deleted.has(path) && isAppPageFile(path)
  );
};

/** Whether an unpublished App has no page files to preview yet (never for a blueprint draft whose base version holds pages). */
const hasNoPage = (app: App, draft: Draft): boolean =>
  app.currentVersion === null &&
  (draft.revision === 0 || (draft.base === null && !hasDraftPage(draft)));

/**
 * An App with no page yet: Grasp building it, or, before anything was
 * asked, what it should do (app-start.tsx).
 */
const NoPageYet = ({ app, running }: { app: string; running: boolean }) =>
  running ? <FirstBuild /> : <AppStart app={app} />;

/** An unpublished App whose data model or functions exist, with no pages built yet. */
const NoPagesYet = () => {
  const { t } = useLingui();
  return (
    <PreviewState icon={AppWindowIcon} title={t`No pages yet`}>
      {t`This App has no pages yet. Tell Grasp in the chat when you're ready to build them.`}
    </PreviewState>
  );
};

/** The label of the App's version `version`, read to name it. */
const useVersionLabel = (
  app: string,
  version: number | undefined
): string | undefined => {
  const read = useCoreRead(`${app}/${version ?? ""}`, async (session) =>
    version === undefined
      ? null
      : await session.versions.get({ kind: "app", id: app }, version)
  );
  return read?.state === "ready" ? (read.data?.label ?? undefined) : undefined;
};

/** What the read-only preview shows: an earlier state, or a version by its label. */
const useShownTitle = (
  shown: ReadOnlyShown,
  label: string | undefined
): string => {
  const { t } = useLingui();
  if ("point" in shown) {
    return t`An earlier state, read-only`;
  }
  return label === undefined
    ? t`This version, read-only`
    : t`${label}, read-only`;
};

/**
 * Over the preview of a checkpoint or a version, read-only (`shown`):
 * what it is, the way back to the draft, and, for a checkpoint,
 * restoring it, once the person confirms.
 */
const ReadOnlyBar = ({
  draft,
  shown,
  onChanged,
}: {
  draft: Draft;
  shown: ReadOnlyShown;
  onChanged: () => void;
}) => {
  const { t } = useLingui();
  const navigate = useNavigate();
  const [asked, setAsked] = useState<Asked>();
  const label = useVersionLabel(
    draft.subject.id,
    "version" in shown ? shown.version : undefined
  );
  const title = useShownTitle(shown, label);
  const back = (): void => {
    void navigate({
      to: ".",
      search: (held: Record<string, unknown>) => ({
        ...held,
        env: "draft" as const,
        point: undefined,
        version: undefined,
      }),
      replace: true,
    });
  };
  const { busy, failure, change } = useDraftChange(
    draft.subject,
    draft.revision,
    () => {
      onChanged();
      back();
    }
  );
  return (
    <>
      <Alert
        appearance="banner"
        style={styles.strip}
        variant={failure === undefined ? "default" : "destructive"}
      >
        <AlertTitle>{title}</AlertTitle>
        <AlertDescription>{failure}</AlertDescription>
        <AlertAction>
          <>
            {"point" in shown ? (
              <Button
                disabled={busy}
                onClick={() => {
                  setAsked({ kind: "restore", number: shown.point });
                }}
                size="xs"
                variant="outline"
              >
                {t`Restore`}
              </Button>
            ) : null}
            <Button onClick={back} size="xs" variant="ghost">
              {t`Back to your version`}
            </Button>
          </>
        </AlertAction>
      </Alert>
      <ConfirmChange
        asked={asked}
        onCancel={() => {
          setAsked(undefined);
        }}
        onConfirm={(confirmed) => {
          setAsked(undefined);
          void change(confirmed);
        }}
      />
    </>
  );
};

/**
 * On the line of changes only its builders see: what the team sees
 * instead (`?env=live`), with the way back over it (`TeamViewBar`).
 */
const TeamViewLink = ({ app }: { app: string }) => {
  const { t } = useLingui();
  const held = useWorkspaceSearch();
  return (
    <Button size="xs" variant="ghost" asChild>
      <Link
        params={{ app }}
        replace
        search={versionSearch(held, "live")}
        to="/apps/$app"
      >
        {t`See what your team sees`}
      </Link>
    </Button>
  );
};

/**
 * Over the main area while it shows what the team sees (`?env=live`,
 * with a way back where the version switch is unavailable).
 */
const TeamViewBar = ({ app, back }: { app: string; back: boolean }) => {
  const { t } = useLingui();
  const held = useWorkspaceSearch();
  return (
    <Alert appearance="banner" icon={UsersIcon} style={styles.strip}>
      <AlertTitle>{t`What your team sees`}</AlertTitle>
      <AlertDescription>
        {t`Changes here affect the app’s live data.`}
      </AlertDescription>
      {back ? (
        <AlertAction>
          <Button size="xs" variant="ghost" asChild>
            <Link
              params={{ app }}
              replace
              search={versionSearch(held, "draft")}
              to="/apps/$app"
            >
              {t`Back to your version`}
            </Link>
          </Button>
        </AlertAction>
      ) : null}
    </Alert>
  );
};

/**
 * Over the preview of an App just made (made-tip.ts), until dismissed:
 * what it is, and what to do next.
 */
const MadeTip = ({ app }: { app: string }) => {
  const { t } = useLingui();
  const [shown, setShown] = useState(() => showsMadeTip(app));
  if (!shown) {
    return null;
  }
  return (
    <Alert
      appearance="banner"
      icon={SparklesIcon}
      style={styles.strip}
      onClose={() => {
        dismissMadeTip(app);
        setShown(false);
      }}
    >
      <AlertTitle>{t`This is your new App.`}</AlertTitle>
      <AlertDescription>
        <Trans>
          Only you see it. Tell Grasp in the chat what to change, then share it
          with your team.
        </Trans>
      </AlertDescription>
    </Alert>
  );
};

/**
 * What covers the preview's frame: a new App's first build while Grasp
 * sets it up, or, failed to start mid-turn, that Grasp is still at it;
 * none otherwise, the frame showing its own state.
 */
const coverOf = ({
  settingUp,
  running,
  waiting,
  failed,
}: {
  settingUp: boolean;
  running: boolean;
  waiting: boolean;
  failed: boolean;
}): ReactNode => {
  if (settingUp) {
    return <FirstBuild waiting={waiting} />;
  }
  return running && failed ? <StillWorking /> : null;
};

/**
 * The main area's preview of the builders' working version: the App as
 * its draft has it, never the live App itself, while it has changes or
 * no version yet; a checkpoint or a version read-only when History
 * asked for one (`shown`). One frame throughout, so the chat's first
 * write, and each after it, comes into the App it shows in place. An App
 * with nothing written and no version asks what it should do instead.
 * What fails is said in the frame (page-frame.tsx), with what helps
 * (`help`).
 */
const PreviewArea = ({
  app,
  at,
  startWhy,
  width,
  draft,
  told,
  shown,
  running,
  settingUp,
  waiting,
  onRunning,
  onChanged,
  onMoved,
  onPages,
  onStatus,
  help,
  frame,
}: {
  app: App;
  /** Where in the App it is; its first page until it went anywhere. */
  at: string | undefined;
  /** Why its frame starts (`PreviewStartReason`). */
  startWhy: PreviewStartReason;
  width: PreviewWidth;
  /** The App's draft; none until it is read. */
  draft: Draft | undefined;
  /**
   * The draft's newest revision, as its watch told it ahead of a read,
   * and its preview's newest build pushed (`useDraft`).
   */
  told: DraftHeard | undefined;
  shown: ReadOnlyShown | undefined;
  running: boolean;
  /** Whether Grasp sets up a new App still: the preview shows once it doesn't. */
  settingUp: boolean;
  /** Whether Grasp paused setup while waiting on the person's reply or approval in chat. */
  waiting: boolean;
  /** Told each time its pages run. */
  onRunning: () => void;
  /** Told once the draft changed here. */
  onChanged: () => void;
  /** Told where the App's router went, for the bar to say. */
  onMoved: (href: string) => void;
  /** Told the pages of the build its frame shows, for the bar to list. */
  onPages: (pages: readonly string[]) => void;
  /** Told what its frame is doing besides showing the App. */
  onStatus: (status?: FrameStatus) => void;
  /** What helps where the App doesn't work. */
  help: FrameHelp;
  /** Its frame's guard, which says what the page knows of the App (`FrameGuard`). */
  frame: Ref<FrameGuard>;
}) => {
  const revision = told?.revision ?? 0;
  // Each ended turn of the chat's agent may have refilled the test data,
  // and so may each call of its page answered (a mutation's, an action's):
  // what its notice that the test data was emptied reads again at.
  const turnsEnded = useTurnsEnded(running);
  const [calls, setCalls] = useState(0);
  const testDataReads = turnsEnded + calls;
  // Whether its frame failed to start, until it starts again: at the
  // draft's next write, or a newer one than its start began at, which the
  // frame starts afresh at once (page-frame.tsx).
  const [startFailed, setStartFailed] = useState(false);
  // The revision at which its frame found no page to show while the
  // draft changes nothing: a version of workflows alone, which asks what
  // the App should do instead, until the draft's next write.
  const [pagelessAt, setPagelessAt] = useState<number>();
  const { name } = app;
  // The draft is read first: the preview follows its revisions. The
  // frame's own cover, already, so what the person sees doesn't change
  // as the frame starts under it.
  if (draft === undefined) {
    return <DraftPreviewLoading width={width} />;
  }
  const ready = !settingUp;
  const pageless = hasNoPage(app, draft);
  // No page to preview: ask what it should do when empty, or stay calm while backend files exist with no pages yet.
  if (
    ready &&
    shown === undefined &&
    (pageless || (pagelessAt === revision && !hasChanges(draft)))
  ) {
    return pageless && hasChanges(draft) ? (
      <NoPagesYet />
    ) : (
      <NoPageYet app={app.id} running={running} />
    );
  }
  return (
    <div {...stylex.props(styles.stage)}>
      {shown === undefined ? null : (
        <ReadOnlyBar draft={draft} onChanged={onChanged} shown={shown} />
      )}
      {/* As the preview first shows, in the same step that fades it in,
        never later: the person may use it while Grasp still works, and
        a tip put over it then would push the page down under their
        pointer, a click meant for the page landing on the tip. */}
      {/* An App just made, never one its team has: they see it too. */}
      {shown === undefined && ready && app.currentVersion === null ? (
        <MadeTip app={app.id} />
      ) : null}
      {shown === undefined && ready ? (
        <TestDataEmptied
          app={app.id}
          reads={testDataReads}
          revision={revision}
          style={styles.strip}
        />
      ) : null}
      {/* Running unseen while Grasp sets it up, so it is there to fade
        in once its first version runs; and broken mid-turn, never the
        error while Grasp still works on it. */}
      <FrameCover
        cover={coverOf({ settingUp, running, waiting, failed: startFailed })}
      >
        {shown === undefined && pageless ? null : (
          <DraftPreview
            app={app.id}
            at={at}
            onCalled={() => {
              setCalls((before) => before + 1);
            }}
            startWhy={startWhy}
            told={told}
            width={width}
            name={name}
            onEnded={(end) => {
              if (end.status === "failed") {
                setStartFailed(true);
              }
              if (
                end.status === "failed" &&
                (end.reason === "not-found" || end.reason === "not-running") &&
                !hasChanges(draft)
              ) {
                setPagelessAt(revision);
              }
            }}
            frame={frame}
            help={help}
            onMoved={onMoved}
            onPages={onPages}
            onReload={() => {
              setStartFailed(false);
            }}
            onRunning={() => {
              setStartFailed(false);
              onRunning();
            }}
            onStatus={onStatus}
            shown={shown}
          />
        )}
      </FrameCover>
    </div>
  );
};

/**
 * The main area's preview of what the team sees (`?env=live`): the App's current page, as /apps/$app
 * runs it, as the person, on its real data; nothing while the team has no
 * version. A
 * version published before a Grasp update fails here as it fails for the
 * team; the bar's Publish publishes it again as it is (share-with-team.tsx).
 */
const LivePreview = ({
  app,
  at,
  width,
  onMoved,
  onPages,
  onStatus,
  help,
  frame,
}: {
  app: App;
  /** Where in the App it is; its first page until it went anywhere. */
  at: string | undefined;
  width: PreviewWidth;
  /** Told where the App's router went, for the bar to say. */
  onMoved: (href: string) => void;
  /** Told the pages of the published release the frame opened. */
  onPages: (pages: readonly string[]) => void;
  /** Told what its frame is doing besides showing the App. */
  onStatus: (status?: FrameStatus) => void;
  /** What helps where the App doesn't work. */
  help: FrameHelp;
  /** Its frame's guard, which Reload asks before it starts the frame afresh (`FrameGuard`). */
  frame: Ref<FrameGuard>;
}) => {
  const { t } = useLingui();
  const { name } = app;
  if (app.currentVersion === null) {
    return (
      <PreviewState icon={AppWindowIcon} title={t`Your team has nothing yet`}>
        <Trans>They see it once you share it with them.</Trans>
      </PreviewState>
    );
  }
  return (
    <PreviewCanvas label={t`${name}, as your team sees it`} width={width}>
      <PageFrame
        app={app.id}
        at={at}
        ref={frame}
        bare
        embedded
        help={help}
        onMoved={onMoved}
        onPages={onPages}
        onStatus={onStatus}
      />
    </PreviewCanvas>
  );
};

/** The live App's tables, one at a time, and their records. */
const LiveData = ({ app }: { app: string }) => {
  const read = useAppRead(app, readTables);
  return (
    // The tables fill the canvas edge to edge; what stands in for them
    // until they are read keeps room round it.
    <div
      {...stylex.props(styles.column, read?.state !== "ready" && styles.padded)}
    >
      <Read part="data" read={read}>
        {({ version, tables }) => (
          <AppData
            app={app}
            key={`${app}/${version ?? ""}`}
            tables={tables}
            version={version}
          />
        )}
      </Read>
    </div>
  );
};

/** Where the App's draft stands: what the Data view changes. */
interface ModelDraft {
  /** The draft's revision: 0 before its first write. */
  revision: number;
  /** Whether the chat's agent is at work, writing the draft still. */
  running: boolean;
  /** Told once the Data view changed the draft. */
  onChanged: () => void;
  /** Told once the Data view reset the test data. */
  onTestDataReset: () => void;
  /** Asks the App's chat to add test data: true once it was sent. */
  onFillTestData: () => Promise<boolean>;
  /** Why the App's chat can't be asked now (no AI provider), if so. */
  fillUnavailable: string | undefined;
}

/**
 * The App's data, for its builders: in Draft, its data model, changed in
 * the App's draft (`modelDraft`), each table with its test records; in
 * Live, or without a draft to change it in (an archived App), its live
 * tables' records.
 */
const DataArea = ({
  app,
  env,
  modelDraft,
}: {
  app: string;
  env: WorkspaceEnv;
  modelDraft: ModelDraft | undefined;
}) =>
  modelDraft === undefined || env === "live" ? (
    <LiveData app={app} />
  ) : (
    <AppDataModel app={app} key={app} {...modelDraft} />
  );

/** What the main area holds besides the preview, which stays (hidden) so it doesn't load again. */
const MainArea = ({
  app,
  view,
  env,
  section,
  identity,
  preview,
  plan,
  building,
  modelDraft,
}: {
  app: ViewedApp;
  view: WorkspaceView;
  env: WorkspaceEnv;
  section: AppSettingsSection | undefined;
  identity: Identity;
  preview: ReactNode;
  /**
   * The App's plan, while the person reviews it: in the place of every
   * view, the preview's frame kept beneath it.
   */
  plan?: ReactNode;
  /** The App's draft the preview shows, which the code shows too. */
  building?: Draft | undefined;
  /** The draft the Data view changes; none without one. */
  modelDraft?: ModelDraft;
}) => (
  <div {...stylex.props(styles.fill)}>
    {plan === undefined ? null : (
      <div {...stylex.props(styles.column)}>
        <Suspense
          fallback={
            <div {...stylex.props(styles.padded)}>
              <LoadingLines lines={6} />
            </div>
          }
        >
          {plan}
        </Suspense>
      </div>
    )}
    <div
      {...stylex.props(
        view === "preview" && plan === undefined ? styles.column : styles.hidden
      )}
    >
      {preview}
    </div>
    {plan === undefined && view === "code" ? (
      <div {...stylex.props(styles.column)}>
        <Suspense
          fallback={
            <div {...stylex.props(styles.padded)}>
              <LoadingLines lines={6} />
            </div>
          }
        >
          <AppCode app={app} building={env === "live" ? undefined : building} />
        </Suspense>
      </div>
    ) : null}
    {plan === undefined && view === "data" ? (
      <div {...stylex.props(styles.column)}>
        <DataArea app={app.id} env={env} modelDraft={modelDraft} />
      </div>
    ) : null}
    {plan === undefined && view === "settings" ? (
      <AppSettings
        app={app}
        identity={identity}
        section={section}
        within="workspace"
      />
    ) : null}
  </div>
);

/** Preview has a two-way switch. Code and Data offer Live in one place. */
const versionControl = ({
  app,
  view,
  shown,
  theirs,
  changesLine,
}: {
  app: App;
  view: WorkspaceView;
  shown: ReadOnlyShown | undefined;
  theirs: boolean;
  changesLine: boolean;
}): "toggle" | "changes" | "menu" | undefined => {
  if (
    app.currentVersion === null ||
    shown !== undefined ||
    view === "settings"
  ) {
    return undefined;
  }
  if (view === "preview") {
    return "toggle";
  }
  if (theirs) {
    return undefined;
  }
  return changesLine ? "changes" : "menu";
};

/**
 * Whether the workspace shows what the team sees (`?env=live`, or the App
 * opened on it), never an earlier state or version History opened.
 * Otherwise it shows the builders' version, the draft, which is the
 * team's while nothing is changed over it: one preview frame throughout,
 * so the chat's first change comes into it in place, as every change
 * after it does. The team's version runs as the person on the App's real
 * data, in a frame of its own, which no change of the draft can come into.
 */
const showsTeams = (
  env: WorkspaceEnv,
  shown: ReadOnlyShown | undefined
): boolean => shown === undefined && env === "live";

/**
 * Whether a new App is being set up, from what the page sees now, so a
 * reload lands where it was: while Grasp builds it (no version yet), until
 * its preview runs once. Else its page as it is, the start that asks what
 * it should do when nothing came of it: the chat says what happened.
 * Running once, it stays so: a later change that breaks it shows as any
 * change does.
 */
const useSettingUp = ({
  app,
  shown,
  busy,
  waiting,
}: {
  app: App;
  shown: ReadOnlyShown | undefined;
  busy: boolean;
  waiting: boolean;
}): { settingUp: boolean; onRunning: () => void } => {
  // The App whose preview was seen running on this page.
  const [ranApp, setRanApp] = useState<string>();
  const onRunning = (): void => {
    setRanApp(app.id);
  };
  return {
    settingUp:
      (busy || waiting) &&
      app.currentVersion === null &&
      shown === undefined &&
      ranApp !== app.id,
    onRunning,
  };
};

/**
 * Reads the page again once the chat's agent stops, or its drafts change
 * after (`worked`): during a turn they change at every write, and its end
 * reads anyway.
 */
const useReadAgainOnceBuilt = (
  running: boolean,
  worked: readonly ChatWork[]
) => {
  const router = useRouter();
  const seen = useRef({ running, worked });
  useEffect(() => {
    // Read again once the agent stops, or its drafts change after.
    const before = seen.current;
    seen.current = { running, worked };
    // During a turn the drafts change at every write; its end reads anyway.
    const draftsMoved = !running && before.worked !== worked;
    if ((before.running && !running) || draftsMoved) {
      void router.invalidate();
    }
  }, [router, running, worked]);
};

/**
 * Reads the App again once its draft moved onto another version than the
 * one the page read live (`base`): a builder elsewhere published, or rolled
 * back, so the page shows what is live now, as a fresh load would.
 */
const useReadAgainOnNewBase = (app: App, base: number | null | undefined) => {
  const router = useRouter();
  const live = app.currentVersion;
  useEffect(() => {
    if (base !== undefined && base !== live) {
      void router.invalidate();
    }
  }, [router, base, live]);
};

/**
 * Whether the line of changes only its builders see shows under the bar
 * (`changesLine`), over the builders' own version (`mine`), and the draft
 * the preview shows (`previewed`): none until whether the line shows is
 * known, the first time. That waits on who uses the App (`members`),
 * read apart from the draft, while that read is on its way: a line coming
 * in once the preview shows would push the page down under the person's
 * pointer. A read that failed shows the preview without the line.
 */
const useChangesLine = ({
  app,
  draft,
  members,
  mine,
}: {
  app: App;
  draft: Draft | undefined;
  members: Loaded<SubjectMember[]> | undefined;
  mine: boolean;
}): { changesLine: boolean; previewed: Draft | undefined } => {
  const waits =
    mine &&
    members === undefined &&
    app.currentVersion !== null &&
    hasChanges(draft);
  const [known, setKnown] = useState(false);
  if (!known && draft !== undefined && !waits) {
    setKnown(true);
  }
  const shared = members?.state === "ready" ? members.data : [];
  return {
    changesLine:
      mine && showsUnpublishedChanges(app.currentVersion, draft, shared),
    previewed: known ? draft : undefined,
  };
};

/**
 * Why the builders' preview starts as it mounts (`PreviewStartReason`):
 * opened, or started again by the person, with Reload (`reloads`) or a
 * reset of its test data (`resets`). Returning from Live opens a fresh frame.
 */
const usePreviewStart = (
  theirs: boolean,
  reloads: number,
  resets: number
): PreviewStartReason => {
  const [seen, setSeen] = useState<{
    theirs: boolean;
    reloads: number;
    resets: number;
    startWhy: PreviewStartReason;
  }>({ theirs, reloads, resets, startWhy: "opened" });
  if (
    seen.theirs !== theirs ||
    seen.reloads !== reloads ||
    seen.resets !== resets
  ) {
    let startWhy: PreviewStartReason = "opened";
    if (seen.reloads !== reloads) {
      startWhy = "retried";
    } else if (seen.resets !== resets) {
      startWhy = "reset";
    }
    setSeen({ theirs, reloads, resets, startWhy });
  }
  return seen.startWhy;
};

/**
 * The App's route a link to one of its pages (`/apps/<id>/pages…`) names,
 * with its search and hash, as the live App reads it (app-page.tsx), for
 * the preview to open there; none at the App's own `/apps/<id>`, whose
 * search is the workspace's.
 */
const usePageLinked = (app: string): string | undefined => {
  const address = { root: `/apps/${app}`, sub: `/apps/${app}/pages` };
  return useRouterState({
    select: ({ location }) =>
      isSubPath(address, location.pathname)
        ? appHref(address, location.href)
        : undefined,
  });
};

/**
 * The workspace with the App's chat (`chatId`, once found) beside it, and
 * the App's draft previewed.
 */
const isPagelessDraft = ({
  app,
  theirs,
  settingUp,
  shown,
  draft,
}: {
  app: ViewedApp;
  theirs: boolean;
  settingUp: boolean;
  shown: ReadOnlyShown | undefined;
  draft: Draft | undefined;
}): boolean =>
  theirs
    ? app.currentVersion === null
    : !settingUp &&
      shown === undefined &&
      draft !== undefined &&
      hasNoPage(app, draft);

/**
 * How its builders stand to the App on `view`: they change its draft and
 * its settings; what the team has (`theirs`) they only look at.
 */
const stanceOn = (view: WorkspaceView, theirs: boolean): PageStance =>
  theirs && view !== "settings" ? "live" : "building";

/** Shown above a published App's workspace preview when resources aren't served yet. */
const WorkspaceResourcesBanner = ({
  app,
  identity,
  view,
  shown,
  settingUp,
  said,
  onConnected,
}: {
  app: ViewedApp;
  identity: Identity;
  view: WorkspaceView;
  shown: ReadOnlyShown | undefined;
  settingUp: boolean;
  /** Whether the App's frame says it misses access already, with what gives it. */
  said: boolean;
  onConnected: () => void;
}) => {
  if (
    said ||
    view !== "preview" ||
    shown !== undefined ||
    settingUp ||
    app.currentVersion === null
  ) {
    return null;
  }
  return (
    <UnboundResourcesBanner
      app={app}
      identity={identity}
      onConnected={onConnected}
      style={styles.strip}
      within="workspace"
    />
  );
};

/** The number of what the workspace shows: the version, or the draft's revision. */
const numberOf = (
  app: App,
  theirs: boolean,
  shown: ReadOnlyShown | undefined,
  revision: number | undefined
): number | undefined => {
  if (theirs) {
    return app.currentVersion ?? undefined;
  }
  return shown === undefined ? revision : undefined;
};

/**
 * The App's own chat, as the workspace repairs the App with it
 * (`FrameRepair`): what its agent does now, and Fix with Grasp, which asks
 * it, opened beside the App, saying what Grasp knows of what `frame` shows
 * (fix-with-grasp.ts), its page among `pages`; and why it can't be asked
 * now, if so.
 */
const useRepair = ({
  app,
  theirs,
  shown,
  revision,
  frame,
  pages,
  busy,
  waiting,
}: {
  app: App;
  theirs: boolean;
  shown: ReadOnlyShown | undefined;
  revision: number | undefined;
  frame: RefObject<FrameGuard | null>;
  pages: readonly string[];
  busy: boolean;
  waiting: boolean;
}): FrameRepair => {
  const { i18n } = useLingui();
  const { askAbout, openAbout } = useGlobalChat();
  const unavailable = useAskUnavailable();
  const subject = { kind: "app" as const, id: app.id };
  return {
    live: theirs,
    busy,
    waiting: !busy && waiting,
    unavailable,
    onOpenChat: () => {
      openAbout(subject);
    },
    onFix: () => {
      const { path, ...facts } = frame.current?.facts() ?? {};
      askAbout(
        subject,
        fixQuestion(i18n, {
          env: theirs ? "live" : "draft",
          at: numberOf(app, theirs, shown, revision),
          ...facts,
          // Until the frame names its build's pages, the App's `/`.
          page:
            path === undefined
              ? undefined
              : pageFinder(pages.length === 0 ? ["/"] : pages)(path),
        })
      );
    },
  };
};

/**
 * What the workspace offers where the App doesn't work (`FrameHelp`): over
 * the live App, the access it misses (`onMissing` told while its frame says
 * so); over the draft, the live App where there is one.
 */
const useFrameHelp = ({
  app,
  identity,
  theirs,
  fix,
  onMissing,
  onConnected,
}: {
  app: ViewedApp;
  identity: Identity;
  theirs: boolean;
  fix: OfferedFix;
  onMissing: (missing: boolean) => void;
  onConnected: () => void;
}): FrameHelp => {
  const navigate = useNavigate();
  const held = useWorkspaceSearch();
  const { id, currentVersion } = app;
  if (currentVersion === null) {
    return { fix };
  }
  return theirs
    ? {
        fix,
        access: (size) => (
          <MissingAccess
            app={app}
            identity={identity}
            onConnected={onConnected}
            size={size}
            version={currentVersion}
          />
        ),
        onMissing,
      }
    : {
        fix,
        onOpenLive: () => {
          void navigate({
            to: "/apps/$app",
            params: { app: id },
            search: versionSearch(held, "live"),
          });
        },
      };
};

const Building = ({
  app,
  back,
  view,
  env,
  shown,
  section,
  identity,
  handedOver,
}: WorkspaceAt & { handedOver: string | undefined }) => {
  const testData = useAskForTestData();
  const navigate = useNavigate();
  const theirs = showsTeams(env, shown);
  // Its own chat beside what its builders change; what its team sees is
  // only looked at, beside the person's own.
  const {
    running,
    busy,
    waiting,
    worked,
    shown: chatShown,
  } = useChatAbout({ kind: "app", id: app.id }, app.name, {
    at: stanceOn(view, theirs),
    handedOver,
  });
  // The plan over the preview while the person reviews it, beside the chat
  // that wrote it, closed as they leave the App.
  const planOpen = usePlanOpen(app.id) && chatShown;
  useEffect(
    () => () => {
      closePlan(app.id);
    },
    [app.id]
  );
  // Its preview's frame stays in the page whatever view shows: it takes
  // each build.
  const { draft, told, reread } = useDraft(
    { kind: "app", id: app.id },
    worked,
    { builds: true }
  );
  // Each reset of the test data in Data starts the preview afresh on it,
  // without the alert that it didn't fit.
  const [resets, setResets] = useState(0);
  useReadAgainOnceBuilt(running, worked);
  useReadAgainOnNewBase(app, draft?.base);
  // Whom it is shared with: who uses it, and whom Share adds to, read
  // again each time it is shared from here.
  const [shares, setShares] = useState(0);
  const membersRead = useMembersRead({ kind: "app", id: app.id }, shares);
  const members = membersRead?.state === "ready" ? membersRead.data : undefined;
  const { settingUp, onRunning } = useSettingUp({ app, shown, busy, waiting });
  const showing: WorkspaceEnv = theirs ? "live" : "draft";
  const { changesLine, previewed } = useChangesLine({
    app,
    draft,
    members: membersRead,
    mine: !theirs && sharesApp(app),
  });
  // The frame that shows: Reload asks the team's version first.
  const frame = useRef<FrameGuard>(null);
  const start = usePageLinked(app.id);
  const { controls, width, at, onMoved, onPages, reloads } = usePreviewControls(
    app,
    {
      theirs,
      shown,
      start,
      resets,
      pageless: isPagelessDraft({
        app,
        theirs,
        settingUp,
        shown,
        draft: previewed,
      }),
    }
  );
  const startWhy = usePreviewStart(theirs, reloads, resets);
  const control = versionControl({ app, view, shown, theirs, changesLine });
  // What the preview's frame is doing besides showing the App, said in
  // the bar beside its controls.
  const [status, setStatus] = useState<FrameStatus>();
  const repair = useRepair({
    app,
    theirs,
    shown,
    revision: told?.revision,
    frame,
    pages: controls.pages,
    busy,
    waiting,
  });
  // Whether the live App's frame says it misses access.
  const [missing, setMissing] = useState(false);
  // The team's version asks first while its page holds edits;
  // the builders' preview holds none to lose.
  const reloadPreview = (): void => {
    dropFrame(theirs ? frame.current : null, controls.onReload);
  };
  const help = useFrameHelp({
    app,
    identity,
    theirs,
    fix: repair,
    onMissing: setMissing,
    onConnected: reloadPreview,
  });
  return (
    <StudioShell
      bar={
        <WorkspaceBar
          app={app}
          back={back}
          draft={draft}
          members={members}
          onShared={() => {
            reread();
            setShares((before) => before + 1);
          }}
          preview={{
            ...controls,
            onReload: reloadPreview,
          }}
          running={busy}
          repair={repair}
          settingUp={settingUp}
          status={status}
          version={control === "toggle" ? showing : undefined}
          team={control === "menu"}
          view={view}
        />
      }
    >
      {theirs ? <TeamViewBar app={app.id} back={control !== "toggle"} /> : null}
      {changesLine && draft !== undefined ? (
        <UnpublishedChanges
          subject={{ kind: "app", id: app.id }}
          draft={draft}
          onChanged={reread}
          running={busy}
          teamView={
            control === "changes" ? <TeamViewLink app={app.id} /> : undefined
          }
        />
      ) : null}
      <WorkspaceResourcesBanner
        app={app}
        identity={identity}
        onConnected={reloadPreview}
        said={missing}
        settingUp={settingUp}
        shown={shown}
        view={view}
      />
      <MainArea
        app={app}
        building={theirs ? undefined : draft}
        env={showing}
        modelDraft={{
          revision: draft?.revision ?? 0,
          running,
          onChanged: reread,
          onTestDataReset: () => {
            setResets((before) => before + 1);
          },
          onFillTestData: testData.onAsk,
          fillUnavailable: testData.unavailable,
        }}
        identity={identity}
        {...(planOpen
          ? {
              plan: (
                <AppPlanView
                  appId={app.id}
                  // Back to the preview, whichever view it opened over.
                  onBack={() => {
                    closePlan(app.id);
                    if (view !== "preview") {
                      void navigate({
                        to: ".",
                        search: (held: Record<string, unknown>) => ({
                          ...held,
                          view: undefined,
                        }),
                      });
                    }
                  }}
                />
              ),
            }
          : {})}
        preview={
          theirs ? (
            <LivePreview
              app={app}
              at={at}
              frame={frame}
              help={help}
              key={`live/${reloads}`}
              onMoved={onMoved}
              onPages={onPages}
              onStatus={setStatus}
              width={width}
            />
          ) : (
            <PreviewArea
              app={app}
              at={at}
              startWhy={startWhy}
              draft={previewed}
              frame={frame}
              help={help}
              told={told}
              key={`${shownKey(shown)}/${resets}/${reloads}`}
              width={width}
              onChanged={reread}
              onRunning={onRunning}
              onMoved={onMoved}
              onPages={onPages}
              onStatus={setStatus}
              running={running}
              settingUp={settingUp}
              shown={shown}
              waiting={repair.waiting}
            />
          )
        }
        section={section}
        // Setting up, there is only the App on its way to look at.
        view={settingUp ? "preview" : view}
      />
    </StudioShell>
  );
};

/** An archived App: kept as it was, with no chat to change it, until a builder restores it. */
const Archived = ({
  app,
  back,
  view,
  section,
  identity,
}: {
  app: ViewedApp;
  back: LinkedCrumb;
  view: WorkspaceView;
  section: AppSettingsSection | undefined;
  identity: Identity;
}) => {
  const { t } = useLingui();
  const { busy, failure, move } = useStatusMove(app.id);
  return (
    <StudioShell
      bar={
        <WorkspaceBar
          app={app}
          back={back}
          draft={undefined}
          members={undefined}
          view={view}
        />
      }
    >
      <MainArea
        app={app}
        env="draft"
        identity={identity}
        preview={
          <PreviewState
            action={
              <Button
                disabled={busy}
                onClick={() => {
                  move("restore");
                }}
                variant="default"
              >
                {t`Restore`}
              </Button>
            }
            icon={ArchiveIcon}
            title={t`This App is archived`}
            variant={failure === undefined ? "default" : "destructive"}
          >
            {failure ?? <Trans>Restore it to change it again.</Trans>}
          </PreviewState>
        }
        section={section}
        view={view}
      />
    </StudioShell>
  );
};

/** Where the workspace is, as its address says (`/apps/$app`'s search). */
interface WorkspaceAt {
  app: ViewedApp;
  /** The way back: the Apps. */
  back: LinkedCrumb;
  view: WorkspaceView;
  /** Draft or Live (`?env=live`): what Preview, Code and Data show. */
  env: WorkspaceEnv;
  /** A checkpoint or a version the preview shows read-only, if asked. */
  shown: ReadOnlyShown | undefined;
  section: AppSettingsSection | undefined;
  identity: Identity;
}

/**
 * The workspace of App `app`, for one who builds it: Grasp's chat turns to
 * the App's own here, docked beside it, the one handed over if it is about
 * the App (`handedOver`).
 */
const Workspace = ({
  handedOver,
  ...at
}: WorkspaceAt & {
  /** The chat the address names, to carry on beside the App if it is about it. */
  handedOver: string | undefined;
}) => {
  const { app } = at;
  const core = useCore();
  // Its current version's card picture, taken in the background while it
  // has none (card-picture.ts); stopped on leaving, started or not.
  useEffect(
    () =>
      app.currentVersion === null
        ? undefined
        : takeCardPicture(core, app.id, app.currentVersion),
    [core, app.id, app.currentVersion]
  );
  return <Building handedOver={handedOver} {...at} />;
};

/** The App's workspace, for one who builds it (`buildsApp`). */
export const AppWorkspace = ({
  handedOver,
  ...at
}: WorkspaceAt & {
  /** The chat the address names, to carry on beside the App if it is about it. */
  handedOver: string | undefined;
}) =>
  at.app.archived ? (
    <Archived
      app={at.app}
      back={at.back}
      identity={at.identity}
      section={at.section}
      view={at.view}
    />
  ) : (
    <Workspace handedOver={handedOver} {...at} />
  );
