import { isGeneratedServerFile } from "@grasp-os/runtime/host";
import type { AppReview } from "@grasp-os/shared/app-review";
import type { App } from "@grasp-os/shared/apps";
import type { Draft, DraftRead } from "@grasp-os/shared/drafts";
import type { ChatSubject } from "@grasp-os/shared/subject";
import type { SubjectMember } from "@grasp-os/shared/subject-members";
import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
} from "@grasp-os/ui/components/alert";
import { Button } from "@grasp-os/ui/components/button";
import { PopoverTrigger } from "@grasp-os/ui/components/popover";
import { toast } from "@grasp-os/ui/components/toast";
import { useAction } from "@grasp-os/ui/hooks/use-action";
import {
  Icon,
  SparklesIcon,
  TriangleAlertIcon,
  UploadIcon,
} from "@grasp-os/ui/lib/icons";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useRouter } from "@tanstack/react-router";
import { useState } from "react";
import type { ReactNode } from "react";

import { AppLinkDialog } from "../apps/app-own-link.tsx";
import { groupOf, groupOrder } from "../apps/draft-changes.tsx";
import type { FileGroup } from "../apps/draft-changes.tsx";
import { formatList } from "../format.ts";
import { useCore } from "../use-core.ts";
import { ConfirmChange, useDraftChange } from "./draft-history.tsx";
import type { Asked } from "./draft-history.tsx";
import { isConflict, publishFailureText } from "./publish-errors.ts";
import { PublishPopover } from "./publish-popover.tsx";
import { usePublishable } from "./publish-review.ts";
import type { Publishable, Review } from "./publish-review.ts";
import { ShareDialog, SharePopover } from "./share-dialog.tsx";
import type { Shared, SharePanelProps } from "./share-dialog.tsx";
import { hasChanges } from "./use-draft.ts";

// The end of the bar of an App's workspace and of a workflow's page alike
// (`ShareWithTeam`): Share, then Publish, highlighted when there are changes. A
// workflow's bar keeps Publish alone: its sidebar has Sharing.
//
// Share opens beside its button (share-dialog.tsx): who can open it, its link,
// and whom it is shared with, as its Sharing settings list them.
//
// Publish opens beside its own (publish-popover.tsx): where it stands (live,
// or not yet), an App's address, who can open it, and how the check of its
// changes stands, with what an admin approves first and what stops it, with
// Fix with Grasp. Publish makes the changes only the builders see what
// everyone it is shared with opens, with core's own call (`drafts.publish`,
// over the revision it read (publish-review.ts), so a draft someone changed
// meanwhile is refused with `draft.conflict` and read again rather than
// published unseen). A toast says it is live. Nothing but a publish changes
// what is live: to go back, a builder restores an earlier version from
// History as the draft and publishes it.
//
// Once it is shared, changes stay its builders' until they publish them:
// one slim line over the page (`UnpublishedChanges`) says how many and of
// what, with Undo, which discards them once the person confirms
// (draft-history.tsx).

/** How many files of `group` changed, as a change's summary says it. */
const groupCount = (group: FileGroup, count: number): string => {
  if (group === "pages") {
    return plural(count, { one: "# page", other: "# pages" });
  }
  if (group === "functions") {
    return plural(count, {
      one: "# part that works behind the pages",
      other: "# parts that work behind the pages",
    });
  }
  if (group === "data") {
    return plural(count, {
      one: "# change to its data",
      other: "# changes to its data",
    });
  }
  if (group === "tests") {
    return plural(count, { one: "# test", other: "# tests" });
  }
  return plural(count, { one: "# other file", other: "# other files" });
};

/** What an App's changes are, in a few words each: how many of what. */
const changeSummaries = (changes: AppReview): string[] =>
  groupOrder.flatMap((group) => {
    const count = changes.files.filter(
      ({ path }) => groupOf(path) === group
    ).length;
    return count === 0 ? [] : [groupCount(group, count)];
  });

