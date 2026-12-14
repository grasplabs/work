import { isGeneratedServerFile } from "@grasp-os/runtime/host";
import type { AppReview } from "@grasp-os/shared/app-review";
import type { App } from "@grasp-os/shared/apps";
import type { Draft, DraftProblem, DraftRead } from "@grasp-os/shared/drafts";
import type { ChatSubject } from "@grasp-os/shared/subject";
import type { SubjectMember } from "@grasp-os/shared/subject-members";
import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
} from "@grasp-os/ui/components/alert";
import { AvatarGroup } from "@grasp-os/ui/components/avatar";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@grasp-os/ui/components/collapsible";
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@grasp-os/ui/components/dialog";
import { KeyValueList } from "@grasp-os/ui/components/key-value";
import type { KeyValueItem } from "@grasp-os/ui/components/key-value";
import { Spinner } from "@grasp-os/ui/components/spinner";
import { Text } from "@grasp-os/ui/components/text";
import { toast } from "@grasp-os/ui/components/toast";
import { useAction } from "@grasp-os/ui/hooks/use-action";
import {
  DatabaseIcon,
  Icon,
  KeyIcon,
  LinkIcon,
  SparklesIcon,
  TriangleAlertIcon,
  UploadIcon,
  UsersIcon,
} from "@grasp-os/ui/lib/icons";
import { font, space } from "@grasp-os/ui/lib/tokens.stylex";
import type { I18n } from "@lingui/core";
import { plural } from "@lingui/core/macro";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useRouter } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

import { AppLinkDialog, linkAddress } from "../apps/app-own-link.tsx";
import { planLines } from "../apps/data-model-changes.tsx";
import {
  AccessChanges,
  ChangesSection,
  DataChanges,
  FileChanges,
  groupOf,
  groupOrder,
} from "../apps/draft-changes.tsx";
import type { FileGroup } from "../apps/draft-changes.tsx";
import { fixQuestion } from "../apps/fix-with-grasp.ts";
import { useGlobalChat } from "../chat/global-chat.tsx";
import { copyText } from "../copy.ts";
import type { Session } from "../core.ts";
import { formatList } from "../format.ts";
import { useCore } from "../use-core.ts";
import { ConfirmChange, useDraftChange } from "./draft-history.tsx";
import type { Asked } from "./draft-history.tsx";
import { isConflict, publishFailureText, settled } from "./publish-errors.ts";
import { memberNames, ShareMembersAccess } from "./sharing.tsx";
import { hasChanges } from "./use-draft.ts";

// The end of the bar of an App's workspace and of a workflow's page alike
// (`ShareWithTeam`): Share, then Publish, highlighted when there are changes. A
// workflow's bar keeps Publish alone: its sidebar has Sharing.
//
// Share opens a dialog of whom it is shared with, as its Sharing settings
// list them (sharing.tsx), with Copy link.
//
// Publish opens a dialog that says where it stands (live and at which
// version, or not yet), an App's address, who can open it, and how the
// check of its changes stands, with what an admin approves first and
// what stops it, with Fix with Grasp. Publish makes the changes only the
// builders see what everyone it is shared with opens, with core's own
// call (`drafts.publish`, over the revision the dialog read, so a draft
// someone changed meanwhile is refused with `draft.conflict` and read
// again rather than published unseen). A toast says it is live. Nothing
// but a publish changes what is live: to go back, a builder restores an
// earlier version from History as the draft and publishes it.
//
// Once it is shared, changes stay its builders' until they publish them:
// one slim line under the bar (`UnpublishedChanges`) says how many and of
// what, with Undo, which discards them once the person confirms
// (draft-history.tsx).

/**
 * What the dialog read of the draft's changes, at the draft's `revision`:
 * whether they pass their checks, what stops them, and, for an App, all
 * they change (`AppsApi.review`).
 */
interface Review {
  revision: number;
  passed: boolean;
  problems: readonly DraftProblem[];
  /** An App's changes, for its notes; none for a workflow. */
  app: AppReview | null;
}

/**
 * Reads the review of `subject`'s draft: its check, as core checks every
 * kind's (`drafts.check`), and an App's changes from core's review of
 * them, without what Grasp generates (`server/_generated/`), which every
 * save writes again and no one edits.
 */
