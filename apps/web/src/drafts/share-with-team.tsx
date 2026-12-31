import type { App } from "@grasp-os/shared/apps";
import type { DraftRead } from "@grasp-os/shared/drafts";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import { DialogTrigger } from "@grasp-os/ui/components/dialog";
import { PopoverTrigger } from "@grasp-os/ui/components/popover";
import { toast } from "@grasp-os/ui/components/toast";
import { useAction } from "@grasp-os/ui/hooks/use-action";
import { Icon, TriangleAlertIcon, UploadIcon } from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useRouter } from "@tanstack/react-router";
import { useState } from "react";
import type { ComponentProps } from "react";

import { AppLinkDialog } from "../apps/app-own-link.tsx";
import { Why } from "../components/why-tooltip.tsx";
import { useCore } from "../core/use-core.ts";
import { useNarrow } from "../hooks/use-narrow.ts";
import type { PublishedWorkflow } from "../workflows/publish-facts.tsx";
import { useDraftChange } from "./draft-history.tsx";
import type { Asked } from "./draft-history.tsx";
import { isConflict, publishFailureText } from "./publish-errors.ts";
import { PublishPopover } from "./publish-popover.tsx";
import { usePublishable } from "./publish-review.ts";
import type { Publishable, Review, Worked } from "./publish-review.ts";
import { ShareDialog, SharePopover } from "./share-dialog.tsx";
import type { Shared, SharePanelProps } from "./share-dialog.tsx";
import type { MembersRead } from "./sharing.tsx";
import { hasChanges } from "./use-draft.ts";
import type { DraftUnread } from "./use-draft.ts";

// The end of the bar of an App's workspace and of a workflow's page alike
// (`ShareWithTeam`): Share, then Publish, highlighted when there are changes. A
// workflow's bar keeps Publish's word down to a phone's width, and its menu
// has Share at every width (workflows/workflow-menu.tsx).
//
// Share opens beside its button (share-dialog.tsx): who can open it, its link,
// and whom it is shared with, as its Sharing settings list them.
//
// Publish opens beside its own, a workflow's as a sheet on a phone
// (publish-popover.tsx): where it stands (live,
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
// Changes stay its builders' until they publish them, and Publish alone says
// so in the bar: highlighted once they can go live, with a dot while something
// holds them up. Open, it also discards them, once the person confirms
// (draft-history.tsx).

// The bar's width (item-shell.tsx names it) below which Share folds into
// Publish so centered preview controls stay clear in every locale.
const NARROW_BAR = "@container bar (width < 42rem)";
// A workflow's bar centers nothing, so its Publish keeps its word on every
// phone; narrower than any, the longest one no longer fits beside its views,
// Settings and menu.
const TINY_BAR = "@container bar (width < 22.5rem)";