// The bar's width (item-shell.tsx names it) below which Share folds into
// Publish so centered preview controls stay clear in every locale.
const NARROW_BAR = "@container bar (width < 42rem)";

const styles = stylex.create({
  // Where the bar (item-shell.tsx) narrows, Share folds into Publish and
  // Publish is its icon alone, so the bar keeps one row.
  wide: { display: { default: "contents", [NARROW_BAR]: "none" } },
  narrow: { display: { default: "none", [NARROW_BAR]: "contents" } },
  strip: { flexShrink: 0 },
});

/**
 * The version publishing makes live as it is, its draft changing nothing
 * over it: with nothing live yet (the first of an App made from a
 * blueprint), or the version live, which this release no longer opens
 * (`liveOutdated`), sealed again; none otherwise, when the changes are
 * what is published.
 */
const versionToPublish = (
  live: number | null,
  draft: DraftRead | undefined
): number | undefined =>
  draft !== undefined &&
  // Only an App's: one made from a blueprint has a version never live.
  draft.subject.kind === "app" &&
  !hasChanges(draft) &&
  draft.base !== null &&
  (live === null || draft.liveOutdated)
    ? draft.base
    : undefined;

/** Once core made the version live, a failed refresh cannot undo it. */
const refreshedAfterPublish = async (
  router: ReturnType<typeof useRouter>
): Promise<boolean> => {
  try {
    await router.invalidate({ sync: true });
    return true;
  } catch {
    return false;
  }
};

/**
 * Publishes it: its changes (as `review` read them) or, with none, its
 * version as it is (`versionToPublish`); `onPublished` and a toast once done; why not
 * otherwise, and `again`
 * when it moved, so its changes are read again.
 */
const usePublishing = (
  { subject, name, live }: Shared,
  draft: DraftRead | undefined,
  {
    onPublished,
    again,
  }: {
    onPublished: () => void;
    again: () => void;
  }
) => {
  const { t } = useLingui();
  const core = useCore();
  const router = useRouter();
  const [failure, setFailure] = useState<string>();
  const version = versionToPublish(live, draft);
  const action = useAction(
    async (revision: number) => {
      await core.withSession(
        async (session) => await session.drafts.publish(subject, revision)
      );
      onPublished();
      if (await refreshedAfterPublish(router)) {
        toast.success(t`${name} is live`);
      } else {
        toast.warning(t`${name} is live. Reload the page to see the changes.`);
      }
    },
    {
      // A new draft can arrive while the previous publish still shows its tick.
      runWhileShown: true,
      onError: (error) => {
        setFailure(publishFailureText(error));
        if (isConflict(error)) {
          again();
        }
      },
    }
  );
  return {
    status: action.status,
    failure,
    publish: async (review: Review | undefined): Promise<boolean> => {
      const revision =
        version === undefined ? review?.revision : draft?.revision;
      if (revision === undefined) {
        return false;
      }
      setFailure(undefined);
      const result = await action.run(revision);
      return result.ok;
    },
    clear: () => {
      setFailure(undefined);
    },
  };
};

// A fresh review supersedes the canvas's check of the same draft. The
// button still opens the review when it explains why publishing has to wait.
const publishBlocked = (
  { read, review }: Publishable,
  running: boolean,
  draftBlocked: boolean
): boolean =>
  running ||
  read?.state === "failed" ||
  (review === undefined ? draftBlocked : !review.passed);

/**
 * The end of the bar of an App's workspace and of a workflow's page:
 * Share, then Publish, highlighted when there are changes. Each opens beside
 * its button: Share with whom it is shared with, Publish with where it
 * stands, an App's address, who can open it and whether its changes pass
 * their check, to publish them: the changes only its builders see become
 * what everyone it is shared with opens. Where the bar is narrow Share
 * folds into Publish (its Who can open it), and Publish is its icon alone,
 * so the bar keeps one row.
 */
