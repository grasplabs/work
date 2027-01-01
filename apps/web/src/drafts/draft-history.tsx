import { isGeneratedServerFile } from "@grasp-os/runtime/host";
import type { AppRelease, FileDiff } from "@grasp-os/shared/apps";
import { listedCheckpoints } from "@grasp-os/shared/drafts";
import type {
  Draft,
  DraftCheckpoint,
  SubjectVersion,
} from "@grasp-os/shared/drafts";
import type { Identity } from "@grasp-os/shared/rpc";
import type { Subject } from "@grasp-os/shared/subject";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@grasp-os/ui/components/alert-dialog";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import { Card } from "@grasp-os/ui/components/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@grasp-os/ui/components/dropdown-menu";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { Section, SectionHeader } from "@grasp-os/ui/components/section-header";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@grasp-os/ui/components/sheet";
import { Text } from "@grasp-os/ui/components/text";
import {
  EllipsisIcon,
  EyeIcon,
  GitCompareIcon,
  Icon,
  UndoIcon,
} from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { i18n } from "@lingui/core";
import { msg, plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link, useRouter } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

import { FileChanges } from "../apps/draft-changes.tsx";
import {
  ReleaseBadges,
  ReleaseDialog,
  ReleaseMenuItems,
} from "../apps/release-controls.tsx";
import type { ReleaseAction } from "../apps/release-controls.tsx";
import type { CoreConnection } from "../core/core-connection.ts";
import { loadFromCore } from "../core/load-from-core.tsx";
import type { Loaded } from "../core/load-from-core.tsx";
import { useCoreAction } from "../core/use-core-action.ts";
import { useCore } from "../core/use-core.ts";
import { decidesRequests } from "../decisions/decides-requests.ts";
import { readPeople } from "../directory.ts";
import { ErrorText } from "../errors/error-text.tsx";
import { formatList, formatSince } from "../format.ts";
import { LoadingLines, NotLoadedState } from "../frame/page-states.tsx";
import { askCore, isConflict, publishFailureText } from "./publish-errors.ts";
import { hasChanges, noChatWork, useDraft } from "./use-draft.ts";

// The history of an App or a workflow, in its settings, as two lists with
// one action, Restore. On top, the draft's checkpoints since the last
// publish, past any discard (the way back from one made by mistake), the
// newest five and more on Show more, each change its
// builders made to it (one per agent turn, one per person's edit): who,
// through Grasp's chat or by hand, when, and the files it touched, each to
// restore (and, for an App, to preview read-only in its workspace), and,
// while it changes anything, all of the draft to discard. Below, every published version,
// newest first: its label, the live one marked, who published
// it and when, and a menu to see what it changed against the version
// before it, preview an App's, or restore it as the draft
// (`versions.restore`), to publish again: nothing but a publish changes
// what is live. An admin revokes an App's release or holds it from the same menu
// (release-controls.tsx). Restoring and discarding name the draft's
// revision the person saw too. Apps and workflows have the one history.

const styles = stylex.create({
  history: { display: "grid", gap: space[8] },
  list: { display: "grid", gap: space[3] },
  // Show more and Show older versions as wide as their words, under a list.
  older: { justifySelf: "start" },
});

/** One more page of versions: core lists at most 100 at a time. */
const pageSize = 100;

/** One more page of checkpoints: core lists at most 50 at a time. */
const checkpointPageSize = 50;

/**
 * The checkpoints shown at first, so Versions stays in view under a busy
 * draft, and how many more each Show more adds.
 */
const checkpointsShown = 5;

/** Most files a checkpoint's line names before it counts the rest. */
const namedFiles = 3;

/** What a version is called: its label, or, never live, that it wasn't. */
const VersionName = ({ version }: { version: SubjectVersion }) =>
  version.label ?? <Trans>Not shared yet</Trans>;

/**
 * The version `version` was made from, to compare it with: an App's
 * parent, or a workflow's version before it; none for a first.
 */
const parentOf = (version: SubjectVersion): number | null => {
  if (version.kind === "app") {
    return version.parent;
  }
  return version.version > 1 ? version.version - 1 : null;
};

// -- Changes only its builders see ----------------------------------------

/**
 * What changing the draft from here asks the person to confirm. `revision`
 * is the draft's as the question opened, so a write made while it is open
 * is refused as a conflict, never lost.
 */