const styles = stylex.create({
  // Where the bar (item-shell.tsx) narrows, Share folds into Publish (and a
  // workflow's menu) and Publish is its icon alone, so the bar keeps one row.
  wide: { display: { default: "contents", [NARROW_BAR]: "none" } },
  narrow: { display: { default: "none", [NARROW_BAR]: "contents" } },
  word: { display: { default: "contents", [TINY_BAR]: "none" } },
  icon: { display: { default: "none", [TINY_BAR]: "contents" } },
  dot: { display: "contents" },
  // Publish stands on the stage's edge, so its box holds still under a press
  // (its fill still answers): drawn in, a wide word's end leaves the pointer
  // there, and the press is lost.
  holdsStill: { "--damsko-button-press-scale": "1" },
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
 * version as it is (`versionToPublish`); `onChanged` and a toast once done; why not
 * otherwise, and `again`
 * when it moved, so its changes are read again. Or discards its changes,
 * as they were when the person was asked, with `onChanged` either way:
 * refused, it may have moved, and the draft read again is the one the next try
 * discards.
 */
const usePublishing = (
  { subject, name, live }: Shared,
  draft: DraftRead | undefined,
  {
    onChanged,
    again,
  }: {
    onChanged: () => void;
    again: () => void;
  }
) => {
  const { t } = useLingui();
  const core = useCore();
  const router = useRouter();
  const [failure, setFailure] = useState<string>();
  const undo = useDraftChange(subject, onChanged);
  const clear = (): void => {
    setFailure(undefined);
    undo.clear();
  };
  const version = versionToPublish(live, draft);
  const action = useAction(
    async (revision: number) => {
      await core.withSession(
        async (session) => await session.drafts.publish(subject, revision)
      );
      onChanged();
      const refreshed = await refreshedAfterPublish(router);
      if (subject.kind === "workflow") {
        // Not that it is live: an admin may still have to approve what it
        // uses, which its page says once it has read that.
        if (refreshed) {
          toast.success(t`${name} is published`);
        } else {
          toast.warning(
            t`${name} is published. Reload the page to see the changes.`
          );
        }
      } else if (refreshed) {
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
    discarding: undo.busy,
    failure: failure ?? undo.failure,
    publish: async (review: Review | undefined): Promise<boolean> => {
      const revision =
        version === undefined ? review?.revision : draft?.revision;
      if (revision === undefined) {
        return false;
      }
      clear();
      const result = await action.run(revision);
      return result.ok;
    },
    discard: async (confirmed: Asked): Promise<boolean> => {
      clear();
      const done = await undo.change(confirmed);
      if (!done) {
        onChanged();
      }
      return done;
    },
    clear,
  };
};

// A fresh review supersedes the canvas's check of the same draft. The
// button still opens the review when it explains why publishing has to wait.
// Grasp working on it holds nothing up: it is only not to be published yet.
const publishBlocked = (
  { read, review, unfinished, unsaved }: Publishable,
  changed: boolean,
  draftRead: true | DraftUnread | undefined,
  draftBlocked: boolean
): boolean =>
  typeof draftRead === "object" ||
  (changed &&
    (read?.state === "failed" ||
      unfinished ||
      unsaved?.state === "stuck" ||
      (review === undefined ? draftBlocked : !review.passed)));

/** Whether the draft's changes may be discarded now: what isn't in it yet would be saved into it again. */
const discardable = (
  { changing, unsaved }: Publishable,
  busy: boolean,
  running: boolean
): boolean => changing && unsaved === undefined && !busy && !running;

/** Publish is highlighted while there are changes to publish (`offers`), and as it publishes them. */
const publishVariant = (
  status: ComponentProps<typeof Button>["status"],
  offers: boolean
): "default" | "outline" =>
  status === "loading" || status === "success" || offers
    ? "default"
    : "outline";

/** The button that opens Publish: its word, after a dot while something holds it up, or its icon where the bar is too narrow for it. */
const PublishButtons = ({
  kind,
  sheet,
  blocked,
  ...look
}: {
  kind: Shared["subject"]["kind"];
  /** Whether Publish is a sheet, as PublishPopover has it. */
  sheet: boolean;
  blocked: boolean;
} & Pick<
  ComponentProps<typeof Button>,
  "disabled" | "onFocus" | "onPointerEnter" | "status" | "variant"
>) => {
  const { t } = useLingui();
  const workflow = kind === "workflow";
  const Trigger = sheet ? DialogTrigger : PopoverTrigger;
  const why = blocked
    ? t`Open Publish to see what’s holding it up.`
    : undefined;
  // Focusing it starts the review that may find something, so focus has to stay
  // on it as `why` comes and goes. `Why` keeps one tree throughout, as does an
  // icon's own tooltip, which otherwise says its name; and out of use, while
  // the draft is read, it can still hold focus.
  const button = { ...look, focusableWhenDisabled: true };
  return (
    <>
      <span
        {...stylex.props(
          workflow ? styles.word : styles.wide,
          styles.holdsStill
        )}
      >
        <Why why={why}>
          <Trigger asChild>
            <Button {...button} size="sm">
              {blocked ? (
                <span aria-hidden {...stylex.props(styles.dot)}>
                  <Badge dot variant="warning" />
                </span>
              ) : null}
              {workflow
                ? t({
                    message: "Publish",
                    context:
                      "the button in a workflow's bar: one short word, as a phone has little room",
                  })
                : t`Publish`}
            </Button>
          </Trigger>
        </Why>
      </span>
      <span
        {...stylex.props(
          workflow ? styles.icon : styles.narrow,
          styles.holdsStill
        )}
      >
        <Trigger asChild>
          <Button
            {...button}
            aria-label={t`Publish`}
            size="icon-sm"
            tooltip={why}
          >
            <Icon icon={blocked ? TriangleAlertIcon : UploadIcon} />
          </Button>
        </Trigger>
      </span>
    </>
  );
};

/** `workflow` for Publish, which closes (`leave`) as it leads elsewhere on the page. */
const leavingPublish = (
  workflow: PublishedWorkflow | undefined,
  leave: () => void
): PublishedWorkflow | undefined =>
  workflow === undefined
    ? undefined
    : {
        ...workflow,
        onOpen: (section) => {
          leave();
          workflow.onOpen(section);
        },
        onFill: () => {
          leave();
          workflow.onFill();
        },
        onStep: (id) => {
          leave();
          workflow.onStep(id);
        },
      };

/**
 * The end of the bar of an App's workspace and of a workflow's page:
 * Share, then Publish, highlighted when there are changes. Each opens beside
 * its button: Share with whom it is shared with, Publish with where it
 * stands, an App's address, who can open it and whether its changes pass
 * their check, to publish them: the changes only its builders see become
 * what everyone it is shared with opens. Where the bar is narrow Share
 * folds into Publish (its Who can open it), and an App's Publish is its icon alone,
 * so the bar keeps one row.
 */
export const ShareWithTeam = ({
  shared,
  app,
  draft,
  unread,
  members,
  running,
  onShared,
  draftBlocked = false,
  worked,
  workflow,
}: {
  shared: Shared;
  /** The App, on an App's page: its address. */
  app?: App;
  /** Its draft, as read last; none while it is read. */
  draft: DraftRead | undefined;
  /** Why there is none, where it couldn't be read: Publish says so, and reads it again. */
  unread?: DraftUnread | undefined;
  /** Whom it is shared with now, as the page read it. */
  members: MembersRead;
  /** Whether Grasp is working on it, or checking it. */
  running: boolean;
  /** A workflow's canvas already knows this revision failed its check. */
  draftBlocked?: boolean;
  /** The draft on a workflow's canvas, where its builder changes it. */
  worked?: Worked;
  /** The workflow, on a workflow's page: what Publish says of it. */
  workflow?: PublishedWorkflow;
  /**
   * Told once it was shared or published from here, its check found a later
   * draft than `draft`, Publish or Share opened, or the person asked to read again
   * the draft or whom it is shared with: the page reads both again.
   */
  onShared?: () => void;
}) => {
  const { t } = useLingui();
  const [publishing, setPublishing] = useState(false);
  // On a phone a workflow's Publish is a sheet, as starting a run is.
  const phone = useNarrow();
  const sheet = phone && shared.subject.kind === "workflow";
  // Where Share is open: off its button in the bar, or as a dialog from
  // Publish, which a narrow bar has alone.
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
    publishing || (heading !== undefined && heading === draft?.revision),
    told,
    worked
  );
  const { status, discarding, failure, publish, discard, clear } =
    usePublishing(shared, draft, {
      onChanged: told,
      again: publishable.again,
    });
  const asIs = versionToPublish(shared.live, draft) !== undefined;
  const changed = publishable.changing || asIs;
  const canPublish =
    changed && publishable.ready && status !== "loading" && !running;
  const canDiscard = discardable(publishable, status === "loading", running);
  const openPublish = (): void => {
    clear();
    setPublishing(true);
    // It says who can open it, which another session may have changed.
    told();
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
  const draftRead = draft === undefined ? unread : true;
  const blocked =
    !running && publishBlocked(publishable, changed, draftRead, draftBlocked);
  const publishButton = {
    // Open, it stays in reach while the draft is read again.
    disabled: draftRead === undefined && !publishing,
    onFocus: headFor,
    onPointerEnter: headFor,
    status,
    variant: publishVariant(status, changed && !running && !blocked),
  } as const;
  return (
    <>
      <span {...stylex.props(styles.wide)}>
        <SharePopover
          {...sharePanel}
          onOpenChange={(open) => {
            setSharing(open ? "bar" : undefined);
            if (open) {
              // As Publish does; the dialog opens from what that read.
              told();
            }
          }}
          open={sharing === "bar"}
        >
          <Button size="sm" variant="outline">
            {t`Share`}
          </Button>
        </SharePopover>
      </span>
      <PublishPopover
        app={app}
        workflow={leavingPublish(workflow, () => {
          setPublishing(false);
        })}
        asIs={asIs}
        busy={status === "loading"}
        canPublish={canPublish}
        canDiscard={canDiscard}
        discarding={discarding}
        draftRead={draftRead}
        failure={failure}
        members={members}
        onReadAgain={told}
        onDiscard={(confirmed) => {
          if (!canDiscard) {
            return;
          }
          void (async () => {
            if (await discard(confirmed)) {
              setPublishing(false);
            }
          })();
        }}
        onFix={() => {
          setPublishing(false);
          publishable.fix();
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
        revision={draft?.revision}
        running={running}
        shared={shared}
        sheet={sheet}
      >
        <PublishButtons
          sheet={sheet}
          kind={shared.subject.kind}
          blocked={blocked}
          {...publishButton}
        />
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