export const ShareWithTeam = ({
  shared,
  app,
  draft,
  members,
  running,
  onShared,
  alone = false,
  draftBlocked = false,
}: {
  /** Publish alone in the bar, where the page offers Share elsewhere (a workflow's sidebar). */
  alone?: boolean;
  shared: Shared;
  /** The App, on an App's page: its address. */
  app?: App;
  /** Its draft, as read last; none while it is read. */
  draft: DraftRead | undefined;
  /** Whom it is shared with now. */
  members: readonly SubjectMember[];
  /** Whether Grasp is working on it, or checking it. */
  running: boolean;
  /** A workflow's canvas already knows this revision failed its check. */
  draftBlocked?: boolean;
  /** Told once it was shared or published from here. */
  onShared?: () => void;
}) => {
  const { t } = useLingui();
  const [publishing, setPublishing] = useState(false);
  // Where Share is open: off its button in the bar, or as a dialog from
  // Publish, which a narrow bar and a workflow's have alone.
  const [sharing, setSharing] = useState<"bar" | "dialog">();
  // Whether Publish opens once Share's dialog is gone: opened beside it, the
  // focus the dialog gives back would close it.
  const [publishNext, setPublishNext] = useState(false);
  const [linking, setLinking] = useState(false);
  const told = (): void => {
    onShared?.();
  };
  // Read while Publish is open, the one place in the bar that shows it, and
  // from the moment its button is pointed at or focused, at the revision it
  // was, so once open it finds the check under way or done.
  const [heading, setHeading] = useState<number>();
  const headFor = (): void => {
    setHeading(draft?.revision);
  };
  const publishable = usePublishable(
    shared.subject,
    draft,
    running,
    publishing || (heading !== undefined && heading === draft?.revision)
  );
  const { status, failure, publish, clear } = usePublishing(shared, draft, {
    onPublished: told,
    again: publishable.again,
  });
  const asIs = versionToPublish(shared.live, draft) !== undefined;
  const changed = publishable.changing || asIs;
  const canPublish =
    changed && publishable.ready && status !== "loading" && !running;
  const openPublish = (): void => {
    clear();
    setPublishing(true);
  };
  const sharePanel: SharePanelProps = {
    app,
    members,
    onLink: () => {
      setSharing(undefined);
      setLinking(true);
    },
    onOpenPublish: () => {
      setSharing(undefined);
      if (sharing === "dialog") {
        setPublishNext(true);
      } else {
        openPublish();
      }
    },
    onShared: told,
    shared,
  };
  const blocked = changed && publishBlocked(publishable, running, draftBlocked);
  const publishButton = {
    disabled: draft === undefined,
    onFocus: headFor,
    onPointerEnter: headFor,
    status,
    variant:
      status === "loading" || status === "success" || (changed && !blocked)
        ? "default"
        : "outline",
    tooltip: blocked ? t`Open Publish to see what’s holding it up.` : undefined,
  } as const;
  const icon = blocked ? TriangleAlertIcon : UploadIcon;
  return (
    <>
      {alone ? null : (
        <span {...stylex.props(styles.wide)}>
          <SharePopover
            {...sharePanel}
            onOpenChange={(open) => {
              setSharing(open ? "bar" : undefined);
            }}
            open={sharing === "bar"}
          >
            <Button size="sm" variant="outline">
              {t`Share`}
            </Button>
          </SharePopover>
        </span>
      )}
      <PublishPopover
        app={app}
        asIs={asIs}
        busy={status === "loading"}
        canPublish={canPublish}
        failure={failure}
        members={members}
        onFix={(problems) => {
          setPublishing(false);
          publishable.fix(problems);
        }}
        onLink={() => {
          setPublishing(false);
          setLinking(true);
        }}
        onOpenChange={(open) => {
          if (open) {
            openPublish();
          } else {
            setPublishing(false);
          }
        }}
        onPublish={() => {
          void (async () => {
            if (await publish(publishable.review)) {
              setPublishing(false);
            }
          })();
        }}
        onShare={() => {
          setPublishing(false);
          setSharing("dialog");
        }}
        open={publishing}
        publishable={publishable}
        running={running}
        shared={shared}
      >
        <span {...stylex.props(styles.wide)}>
          <PopoverTrigger asChild>
            <Button {...publishButton} size="sm">
              {t`Publish`}
            </Button>
          </PopoverTrigger>
        </span>
        <span {...stylex.props(styles.narrow)}>
          <PopoverTrigger asChild>
            <Button {...publishButton} aria-label={t`Publish`} size="icon-sm">
              <Icon icon={icon} />
            </Button>
          </PopoverTrigger>
        </span>
      </PublishPopover>
      <ShareDialog
        {...sharePanel}
        onClosed={() => {
          if (publishNext) {
            setPublishNext(false);
            openPublish();
          }
        }}
        onOpenChange={(open) => {
          setSharing(open ? "dialog" : undefined);
        }}
        open={sharing === "dialog"}
      />
      {app === undefined ? null : (
        <AppLinkDialog app={app} onOpenChange={setLinking} open={linking} />
      )}
    </>
  );
};