const readReview = async (
  session: Session,
  subject: ChatSubject
): Promise<Review> => {
  const [check, changes] = await Promise.all([
    session.drafts.check(subject),
    subject.kind === "app" ? session.apps.review(subject.id) : null,
  ]);
  return {
    // The older of the two reads: a write between them refuses the
    // publish (`draft.conflict`), and the dialog reads both again.
    revision: Math.min(check.revision, changes?.revision ?? check.revision),
    passed: check.passed,
    problems: check.problems,
    app:
      changes === null
        ? null
        : {
            ...changes,
            files: changes.files.filter(
              ({ path }) => !isGeneratedServerFile(path)
            ),
          },
  };
};

/** What the dialog read of the draft's changes, or why it couldn't. */
type ReviewRead =
  | { state: "ready"; review: Review }
  | { state: "failed"; text: string };

/**
 * The draft's changes, read at each write of the draft (`revision`) and
 * each time the dialog asks (`again`: Try again after a read that failed,
 * such as a check still building, which drops the read before), while
 * `reading` (someone looks at them, the draft has changes, and Grasp isn't
 * writing it); otherwise the last read stays. A read under way when
 * `reading` ends still lands, so the dialog opened after finds it; one
 * asked for before another never replaces it, whichever lands first. Publish never takes it for a later
 * revision than it was read at.
 */
const useReview = (
  subject: ChatSubject,
  revision: number,
  reading: boolean
): { read: ReviewRead | undefined; again: () => void } => {
  const core = useCore();
  const { kind, id } = subject;
  const key = `${kind}:${id}`;
  const [reads, setReads] = useState(0);
  const [read, setRead] = useState<{
    key: string;
    /**
     * Which read it was, counted as they are asked for: no read asked for
     * before it replaces it.
     */
    asked: number;
    revision: number;
    /** None once Try again dropped it, until the read it asked for lands. */
    read?: ReviewRead;
  }>();
  const asks = useRef(0);
  useEffect(() => {
    if (!reading) {
      return;
    }
    asks.current += 1;
    const asked = asks.current;
    const load = async (): Promise<void> => {
      // Not within a page read's few seconds: an App's check builds it.
      const found = await settled(
        core,
        async (session) => await readReview(session, { kind, id })
      );
      const landed: ReviewRead = found.ok
        ? { state: "ready", review: found.value }
        : { state: "failed", text: publishFailureText(found.error) };
      setRead((before) =>
        before?.key === `${kind}:${id}` && before.asked > asked
          ? before
          : { key: `${kind}:${id}`, revision, asked, read: landed }
      );
    };
    void load();
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- `reads` says when to read again
  }, [core, kind, id, revision, reads, reading]);
  return {
    read:
      read?.key === key && read.revision === revision ? read.read : undefined,
    // The dialog says it is checking until the new read lands, which is
    // the next asked for: none asked for before it may replace it.
    again: () => {
      setRead({ key, revision, asked: asks.current + 1 });
      setReads((before) => before + 1);
    },
  };
};

/** Whether publishing changes the App's records, as the dialog says once. */
const changesData = (changes: AppReview, i18n: I18n): boolean =>
  (changes.plan === null ? 0 : planLines(changes.plan, i18n).length) > 0 ||
  (changes.migrations?.length ?? 0) > 0;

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

// The bar's width (item-shell.tsx names it) below which Share folds into Publish.
const NARROW_BAR = "@container bar (width < 36rem)";