export type Asked = { revision: number } & (
  | { kind: "restore"; number: number }
  | { kind: "version"; version: number }
  | { kind: "discard" }
);

/**
 * Restores a checkpoint or a version as the draft, or discards the draft,
 * as `Asked`: `onChanged` once it did; the refusal otherwise, until `clear`,
 * in the words of `conflict`, where given, for a draft that moved. `change`
 * answers whether it did.
 */
export const useDraftChange = (
  subject: Subject,
  onChanged?: () => void,
  conflict?: string
) => {
  const core = useCore();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string>();
  const change = async (asked: Asked): Promise<boolean> => {
    setBusy(true);
    setFailure(undefined);
    const { revision } = asked;
    const done = await askCore(core, async (session) => {
      if (asked.kind === "restore") {
        await session.drafts.restore(subject, asked.number, revision);
      } else if (asked.kind === "version") {
        await session.versions.restore(subject, asked.version, revision);
      } else {
        await session.drafts.discard(subject, revision);
      }
    });
    setBusy(false);
    if (!done.ok) {
      setFailure(
        conflict !== undefined && isConflict(done.error)
          ? conflict
          : publishFailureText(done.error)
      );
      return false;
    }
    onChanged?.();
    return true;
  };
  return {
    busy,
    failure,
    change,
    clear: () => {
      setFailure(undefined);
    },
  };
};