/**
 * Whether the line of unpublished changes shows: live and shared, with
 * changes only its builders see.
 */
export const showsUnpublishedChanges = (
  live: number | null,
  draft: Draft | undefined,
  members: readonly SubjectMember[]
): boolean => live !== null && members.length > 0 && hasChanges(draft);

/**
 * Over the page, once it is shared and has changes only its builders
 * see: how many and of what (of a workflow's, its definition, that it
 * has some), that the page shows them, the way to what the team sees where
 * the page gives one (`teamView`), and Undo, which discards them once the
 * person confirms. Publishing them is `ShareWithTeam`'s.
 */
export const UnpublishedChanges = ({
  subject,
  draft,
  running,
  onChanged,
  teamView,
}: {
  /** The App or workflow whose draft it is. */
  subject: ChatSubject;
  draft: Draft;
  running: boolean;
  /** Told once the changes were shared or undone. */
  onChanged: () => void;
  /** The way to what the team sees instead, first of the line's actions. */
  teamView?: ReactNode;
}) => {
  const { t } = useLingui();
  // Read while the line shows, as it says what the check found.
  const publishable = usePublishable(subject, draft, running, true);
  const [asked, setAsked] = useState<Asked>();
  const undo = useDraftChange(subject, draft.revision, onChanged);
  const { review } = publishable;
  const appChanges = review?.app ?? null;
  const summaries = appChanges === null ? [] : changeSummaries(appChanges);
  const problems = review?.passed === false ? review.problems : [];
  const changed = Math.max(
    appChanges?.files.length ??
      draft.changed.filter((path) => !isGeneratedServerFile(path)).length,
    1
  );
  return (
    <section
      aria-label={t`Changes only you see`}
      {...stylex.props(styles.strip)}
    >
      <Alert
        appearance="banner"
        variant={undo.failure === undefined ? "default" : "destructive"}
      >
        <AlertTitle>
          {subject.kind === "workflow"
            ? t`Changes only you see`
            : t`${plural(changed, {
                one: "# change only you see",
                other: "# changes only you see",
              })}`}
        </AlertTitle>
        <AlertDescription>
          {undo.failure ?? (
            <>
              {t`You’re seeing your version.`}
              {summaries.length === 0 ? null : ` ${formatList(summaries)}`}
            </>
          )}
        </AlertDescription>
        <AlertAction>
          {teamView}
          {problems.length > 0 ? (
            <Button
              onClick={() => {
                publishable.fix(problems);
              }}
              size="xs"
              variant="outline"
            >
              <Icon icon={SparklesIcon} />
              {t`Fix with Grasp`}
            </Button>
          ) : null}
          <Button
            disabled={undo.busy || running}
            onClick={() => {
              setAsked({ kind: "discard" });
            }}
            size="xs"
            variant="outline"
          >
            {t`Undo`}
          </Button>
        </AlertAction>
      </Alert>
      <ConfirmChange
        asked={asked}
        onCancel={() => {
          setAsked(undefined);
        }}
        onConfirm={(confirmed) => {
          setAsked(undefined);
          void undo.change(confirmed);
        }}
      />
    </section>
  );
};