const styles = stylex.create({
  // Where the bar (item-shell.tsx) narrows, Share folds into Publish's
  // dialog and Publish is its icon alone, so the bar keeps one row.
  wide: { display: { default: "contents", [NARROW_BAR]: "none" } },
  narrow: { display: { default: "none", [NARROW_BAR]: "contents" } },
  stack: { display: "grid", gap: space[3], minWidth: 0 },
  // A fact's value with its own action after it.
  value: { display: "inline-flex", alignItems: "center", gap: space[2] },
  tight: {
    display: "grid",
    gap: space[1],
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  problem: { display: "grid", minWidth: 0 },
  where: { fontFamily: font.mono },
  strip: { flexShrink: 0 },
  // Who can open it, by name, for a screen reader: the faces say it to the eye.
  unseen: {
    position: "absolute",
    width: "1px",
    height: "1px",
    overflow: "hidden",
    clipPath: "inset(50%)",
    whiteSpace: "nowrap",
  },
});

/** What stops the changes being published, the first few, and Fix with Grasp. */
const Problems = ({
  problems,
  onFix,
}: {
  problems: readonly DraftProblem[];
  onFix: () => void;
}) => {
  const { t } = useLingui();
  const shown = problems.slice(0, 3);
  const count = problems.length;
  const more = count - shown.length;
  return (
    <Alert variant="destructive">
      <AlertTitle>
        {t`${plural(count, {
          one: "It can't be published yet: # problem",
          other: "It can't be published yet: # problems",
        })}`}
      </AlertTitle>
      <AlertDescription>
        <ul aria-label={t`Problems`} {...stylex.props(styles.tight)}>
          {shown.map(({ at, line, message }, index) => (
            // A problem has no ID, and the same message may come twice.
            <li key={index} {...stylex.props(styles.problem)}>
              {at === null ? null : (
                <Text as="span" color="muted" size="xs">
                  <span {...stylex.props(styles.where)}>
                    {line === null ? at : `${at}:${line}`}
                  </span>
                </Text>
              )}
              <Text as="span" size="xs">
                {message}
              </Text>
            </li>
          ))}
          {more > 0 ? (
            <li>
              <Text as="span" color="muted" size="xs">
                <Plural one="and # more" other="and # more" value={more} />
              </Text>
            </li>
          ) : null}
        </ul>
      </AlertDescription>
      <AlertAction>
        <Button onClick={onFix} size="xs" variant="outline">
          <Icon icon={SparklesIcon} />
          {t`Fix with Grasp`}
        </Button>
      </AlertAction>
    </Alert>
  );
};

/** Everything an App's changes hold, folded away. */
const Summary = ({ changes }: { changes: AppReview }) => {
  const { t } = useLingui();
  return (
    <Collapsible>
      <CollapsibleTrigger>{t`What changes`}</CollapsibleTrigger>
      <CollapsibleContent asChild>
        <div {...stylex.props(styles.stack)}>
          <FileChanges files={changes.files} />
          <ChangesSection title={<Trans>Data</Trans>}>
            <DataChanges changes={changes} />
          </ChangesSection>
          <ChangesSection title={<Trans>Access</Trans>}>
            <AccessChanges changes={changes} />
          </ChangesSection>
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
};

/** What applies to an App's changes being published: their data, an admin's approval. */
const AppNotes = ({ changes }: { changes: AppReview }) => {
  const { t, i18n } = useLingui();
  const waiting = changes.permissions.length;
  return (
    <>
      {changes.files.length === 0 ? null : <Summary changes={changes} />}
      {changesData(changes, i18n) ? (
        <Alert appearance="subtle" icon={DatabaseIcon}>
          <AlertDescription>{t`It changes the app's data: see What changes.`}</AlertDescription>
        </Alert>
      ) : null}
      {waiting > 0 ? (
        <Alert appearance="subtle" icon={KeyIcon}>
          <AlertDescription>
            <Plural
              one="It uses # new kind of access. An admin approves that once."
              other="It uses # new kinds of access. An admin approves those once."
              value={waiting}
            />
          </AlertDescription>
        </Alert>
      ) : null}
    </>
  );
};

/** What applies to the changes being published: an App's notes, and problems. */
const ChangesNotes = ({
  review,
  onFix,
}: {
  review: Review;
  onFix: (problems: readonly DraftProblem[]) => void;
}) => (
  <div {...stylex.props(styles.stack)}>
    {review.app === null ? null : <AppNotes changes={review.app} />}
    {review.passed ? null : (
      <Problems
        onFix={() => {
          onFix(review.problems);
        }}
        problems={review.problems}
      />
    )}
  </div>
);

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

/** What is shared: the subject, its name, owner and live version. */
interface Shared {
  subject: ChatSubject;
  name: string;
  /** Its owner, who has it always: never offered. */
  owner: string;
  /** The version live now; null before the first. */
  live: number | null;
  /** The live version's label (`YY.MM.N`); null before the first. */
  liveLabel: string | null;
}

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

/**
 * The changes to publish, read while someone looks at them (`looking`),
 * it has some and Grasp isn't working on it, with whether they may be
 * published now (`ready`) and Fix with Grasp for what stops them. Their
 * check lints, type-checks and builds the draft on the object that runs
 * its preview, so it is never run for nobody: not as the workspace opens,
 * nor at each write while the dialog is closed. Publishing waits for it
 * all the same (`ready`), and core checks and builds the draft again as
 * it publishes it (publish.ts).
 */
const usePublishable = (
  subject: ChatSubject,
  draft: Draft | undefined,
  running: boolean,
  looking: boolean
) => {
  const { t } = useLingui();
  const chat = useGlobalChat();
  const changing = hasChanges(draft);
  const { read, again } = useReview(
    subject,
    draft?.revision ?? 0,
    looking && changing && !running
  );
  const review = read?.state === "ready" ? read.review : undefined;
  const current = review !== undefined && review.revision === draft?.revision;
  const fix = (problems: readonly DraftProblem[]): void => {
    void chat.ask(
      fixQuestion(
        t`Fix these problems the check found, so it can be published:`,
        problems
      )
    );
  };
  return {
    changing,
    read,
    again,
    /** The changes as read at the draft's revision; none while they're read. */
    review: current ? review : undefined,
    /** Whether the changes may be published now: read, passing, Grasp done. */
    ready: !changing || (current && review.passed && !running),
    fix,
  };
};

/** Where it stands, in one line with a dot: live and at which version, or not yet. */
const StateLine = ({
  live,
  label,
  changing,
  outdated = false,
}: {
  live: number | null;
  /** The live version's label (`YY.MM.N`). */
  label: string | null;
  changing: boolean;
  /** Whether the version live no longer opens after a Grasp update. */
  outdated?: boolean;
}) => {
  const { t } = useLingui();
  if (live === null) {
    return (
      <Badge dot variant="warning">
        {t`Not live`}
      </Badge>
    );
  }
  const version = live;
  const named = label ?? t`Version ${version}`;
  if (outdated) {
    return (
      <Badge dot variant="warning">
        {t`Live, ${named}; can't open`}
      </Badge>
    );
  }
  return (
    <Badge dot variant="success">
      {changing ? t`Live, ${named}; changes not live yet` : t`Live, ${named}`}
    </Badge>
  );
};

/**
 * How the changes' check stands, in words, and whether it is still going;
 * none with nothing new to check, which says no more than the dialog's
 * status, or while why the read failed stands under the facts.
 */
const useCheckState = ({
  publishable,
  running,
  asIs,
}: {
  publishable: ReturnType<typeof usePublishable>;
  running: boolean;
  /** Whether a version is published as it is, with no changes to check (`versionToPublish`). */
  asIs: boolean;
}): { words: string; working: boolean } | undefined => {
  const { t } = useLingui();
  if (running || (publishable.changing && publishable.review === undefined)) {
    // Why the read failed stands under the facts.
    if (publishable.read?.state === "failed" && !running) {
      return undefined;
    }
    return {
      words: running ? t`Grasp is still working on it…` : t`Checking it…`,
      working: true,
    };
  }
  if (publishable.review?.passed === false) {
    // What stops it stands under the facts, with Fix with Grasp.
    return { words: t`Something to fix first`, working: false };
  }
  return publishable.changing || asIs
    ? { words: t`Checks pass`, working: false }
    : undefined;
};

/**
 * Publish's dialog: where it stands, an App's address, who can open it
 * and how its check stands, as facts, then what applies to the changes,
 * and Publish. Address and Who can open it each lead to their own dialog.
 */
const PublishDialog = ({
  open,
  onOpenChange,
  shared,
  app,
  members,
  publishable,
  running,
  asIs,
  failure,
  canPublish,
  onLink,
  onShare,
  onFix,
  onPublish,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  shared: Shared;
  /** The App, for its address; none for a workflow. */
  app: App | undefined;
  members: readonly SubjectMember[];
  publishable: ReturnType<typeof usePublishable>;
  running: boolean;
  /** Whether a version is published as it is, with no changes to check (`versionToPublish`). */
  asIs: boolean;
  /** Why publishing didn't go through. */
  failure: string | undefined;
  canPublish: boolean;
  onLink: () => void;
  onShare: () => void;
  onFix: (problems: readonly DraftProblem[]) => void;
  onPublish: () => void;
}) => {
  const { t } = useLingui();
  const { name, live, liveLabel } = shared;
  const who = memberNames(members);
  const check = useCheckState({ publishable, running, asIs });
  let says = t`Nothing changed since the live version.`;
  if (asIs && live !== null) {
    // The version live, which a Grasp update left unable to open.
    says = t`After a Grasp update your team's version no longer opens. Publishing it again as it is puts it back.`;
  } else if (asIs) {
    says = t`Everyone it is shared with can open it once it is published.`;
  } else if (publishable.changing) {
    says = t`Your changes go live for everyone it is shared with.`;
  }
  const facts: KeyValueItem[] = [
    {
      id: "status",
      label: t({ message: "Status", context: "where an App stands" }),
      value: (
        <StateLine
          changing={publishable.changing}
          label={liveLabel}
          live={live}
          outdated={asIs && live !== null}
        />
      ),
    },
    ...(app === undefined
      ? []
      : [
          {
            id: "address",
            label: t`Address`,
            value: (
              <span {...stylex.props(styles.value)}>
                {app.link === null ? t`None yet` : linkAddress(app.link)}
                <Button onClick={onLink} size="xs" variant="outline">
                  {app.link === null ? t`Add` : t`Change`}
                </Button>
              </span>
            ),
          },
        ]),
    {
      id: "who",
      label: t`Who can open it`,
      value: (
        <span {...stylex.props(styles.value)}>
          {who.length === 0 ? (
            t`Only its builders`
          ) : (
            <>
              <AvatarGroup
                items={who.map((each) => ({ name: each }))}
                max={3}
              />
              <span {...stylex.props(styles.unseen)}>{formatList(who)}</span>
            </>
          )}
          <Button onClick={onShare} size="xs" variant="outline">
            {t`Manage`}
          </Button>
        </span>
      ),
    },
    ...(check === undefined
      ? []
      : [
          {
            id: "checks",
            label: t`Checks`,
            value: check.working ? (
              <span {...stylex.props(styles.value)}>
                <Spinner />
                {check.words}
              </span>
            ) : (
              check.words
            ),
          },
        ]),
  ];
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t`Publish ${name}`}</DialogTitle>
          <DialogDescription>{says}</DialogDescription>
        </DialogHeader>
        <DialogBody>
          <div {...stylex.props(styles.stack)}>
            <KeyValueList divided items={facts} orientation="horizontal" />
            {publishable.read?.state === "failed" ? (
              <Alert variant="destructive">
                <AlertTitle>{publishable.read.text}</AlertTitle>
                <AlertAction>
                  <Button
                    onClick={() => {
                      publishable.again();
                    }}
                    size="xs"
                    variant="outline"
                  >
                    {t`Try again`}
                  </Button>
                </AlertAction>
              </Alert>
            ) : null}
            {publishable.review === undefined ? null : (
              <ChangesNotes onFix={onFix} review={publishable.review} />
            )}
            {failure === undefined ? null : (
              <Alert variant="destructive">
                <AlertTitle>{failure}</AlertTitle>
              </Alert>
            )}
          </div>
        </DialogBody>
        <DialogFooter>
          <DialogClose>{t`Cancel`}</DialogClose>
          <Button disabled={!canPublish} onClick={onPublish}>
            {t`Publish`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

/** What Share's dialog says they'll find, for its kind, live or not yet. */
const useFoundUnder = ({ subject, live }: Shared): string => {
  const { t } = useLingui();
  if (subject.kind === "app") {
    return live === null
      ? t`They'll find it under Apps once it is published.`
      : t`They'll find it under Apps, and see it as it is now.`;
  }
  return live === null
    ? t`They'll find it under Workflows once it is published.`
    : t`They'll find it under Workflows, and run it as it is now.`;
};

/** Share's dialog: whom it is shared with, as its Sharing settings list them, with Copy link and Done. */
const ShareDialog = ({
  shared,
  members,
  open,
  onOpenChange,
  onShared,
}: {
  shared: Shared;
  members: readonly SubjectMember[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onShared: () => void;
}) => {
  const { t } = useLingui();
  const { subject, name, owner } = shared;
  const found = useFoundUnder(shared);
  const path =
    subject.kind === "app" ? `/apps/${subject.id}` : `/workflows/${subject.id}`;
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t`Share ${name}`}</DialogTitle>
          <DialogDescription>{found}</DialogDescription>
        </DialogHeader>
        <DialogBody>
          <ShareMembersAccess
            members={members}
            onChanged={onShared}
            owner={owner}
            subject={subject}
          />
        </DialogBody>
        <DialogFooter>
          <Button
            onClick={() => {
              void (async () => {
                if (await copyText(`${window.location.origin}${path}`)) {
                  toast.success(t`Link copied`);
                  return;
                }
                toast.error(t`Copying didn't work`);
              })();
            }}
            variant="outline"
          >
            <Icon icon={LinkIcon} />
            {t`Copy link`}
          </Button>
          <DialogClose>{t`Done`}</DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

// A fresh review supersedes the canvas's check of the same draft. The
// button still opens the review when it explains why publishing has to wait.
const publishBlocked = (
  { read, review }: ReturnType<typeof usePublishable>,
  running: boolean,
  draftBlocked: boolean
): boolean =>
  running ||
  read?.state === "failed" ||
  (review === undefined ? draftBlocked : !review.passed);

/**
 * The end of the bar of an App's workspace and of a workflow's page:
 * Share, then Publish, highlighted when there are changes. Share opens its dialog,
 * whom it is shared with. Publish opens its dialog, which says where it
 * stands, an App's address, who can open it and whether its changes pass
 * their check, and publishes them: the changes only its builders see
 * become what everyone it is shared with opens. Where the bar is narrow
 * Share folds into Publish's dialog (its Who can open it), and Publish is
 * its icon alone, so the bar keeps one row.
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
  const [sharing, setSharing] = useState(false);
  const [linking, setLinking] = useState(false);
  const told = (): void => {
    onShared?.();
  };
  // Read while its dialog is open, the one place in the bar that shows it,
  // and from the moment Publish is pointed at or focused, at the revision
  // it was, so the dialog it opens finds the check under way or done.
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
  const blocked = changed && publishBlocked(publishable, running, draftBlocked);
  const publishButton = {
    "aria-haspopup": "dialog",
    disabled: draft === undefined,
    onClick: openPublish,
    onFocus: headFor,
    onPointerEnter: headFor,
    status,
    variant:
      status === "loading" || status === "success" || (changed && !blocked)
        ? "success"
        : "outline",
    tooltip: blocked ? t`Open Publish to see what’s holding it up.` : undefined,
  } as const;
  const icon = blocked ? TriangleAlertIcon : UploadIcon;
  return (
    <>
      <span {...stylex.props(styles.wide)}>
        {alone ? null : (
          <Button
            onClick={() => {
              setSharing(true);
            }}
            size="sm"
            variant="outline"
          >
            <Icon icon={UsersIcon} />
            {t`Share`}
          </Button>
        )}
        <Button {...publishButton} size="sm">
          <Icon icon={icon} />
          {t`Publish`}
        </Button>
      </span>
      <span {...stylex.props(styles.narrow)}>
        <Button {...publishButton} aria-label={t`Publish`} size="icon-sm">
          <Icon icon={icon} />
        </Button>
      </span>
      <PublishDialog
        app={app}
        canPublish={canPublish}
        failure={failure}
        asIs={asIs}
        members={members}
        onFix={(problems) => {
          setPublishing(false);
          publishable.fix(problems);
        }}
        onLink={() => {
          setPublishing(false);
          setLinking(true);
        }}
        onOpenChange={setPublishing}
        onPublish={() => {
          void (async () => {
            if (await publish(publishable.review)) {
              setPublishing(false);
            }
          })();
        }}
        onShare={() => {
          setPublishing(false);
          setSharing(true);
        }}
        open={publishing}
        publishable={publishable}
        running={running}
        shared={shared}
      />
      <ShareDialog
        members={members}
        onOpenChange={setSharing}
        onShared={told}
        open={sharing}
        shared={shared}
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
 * Under the bar, once it is shared and has changes only its builders
 * see: how many and of what (of a workflow's, its definition, that it
 * has some), that the page shows them, the way to what the team sees where
 * the page gives one (`teamView`), and Undo, which discards them once the
 * person confirms. Publishing them is the bar's (`ShareWithTeam`).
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