/** Asks before restoring a checkpoint or a version, or discarding the draft. */
export const ConfirmChange = ({
  asked,
  onConfirm,
  onCancel,
}: {
  asked: Asked | undefined;
  onConfirm: (asked: Asked) => void;
  onCancel: () => void;
}) => {
  const { t } = useLingui();
  const discards = asked?.kind === "discard";
  const version = asked?.kind === "version";
  return (
    <AlertDialog
      onOpenChange={(open) => {
        if (!open) {
          onCancel();
        }
      }}
      open={asked !== undefined}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {discards ? t`Discard all unpublished changes?` : null}
            {version ? t`Make this version your draft?` : null}
            {!discards && !version ? t`Restore this earlier state?` : null}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {discards
              ? t`They go, for everyone who builds it. Its history in Settings keeps them, so you can bring them back.`
              : null}
            {version
              ? t`Your draft becomes this version, for everyone who builds it. Nothing your team uses changes until you publish.`
              : null}
            {!discards && !version
              ? t`Your changes go back to how they were then, for everyone who builds it. What came after stays in its history.`
              : null}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel />
          <AlertDialogAction
            onClick={() => {
              if (asked !== undefined) {
                onConfirm(asked);
              }
            }}
            variant={discards ? "destructive" : "default"}
          >
            {discards ? t`Discard changes` : t`Restore`}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
};

/** Who made a checkpoint, and how, as its line says it. */
const CheckpointTitle = ({
  checkpoint,
  name,
}: {
  checkpoint: DraftCheckpoint;
  name: string;
}) => {
  if (checkpoint.restoredFrom !== null) {
    return <Trans>{name} restored an earlier state</Trans>;
  }
  return checkpoint.chatId === null ? (
    <Trans>{name} edited it</Trans>
  ) : (
    <Trans>Grasp, in {name}&apos;s chat</Trans>
  );
};

/**
 * Who a checkpoint names, by their name when it is read: Grasp, a
 * product name, for one following a version a release before made live.
 */
const nameOf = (
  personId: string | null,
  people: ReadonlyMap<string, string> | undefined
): string =>
  personId === null ? "Grasp" : (people?.get(personId) ?? personId);

/** The files a checkpoint touched, a few by name and a count of the rest. */
const touchedText = (touched: readonly string[]): string => {
  const more = touched.length - namedFiles;
  return formatList(
    more > 0
      ? [
          ...touched.slice(0, namedFiles),
          plural(more, { one: "# more file", other: "# more files" }),
        ]
      : touched
  );
};

/** The checkpoints read so far, newest first, and people's names. */
interface CheckpointsRead {
  checkpoints: DraftCheckpoint[];
  people: ReadonlyMap<string, string>;
  /** Whether core holds older checkpoints than these, a page away. */
  older: boolean;
}

/**
 * Whether `older` goes on right after `newer`, with no checkpoint between:
 * a draft's checkpoints are numbered one after another.
 */
const follows = (
  newer: readonly DraftCheckpoint[],
  older: readonly DraftCheckpoint[]
): boolean =>
  older[0] === undefined || older[0].number === (newer.at(-1)?.number ?? 0) - 1;

/**
 * `read`'s checkpoints with `page`, the newest page read again, in place
 * of those it holds: a checkpoint never changes once written, so those
 * older than the page stay as read, and with them whether more are older,
 * while they go on right after it. Past a gap (more written since than a
 * page holds) they go, and Show more reads on from the page.
 */
const withNewest = (
  read: CheckpointsRead | undefined,
  page: readonly DraftCheckpoint[]
): Pick<CheckpointsRead, "checkpoints" | "older"> => {
  const full = page.length === checkpointPageSize;
  const oldest = page.at(-1)?.number ?? 0;
  const tail = full
    ? (read?.checkpoints ?? []).filter(({ number }) => number < oldest)
    : [];
  const kept = follows(page, tail) ? tail : [];
  return {
    checkpoints: [...page, ...kept],
    older: kept.length > 0 ? (read?.older ?? full) : full,
  };
};

/**
 * The draft's checkpoints: the newest page, read again at each of its
 * revisions, and older pages as the person asks for them (`readOlder`).
 */
const useCheckpoints = (subject: Subject, revision: number) => {
  const core = useCore();
  const { kind, id } = subject;
  const key = `${kind}:${id}`;
  const [read, setRead] = useState<{
    key: string;
    read: CheckpointsRead | "failed";
  }>();
  // Each of the subject it is of (`key`): an older page being read; one
  // that couldn't be read, which Show more reads again; and the newest
  // page that couldn't be read again, the checkpoints read before kept,
  // which Try again reads (`tried`).
  const [reading, setReading] = useState<string>();
  const [olderFailed, setOlderFailed] = useState<string>();
  const [newestFailed, setNewestFailed] = useState<string>();
  const [tried, setTried] = useState(0);
  useEffect(() => {
    let current = true;
    const load = async (): Promise<void> => {
      const found = await askCore(core, async (session) => {
        const [page, people] = await Promise.all([
          session.drafts.checkpoints({ kind, id }),
          readPeople(session),
        ]);
        return { page, people };
      });
      if (!current) {
        return;
      }
      if (!found.ok) {
        setNewestFailed(key);
        setRead((held) =>
          held?.key === key && typeof held.read === "object"
            ? held
            : { key, read: "failed" }
        );
        return;
      }
      setNewestFailed(undefined);
      setOlderFailed(undefined);
      const { page, people } = found.value;
      setRead((held) => ({
        key,
        read: {
          ...withNewest(
            held?.key === key && typeof held.read === "object"
              ? held.read
              : undefined,
            page
          ),
          people,
        },
      }));
    };
    void load();
    return () => {
      current = false;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- `revision` and `tried` say when to read again
  }, [core, kind, id, key, revision, tried]);
  const shown = read?.key === key ? read.read : undefined;
  const readOlder = async (): Promise<void> => {
    const oldest =
      typeof shown === "object" ? shown.checkpoints.at(-1)?.number : undefined;
    // One older page at a time: a second ask would read the same one.
    if (oldest === undefined || reading === key) {
      return;
    }
    setReading(key);
    const found = await askCore(
      core,
      async (session) => await session.drafts.checkpoints({ kind, id }, oldest)
    );
    setReading(undefined);
    setOlderFailed(found.ok ? undefined : key);
    if (!found.ok) {
      return;
    }
    setRead((held) => {
      if (held?.key !== key || typeof held.read !== "object") {
        return held;
      }
      // Whatever the newest page brought meanwhile stays; this page adds
      // only what is older than every checkpoint held, and only right
      // after them: one read past a gap the newest page left is dropped,
      // and the next Show more reads on from the checkpoints held.
      const last = held.read.checkpoints.at(-1)?.number ?? 0;
      const page = found.value.filter(({ number }) => number < last);
      if (!follows(held.read.checkpoints, page)) {
        return held;
      }
      return {
        key,
        read: {
          ...held.read,
          checkpoints: [...held.read.checkpoints, ...page],
          older: found.value.length === checkpointPageSize,
        },
      };
    });
  };
  return {
    read: shown,
    reading: reading === key,
    olderFailed: olderFailed === key,
    newestFailed: newestFailed === key,
    readOlder,
    again: () => {
      setTried((count) => count + 1);
    },
  };
};

/** One checkpoint: who, when and what; restored (an App's, seen) from here. */
const CheckpointItem = ({
  subject,
  checkpoint,
  name,
  latest,
  busy,
  onRestore,
}: {
  subject: Subject;
  checkpoint: DraftCheckpoint;
  name: string;
  latest: boolean;
  busy: boolean;
  onRestore: () => void;
}) => {
  const { t } = useLingui();
  return (
    <Item size="sm">
      <ItemContent>
        {/* Who and what on one line, as its title: a line of the content
            itself, so it is cut to the room the buttons leave, whole in
            its tooltip. */}
        <Text as="span" color="default" size="sm" truncate weight="medium">
          <CheckpointTitle checkpoint={checkpoint} name={name} />
          {checkpoint.touched.length === 0 ? null : (
            <Text as="span" color="muted" size="sm">
              {" · "}
              {touchedText(checkpoint.touched)}
            </Text>
          )}
        </Text>
        <ItemDescription>
          <time dateTime={checkpoint.createdAt}>
            {formatSince(checkpoint.createdAt)}
          </time>
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        {latest ? (
          <Badge>{t`Now`}</Badge>
        ) : (
          <>
            {subject.kind === "app" ? (
              <Button asChild size="sm" variant="ghost">
                <Link
                  params={{ app: subject.id }}
                  search={{ point: checkpoint.number }}
                  to="/apps/$app"
                >
                  <Icon icon={EyeIcon} />
                  {t`See it`}
                </Link>
              </Button>
            ) : null}
            <Button
              disabled={busy}
              onClick={onRestore}
              size="sm"
              variant="outline"
            >
              <Icon icon={UndoIcon} />
              {t`Restore`}
            </Button>
          </>
        )}
      </ItemActions>
    </Item>
  );
};

/**
 * The draft's checkpoints, the newest few and more on Show more, each to
 * restore, and, while it changes anything, discarding all of it; none
 * while it has neither.
 */
const DraftCheckpoints = ({
  draft,
  onChanged,
}: {
  draft: Draft;
  onChanged: () => void;
}) => {
  const { t } = useLingui();
  const { subject } = draft;
  const { read, reading, olderFailed, newestFailed, readOlder, again } =
    useCheckpoints(subject, draft.revision);
  const [shown, setShown] = useState(checkpointsShown);
  const [asked, setAsked] = useState<Asked>();
  const { busy, failure, change } = useDraftChange(
    subject,
    onChanged,
    t`Someone changed it meanwhile. Look at its history again, then try again.`
  );
  const { listed: checkpoints, complete } =
    typeof read === "object"
      ? listedCheckpoints(read.checkpoints)
      : { listed: [], complete: true };
  // An older page may add to the list: core has one, and the list goes on.
  const older = typeof read === "object" && read.older && !complete;
  const showMore = (): void => {
    const next = shown + checkpointsShown;
    setShown(next);
    // Too few read to show that many: the next page, while core has one.
    if (checkpoints.length < next && older) {
      void readOlder();
    }
  };
  const changing = hasChanges(draft);
  // While it changes something, the newest is the draft as it is.
  const [newest] = changing ? checkpoints : [];
  if (!changing && checkpoints.length === 0) {
    return null;
  }
  return (
    <Section aria-labelledby="draft-unpublished">
      <SectionHeader
        actions={
          changing ? (
            <Button
              disabled={busy}
              onClick={() => {
                setAsked({ kind: "discard", revision: draft.revision });
              }}
              size="sm"
              variant="outline"
            >
              <Icon icon={UndoIcon} />
              {t`Discard all unpublished changes`}
            </Button>
          ) : null
        }
        headingLevel={3}
        id="draft-unpublished"
        size="sm"
        title={t`Checkpoints`}
      />
      <ErrorText>{failure}</ErrorText>
      {read === undefined ? <LoadingLines lines={2} /> : null}
      {newestFailed ? (
        <>
          <ErrorText>{t`The history of your changes couldn't be read. Try again in a moment.`}</ErrorText>
          <Button
            onClick={again}
            size="sm"
            style={styles.older}
            variant="outline"
          >
            {t`Try again`}
          </Button>
        </>
      ) : null}
      {checkpoints.length === 0 ? null : (
        <Card padding="none">
          <ItemGroup separated>
            {checkpoints.slice(0, shown).map((checkpoint) => (
              <CheckpointItem
                key={String(checkpoint.number)}
                busy={busy}
                checkpoint={checkpoint}
                latest={checkpoint.number === newest?.number}
                name={nameOf(
                  checkpoint.personId,
                  typeof read === "object" ? read.people : undefined
                )}
                onRestore={() => {
                  setAsked({
                    kind: "restore",
                    number: checkpoint.number,
                    revision: draft.revision,
                  });
                }}
                subject={subject}
              />
            ))}
          </ItemGroup>
        </Card>
      )}
      {olderFailed ? (
        <ErrorText>{t`The history of your changes couldn't be read. Try again in a moment.`}</ErrorText>
      ) : null}
      {checkpoints.length > shown || older ? (
        <Button
          disabled={reading}
          onClick={showMore}
          size="sm"
          style={styles.older}
          variant="outline"
        >
          {t`Show more`}
        </Button>
      ) : null}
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
    </Section>
  );
};

/** The draft's checkpoints, followed as it is written. */
const Unpublished = ({ subject }: { subject: Subject }) => {
  const { draft, reread } = useDraft(subject, noChatWork);
  return draft === undefined ? null : (
    // Its own list, what it shows included, for each subject.
    <DraftCheckpoints
      key={`${subject.kind}:${subject.id}`}
      draft={draft}
      onChanged={reread}
    />
  );
};

// -- Published versions ----------------------------------------------------

/** What a version changed against the one it was made from, in a sheet. */
const VersionChanges = ({
  subject,
  version,
  onClose,
}: {
  subject: Subject;
  version: SubjectVersion;
  onClose: () => void;
}) => {
  const core = useCore();
  const [read, setRead] = useState<Loaded<FileDiff[]>>();
  // Counts the tries, so Try again reads it again.
  const [tried, setTried] = useState(0);
  const { kind, id } = subject;
  const parent = parentOf(version);
  useEffect(() => {
    const left = new AbortController();
    const load = async (): Promise<void> => {
      if (parent === null) {
        return;
      }
      const found = await loadFromCore(
        core,
        async (session) => {
          const diffs = await session.versions.diff(
            { kind, id },
            parent,
            version.version
          );
          // What Grasp generates (`server/_generated/`) isn't shown.
          return diffs.filter(({ path }) => !isGeneratedServerFile(path));
        },
        left.signal
      );
      if (!left.signal.aborted) {
        setRead(found);
      }
    };
    void load();
    return () => {
      left.abort();
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- `tried` says when to read again
  }, [core, kind, id, parent, version.version, tried]);
  return (
    <Sheet
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
      open
    >
      <SheetContent size="lg">
        <SheetHeader>
          <SheetTitle>
            <Trans>
              What <VersionName version={version} /> changed
            </Trans>
          </SheetTitle>
        </SheetHeader>
        <SheetBody>
          {read === undefined ? <LoadingLines lines={4} /> : null}
          {read !== undefined && read.state !== "ready" ? (
            <NotLoadedState
              again={() => {
                setTried(tried + 1);
              }}
              heading="h3"
              page={read}
            />
          ) : null}
          {read?.state === "ready" ? <FileChanges files={read.data} /> : null}
        </SheetBody>
      </SheetContent>
    </Sheet>
  );
};

/** A version's menu: its changes, its preview, restoring it, its release. */
const VersionMenu = ({
  subject,
  version,
  builds,
  release,
  disabled,
  onShowChanges,
  onRestore,
  onAsk,
  items,
}: {
  subject: Subject;
  version: SubjectVersion;
  builds: boolean;
  /** Its kind's own items, after Restore. */
  items: ReactNode;
  /** Its sealed release, for an admin; none for anyone else. */
  release: AppRelease | undefined;
  disabled: boolean;
  onShowChanges: () => void;
  /** Makes it the draft again, to publish as a new version. */
  onRestore: () => void;
  onAsk: (action: ReleaseAction) => void;
}) => {
  const { t } = useLingui();
  const { label } = version;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          aria-label={
            label === null
              ? t`Actions for the version not shared yet`
              : t`Actions for ${label}`
          }
          disabled={disabled}
          size="icon-sm"
          variant="ghost"
        >
          <Icon icon={EllipsisIcon} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {parentOf(version) === null ? null : (
          <DropdownMenuItem icon={GitCompareIcon} onSelect={onShowChanges}>
            {t`View changes`}
          </DropdownMenuItem>
        )}
        {builds && subject.kind === "app" ? (
          <DropdownMenuItem asChild icon={EyeIcon}>
            <Link
              params={{ app: subject.id }}
              search={{ version: version.version }}
              to="/apps/$app"
            >
              {t`See this version`}
            </Link>
          </DropdownMenuItem>
        ) : null}
        {builds && (release?.revokedAt ?? null) === null ? (
          <DropdownMenuItem icon={UndoIcon} onSelect={onRestore}>
            {t`Restore`}
          </DropdownMenuItem>
        ) : null}
        {items}
        {release === undefined ? null : (
          <>
            <DropdownMenuSeparator />
            <ReleaseMenuItems onAsk={onAsk} release={release} />
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

/** One published version, as the list shows it. */
const VersionItem = ({
  version,
  live,
  release,
  by,
  details,
  menu,
}: {
  version: SubjectVersion;
  live: boolean;
  release: AppRelease | undefined;
  /** Who published it, as the list names them; null when it is the reader. */
  by: string | null;
  /** What its kind says of it besides (`DraftHistory`'s `details`). */
  details: ReactNode;
  menu: ReactNode;
}) => {
  const { t } = useLingui();
  const since = formatSince(version.createdAt);
  return (
    <Item>
      <ItemContent>
        <ItemTitle>
          <VersionName version={version} />
        </ItemTitle>
        {details}
        <Text as="span" color="subtle" size="xs">
          {/* A version never live (the first of an App made from a
            blueprint) was made, not published. An App's version is shared
            with its team; a workflow's is published, and runs. When, set off
            by a dot, reads the same whether it is a time ("11:25 AM") or how
            long ago. */}
          {version.label === null && by === null ? (
            <Trans>
              You created it · <time dateTime={version.createdAt}>{since}</time>
            </Trans>
          ) : null}
          {version.label === null && by !== null ? (
            <Trans>
              {by} created it ·{" "}
              <time dateTime={version.createdAt}>{since}</time>
            </Trans>
          ) : null}
          {version.label !== null && version.kind === "app" && by === null ? (
            <Trans>
              You shared it · <time dateTime={version.createdAt}>{since}</time>
            </Trans>
          ) : null}
          {version.label !== null && version.kind === "app" && by !== null ? (
            <Trans>
              {by} shared it · <time dateTime={version.createdAt}>{since}</time>
            </Trans>
          ) : null}
          {version.label !== null &&
          version.kind === "workflow" &&
          by === null ? (
            <Trans>
              You published it ·{" "}
              <time dateTime={version.createdAt}>{since}</time>
            </Trans>
          ) : null}
          {version.label !== null &&
          version.kind === "workflow" &&
          by !== null ? (
            <Trans>
              {by} published it ·{" "}
              <time dateTime={version.createdAt}>{since}</time>
            </Trans>
          ) : null}
        </Text>
      </ItemContent>
      <ItemActions>
        {live ? (
          <Badge variant="success">
            {version.kind === "app"
              ? t`Your team has this one`
              : t({ message: "Live", context: "how a workflow stands" })}
          </Badge>
        ) : null}
        {release === undefined ? null : <ReleaseBadges release={release} />}
        {menu}
      </ItemActions>
    </Item>
  );
};

/** What the versions list knows of the subject and the reader. */
interface VersionsOf {
  subject: Subject;
  /** The version live now; null before the first. */
  live: number | null;
  /** Whether the reader builds it: previews, restores. */
  builds: boolean;
  identity: Pick<Identity, "userId" | "role">;
  /** What its kind says of a version besides, under its line. */
  renderDetails?: ((version: SubjectVersion) => ReactNode) | undefined;
  /** What its kind does with a version besides, in its menu: a workflow's source. */
  renderMenuItems?: ((version: SubjectVersion) => ReactNode) | undefined;
}

/**
 * The versions as read, newest first, with what each changed, and rolling
 * back for a builder, and an App's releases, revoked or held, for an
 * admin.
 */
const VersionsView = ({
  subject,
  live,
  builds,
  identity,
  renderDetails,
  renderMenuItems,
  versions,
  releases,
  people,
  next,
  more = false,
  onMore,
  onRelease,
}: VersionsOf & {
  versions: readonly SubjectVersion[];
  /** Each sealed version's release, by version: read for admins only. */
  releases: ReadonlyMap<number, AppRelease>;
  /** People's names, by ID. */
  people: ReadonlyMap<string, string>;
  /** Where an older page starts; null once every version is listed. */
  next: number | null;
  /** An older page is being read. */
  more?: boolean;
  onMore: () => void;
  /** A release as core answered a change to it. */
  onRelease: (release: AppRelease) => void;
}) => {
  const { t } = useLingui();
  const router = useRouter();
  const { busy: asking, failure: askFailure, run } = useCoreAction();
  const {
    busy: moving,
    failure: moveFailure,
    change,
  } = useDraftChange(
    subject,
    undefined,
    t`Someone changed it meanwhile. Look at its history again, then try again.`
  );
  const busy = asking || moving;
  const failure = askFailure ?? moveFailure;
  /** A version to restore as the draft, over the draft's revision then. */
  const [restoring, setRestoring] = useState<Asked>();
  const [asked, setAsked] = useState<ReleaseAction | null>(null);
  const [showing, setShowing] = useState<SubjectVersion>();
  // An App's admins revoke and hold its releases from the menu too.
  const acts = builds || (subject.kind === "app" && decidesRequests(identity));
  const askRestore = (version: number): void => {
    void run(async (session) => {
      const draft = await session.drafts.get(subject);
      setRestoring({ kind: "version", version, revision: draft.revision });
    });
  };
  // Read again though it was refused: what moved meanwhile shows.
  const restore = async (confirmed: Asked): Promise<void> => {
    await change(confirmed);
    await router.invalidate({ sync: true });
  };
  if (versions.length === 0) {
    return (
      <Text color="muted">
        {t`Nothing shared yet: the first time you share it shows here.`}
      </Text>
    );
  }
  return (
    <div {...stylex.props(styles.list)}>
      <ErrorText>{failure}</ErrorText>
      <ItemGroup separated>
        {versions.map((each) => (
          <VersionItem
            key={String(each.version)}
            by={
              each.author === identity.userId
                ? null
                : (people.get(each.author) ?? each.author)
            }
            details={renderDetails?.(each)}
            live={each.version === live}
            menu={
              acts ? (
                <VersionMenu
                  builds={builds}
                  disabled={busy}
                  items={renderMenuItems?.(each)}
                  onAsk={setAsked}
                  onRestore={() => {
                    askRestore(each.version);
                  }}
                  onShowChanges={() => {
                    setShowing(each);
                  }}
                  release={releases.get(each.version)}
                  subject={subject}
                  version={each}
                />
              ) : null
            }
            release={releases.get(each.version)}
            version={each}
          />
        ))}
      </ItemGroup>
      {next === null ? null : (
        <Button
          disabled={more}
          onClick={onMore}
          size="sm"
          style={styles.older}
          variant="outline"
        >
          {t`Show older versions`}
        </Button>
      )}
      <ConfirmChange
        asked={restoring}
        onCancel={() => {
          setRestoring(undefined);
        }}
        onConfirm={(confirmed) => {
          setRestoring(undefined);
          void restore(confirmed);
        }}
      />
      {showing === undefined ? null : (
        <VersionChanges
          onClose={() => {
            setShowing(undefined);
          }}
          subject={subject}
          version={showing}
        />
      )}
      {asked === null || subject.kind !== "app" ? null : (
        <ReleaseDialog
          action={asked}
          alike={(releases.get(asked.version)?.alike ?? []).map(
            (version) =>
              versions.find((each) => each.version === version)?.label ??
              i18n._(msg`version ${version}`)
          )}
          app={subject.id}
          label={
            versions.find(({ version }) => version === asked.version)?.label ??
            null
          }
          onChanged={onRelease}
          onClose={() => {
            setAsked(null);
          }}
        />
      )}
    </div>
  );
};

/**
 * The releases of a page of an App's versions, from before `before`, for
 * an admin; none for anyone else, nor for a workflow, which has none. A
 * refusal stays one: unknown releases aren't shown as none.
 */
const releasesOf = async (
  core: Pick<CoreConnection, "withSession">,
  subject: Subject,
  admin: boolean,
  before: number | undefined,
  left?: AbortSignal
): Promise<Loaded<AppRelease[]>> => {
  if (!admin || subject.kind !== "app") {
    return { state: "ready", data: [] };
  }
  return await loadFromCore(
    core,
    async (session) => await session.apps.releases.list(subject.id, before),
    left
  );
};

/** The versions, read when History opens, a page at a time. */
const Published = (of: VersionsOf) => {
  const { subject, live, identity } = of;
  const { kind, id } = subject;
  const core = useCore();
  const [pages, setPages] = useState<Loaded<SubjectVersion[]>[]>([]);
  const [people, setPeople] = useState<ReadonlyMap<string, string>>(new Map());
  // The releases' reads, a page at a time, kept to show one that failed.
  const [releaseReads, setReleaseReads] = useState<Loaded<AppRelease[]>[]>([]);
  const [reading, setReading] = useState(false);
  // Counts the tries, so Try again reads the newest page again.
  const [tried, setTried] = useState(0);
  // The newest page's read, aborted as the next starts: an older page read
  // under it is dropped then, as it continues pages that are gone.
  const newest = useRef<AbortController | null>(null);
  const [releases, setReleases] = useState<ReadonlyMap<number, AppRelease>>(
    new Map()
  );
  const admin = decidesRequests(identity);
  const keep = (read: readonly AppRelease[]): void => {
    setReleases((held) => {
      const next = new Map(held);
      for (const release of read) {
        next.set(release.version, release);
      }
      return next;
    });
  };
  // The newest page again whenever the live version moves.
  useEffect(() => {
    const left = new AbortController();
    newest.current = left;
    const read = async (): Promise<void> => {
      const [loaded, found, named] = await Promise.all([
        loadFromCore(
          core,
          async (session) => await session.versions.list({ kind, id }),
          left.signal
        ),
        releasesOf(core, { kind, id }, admin, undefined, left.signal),
        loadFromCore(core, readPeople, left.signal),
      ]);
      if (!left.signal.aborted) {
        setReading(false);
        setPages([loaded]);
        setReleaseReads([found]);
        setPeople(named.state === "ready" ? named.data : new Map());
        setReleases(
          new Map(
            (found.state === "ready" ? found.data : []).map((release) => [
              release.version,
              release,
            ])
          )
        );
      }
    };
    void read();
    return () => {
      left.abort();
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- `live` and `tried` say when to read again
  }, [admin, kind, id, core, live, tried]);
  const [first] = pages;
  if (first === undefined) {
    return <LoadingLines lines={3} />;
  }
  const failed = [...pages, ...releaseReads].find(
    (page) => page.state !== "ready"
  );
  if (failed !== undefined) {
    return (
      <NotLoadedState
        again={() => {
          setTried(tried + 1);
        }}
        heading="h3"
        page={failed}
      />
    );
  }
  const versions = pages.flatMap((page) =>
    page.state === "ready" ? page.data : []
  );
  const last = pages.at(-1);
  const oldest = versions.at(-1)?.version ?? null;
  const full = last?.state === "ready" && last.data.length === pageSize;
  const more = async (): Promise<void> => {
    // One older page at a time: a second click would read the same one.
    if (oldest === null || reading) {
      return;
    }
    const under = newest.current?.signal;
    setReading(true);
    const [loaded, read] = await Promise.all([
      loadFromCore(
        core,
        async (session) => await session.versions.list({ kind, id }, oldest),
        under
      ),
      releasesOf(core, { kind, id }, admin, oldest, under),
    ]);
    // The newest page was read again meanwhile: this page followed pages
    // that are gone, and the list goes on from the new one instead.
    if (under?.aborted === true) {
      return;
    }
    setPages((held) => [...held, loaded]);
    setReleaseReads((held) => [...held, read]);
    if (read.state === "ready") {
      keep(read.data);
    }
    setReading(false);
  };
  return (
    <VersionsView
      {...of}
      more={reading}
      next={full ? oldest : null}
      onMore={() => {
        void more();
      }}
      onRelease={(release) => {
        keep([release]);
        // Others holding the same code were revoked with it: read again.
        if ((releases.get(release.version)?.alike.length ?? 0) > 0) {
          setTried(tried + 1);
        }
      }}
      people={people}
      releases={releases}
      versions={versions}
    />
  );
};

/**
 * History, an App's or a workflow's: the changes only its builders see,
 * for them, while it has any, then its published versions.
 */
export const DraftHistory = (of: VersionsOf) => {
  const { t } = useLingui();
  return (
    <div {...stylex.props(styles.history)}>
      {of.builds ? <Unpublished subject={of.subject} /> : null}
      <Section aria-labelledby="draft-published">
        <SectionHeader
          headingLevel={3}
          id="draft-published"
          size="sm"
          title={t`Versions`}
        />
        <Card padding="none">
          <Published {...of} />
        </Card>
      </Section>
    </div>
  );
};
