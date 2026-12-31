import type { AppReview } from "@grasp-os/shared/app-review";
import type { App } from "@grasp-os/shared/apps";
import type { DraftProblem } from "@grasp-os/shared/drafts";
import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
} from "@grasp-os/ui/components/alert";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import { Card } from "@grasp-os/ui/components/card";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@grasp-os/ui/components/collapsible";
import { CopyButton } from "@grasp-os/ui/components/copy-button";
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@grasp-os/ui/components/dropdown-menu";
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
import {
  Popover,
  PopoverAnchor,
  PopoverClose,
  PopoverContent,
  PopoverDescription,
  PopoverFooter,
  PopoverHeader,
  PopoverTitle,
} from "@grasp-os/ui/components/popover";
import { Spinner } from "@grasp-os/ui/components/spinner";
import { Text } from "@grasp-os/ui/components/text";
import {
  markScrollEdges,
  useScrollEdges,
} from "@grasp-os/ui/hooks/use-scroll-edges";
import {
  ArrowLeftIcon,
  ArrowUpRightIcon,
  CircleCheckIcon,
  DatabaseIcon,
  EllipsisIcon,
  GlobeIcon,
  Icon,
  KeyIcon,
  PencilIcon,
  SparklesIcon,
  TriangleAlertIcon,
  UsersIcon,
  XIcon,
} from "@grasp-os/ui/lib/icons";
import {
  fadeIn,
  focusRingInset,
  scrollbarHidden,
  visuallyHidden,
} from "@grasp-os/ui/lib/styles";
import { colors, font, media, space } from "@grasp-os/ui/lib/tokens.stylex";
import type { I18n } from "@lingui/core";
import { plural } from "@lingui/core/macro";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { ReactElement, ReactNode, RefObject } from "react";

import { linkAddress } from "../apps/app-own-link.tsx";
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
import {
  useShownEnv,
  useWorkspaceSearch,
  versionSearch,
} from "../apps/workspace-search.ts";
import { notLoadedText } from "../core/load-from-core.tsx";
import { formatList } from "../format.ts";
import {
  PartRow,
  PublishAnswers,
  PublishFacts,
  PublishNotes,
  PublishStarts,
  PublishUses,
  usePartTitles,
  useUnfilled,
  waitsForApproval,
} from "../workflows/publish-facts.tsx";
import type {
  PublishPart,
  PublishedWorkflow,
} from "../workflows/publish-facts.tsx";
import { CutLine } from "./cut-line.tsx";
import { ConfirmChange } from "./draft-history.tsx";
import type { Asked } from "./draft-history.tsx";
import type { Publishable, Review } from "./publish-review.ts";
import type { Shared } from "./share-dialog.tsx";
import { memberNames, membersKnown } from "./sharing.tsx";
import type { MembersRead } from "./sharing.tsx";
import { UnsavedNote } from "./unsaved-note.tsx";
import type { DraftUnread } from "./use-draft.ts";

// Publish, hanging off its button at the end of the bar of an App's
// workspace and of a workflow's page (share-with-team.tsx), as Share hangs
// off its own: where it stands, an App's address and who can open it, how
// the check of its changes stands with what stops them, and Publish, with
// Discard opposite once a live version is there to go back to: it asks first,
// over the panel, which closes once they are gone.
// An App's Address and Who can open it each lead to their own dialog. What
// starts a workflow, what it uses and who can open it open in the panel itself
// (`PartHead`), set there as in its settings, with the way back to Publish,
// which Escape takes too. On Publish itself, Escape, a
// press outside and its button close it, and a workflow's has Close, as
// Share. On a phone a workflow's is a sheet along the bottom instead, as
// starting a run is (workflows/start-run.tsx): Damsko's Dialog, with the same
// rows. Never Cancel: closing it doesn't stop a publish under way.

/** How far what is cut off above a workflow's Publish fades out. */
const FADE = space["8"];

const styles = stylex.create({
  anchor: { display: "inline-flex", flexShrink: 0 },
  // As tall as the window has room for before it scrolls, as Share.
  popover: {
    width: "min(24rem, calc(100vw - 2rem))",
    maxHeight: "min(40rem, var(--available-height, 40rem))",
  },
  // A workflow's says more, so it takes all the room the window has, and
  // passes that on to what it holds: UI SDK's own measure isn't inherited.
  tall: {
    "--publish-room": "var(--available-height, 40rem)",
    maxHeight: "var(--available-height, 40rem)",
  },
  // A part of the workflow open in it: as wide as its forms and rows ask.
  partPanel: { width: "min(30rem, calc(100vw - 2rem))" },
  filesPanel: { width: "min(34rem, calc(100vw - 2rem))" },
  part: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    rowGap: space[6],
  },
  // Its sheet has no foot under it, so what it holds keeps clear of the edge.
  sheetPart: { marginBlockEnd: space[6] },
  // As tall as the panel less its padding: only what scrolls gives way.
  rows: {
    display: "flex",
    flexDirection: "column",
    rowGap: space[4],
    minWidth: 0,
    maxHeight: `calc(var(--publish-room) - 2 * ${space.popoverPadding})`,
  },
  scroll: {
    // Where hardly any room is left, the whole panel scrolls instead.
    minHeight: "3rem",
    overflowY: "auto",
    overscrollBehavior: "contain",
    // Room for a focus ring at the edge that clips it.
    margin: `calc(-1 * ${space[2]})`,
    padding: space[2],
    // More below fades out there, and what takes focus stops clear of it.
    scrollPaddingBlockEnd: FADE,
    maskImage: {
      default: null,
      ":is([data-under-end])": {
        default: `linear-gradient(to bottom, black calc(100% - ${FADE}), transparent)`,
        [media.forcedColors]: "none",
      },
    },
  },
  scrolled: { display: "grid", rowGap: space[4], minWidth: 0 },
  // Holds the title only a screen reader reads: the eye has the button above.
  header: { position: "relative" },
  status: { display: "flex", alignItems: "center", gap: space[2] },
  heading: { flexGrow: 1, minWidth: 0 },
  // The way back's round button on the content's edge, its arrow level with the title.
  back: {
    marginBlock: `calc(-1 * ${space[1]})`,
    marginInlineStart: `calc(-1 * ${space[2]})`,
  },
  // Its round end on the content's edge, without making the row taller.
  more: { marginBlock: `calc(-1 * ${space[1]})` },
  stack: { display: "grid", gap: space[3], minWidth: 0 },
  changes: { display: "grid", minWidth: 0 },
  // Where it stands and what that means, close together as in the popover.
  standing: { display: "grid", gap: space[2], minWidth: 0 },
  // On a line of its own under what where it stands means.
  waits: { display: "block" },
  // A line of its own over the sheet's Publish, which stays in sight.
  failure: { width: "100%" },
  // Always there, so a change in it is said; with nothing to say it takes no gap.
  said: {
    display: "block",
    marginBlockStart: { default: null, ":empty": `calc(-1 * ${space[3]})` },
  },
  // How the check stands, on the line of the card's own icons and words.
  check: {
    display: "flex",
    alignItems: "center",
    gap: space[2],
    paddingInline: space[1],
  },
  passed: { display: "inline-flex", color: colors.success },
  blocked: { display: "inline-flex", color: colors.warning },
  problems: {
    display: "grid",
    gap: space[1],
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  problem: { display: "grid", minWidth: 0 },
  where: { fontFamily: font.mono },
  // Discard at the start of the foot, its word on the content's edge, and
  // Publish at its end. In a phone's sheet the two share the foot's width.
  discard: {
    marginInlineStart: `calc(-1 * ${space[3]})`,
    marginInlineEnd: "auto",
  },
  sheetDiscard: { marginInlineStart: 0 },
});

/** Whether `part` needs more room than the others: a live version's permissions and files do. */
const needsRoom = (part: PublishPart, live: number | null): boolean =>
  part === "files" && live !== null;

/** Whether publishing changes the App's records, as the popover says once. */
const changesData = (changes: AppReview, i18n: I18n): boolean =>
  (changes.plan === null ? 0 : planLines(changes.plan, i18n).length) > 0 ||
  (changes.migrations?.length ?? 0) > 0;

/** What stops the changes being published, the first few, and the way to fix it: by hand where a field is empty, else with Grasp. */
const Problems = ({
  problems,
  workflow,
  onFix,
}: {
  problems: readonly DraftProblem[];
  workflow: PublishedWorkflow | undefined;
  onFix: () => void;
}) => {
  const { t } = useLingui();
  // The fields a workflow's steps still need, said by their names.
  const unfilled = useUnfilled(workflow?.draft);
  const wordsOf = ({ at }: DraftProblem): string | undefined =>
    at === null ? undefined : unfilled.get(at);
  const fills = problems.some((problem) => wordsOf(problem) !== undefined);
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
        <ul aria-label={t`Problems`} {...stylex.props(styles.problems)}>
          {shown.map((problem, index) => {
            const { at, line, message } = problem;
            const words = wordsOf(problem);
            return (
              // A problem has no ID, and the same message may come twice.
              <li key={index} {...stylex.props(styles.problem)}>
                {at === null || words !== undefined ? null : (
                  <Text as="span" color="muted" size="xs">
                    <span {...stylex.props(styles.where)}>
                      {line === null ? at : `${at}:${line}`}
                    </span>
                  </Text>
                )}
                <Text as="span" size="xs">
                  {words ?? message}
                </Text>
              </li>
            );
          })}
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
        {fills ? (
          <Button onClick={workflow?.onFill} size="xs">
            {t`Fill in the steps`}
          </Button>
        ) : null}
        <Button onClick={onFix} size="xs" variant="outline">
          <Icon icon={SparklesIcon} />
          {t`Fix with Grasp`}
        </Button>
      </AlertAction>
    </Alert>
  );
};

/** Why the changes' check says nothing yet, and checking them again. */
const CheckAgain = ({
  children,
  onAgain,
}: {
  children: ReactNode;
  onAgain: () => void;
}) => {
  const { t } = useLingui();
  return (
    <Alert variant="destructive">
      <AlertTitle>{children}</AlertTitle>
      <AlertAction>
        <Button onClick={onAgain} size="xs" variant="outline">
          {t`Try again`}
        </Button>
      </AlertAction>
    </Alert>
  );
};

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

/** What an App's changes are, in a few words: how many of what. */
const changeSummary = (changes: AppReview): string =>
  formatList(
    groupOrder.flatMap((group) => {
      const count = changes.files.filter(
        ({ path }) => groupOf(path) === group
      ).length;
      return count === 0 ? [] : [groupCount(group, count)];
    })
  );

/** Everything an App's changes hold, folded away under how many of what. */
const Summary = ({ changes }: { changes: AppReview }) => {
  const { t } = useLingui();
  return (
    <Collapsible>
      <CollapsibleTrigger>
        <span {...stylex.props(styles.changes)}>
          {t`What changes`}
          <Text as="span" color="muted" size="xs">
            {changeSummary(changes)}
          </Text>
        </span>
      </CollapsibleTrigger>
      <CollapsibleContent>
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

/** What applies to the changes being published: an App's notes, and what stops them. */
const ChangesNotes = ({
  review,
  workflow,
  onFix,
}: {
  review: Review;
  workflow: PublishedWorkflow | undefined;
  onFix: () => void;
}) => (
  <>
    {review.app === null ? null : <AppNotes changes={review.app} />}
    {review.passed || review.problems.length === 0 ? null : (
      <Problems onFix={onFix} problems={review.problems} workflow={workflow} />
    )}
  </>
);

/** What a live App's version offers besides publishing: to see it. */
const LiveMenu = ({
  app,
  isShown,
  onLeave,
}: {
  app: string;
  /** Whether it has a live version that opens. */
  isShown: boolean;
  onLeave: () => void;
}) => {
  const { t } = useLingui();
  const held = useWorkspaceSearch();
  const env = useShownEnv();
  if (
    !isShown ||
    (env === "live" && held.point === undefined && held.version === undefined)
  ) {
    return null;
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          aria-label={t`More`}
          size="icon-xs"
          style={styles.more}
          variant="ghost"
        >
          <Icon icon={EllipsisIcon} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem asChild icon={ArrowUpRightIcon} onSelect={onLeave}>
          <Link
            params={{ app }}
            search={versionSearch(held, "live")}
            to="/apps/$app"
          >
            {t`View live app`}
          </Link>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

/** Closes a workflow's panel, as Share's does. */
const ClosePanel = () => {
  const { t } = useLingui();
  return (
    <PopoverClose asChild>
      <Button
        aria-label={t`Close`}
        size="icon-sm"
        style={styles.more}
        variant="ghost"
      >
        <Icon icon={XIcon} />
      </Button>
    </PopoverClose>
  );
};

/** Where it stands: the words after the dot, what they mean, and the dot. */
const useStanding = (
  { subject, live, liveLabel }: Shared,
  {
    changing,
    asIs,
    known,
  }: {
    changing: boolean;
    asIs: boolean;
    /** Whether its draft was read: until then, nothing is said of its changes. */
    known: boolean;
  }
): { heading: string; says: string; tone: "success" | "warning" } => {
  const { t } = useLingui();
  if (live === null) {
    let says = t`Your changes go live for everyone it is shared with.`;
    if (subject.kind === "workflow") {
      // Not whom it reaches, which Who can use it says, nor that it runs.
      says = t`Publishing makes this version live. It doesn’t start a run.`;
    } else if (asIs) {
      says = t`Everyone it is shared with can open it once it is published.`;
    }
    return { heading: t`Not published`, says, tone: "warning" };
  }
  if (asIs) {
    // The version live, which a Grasp update left unable to open.
    return {
      heading: t`Live version can't open`,
      says: t`After a Grasp update your team's version no longer opens. Publishing it again as it is puts it back.`,
      tone: "warning",
    };
  }
  const version = live;
  const named = liveLabel ?? t`Version ${version}`;
  return changing
    ? {
        heading: t`Unpublished changes`,
        says: t`${named} stays live until you publish.`,
        tone: "warning",
      }
    : {
        heading: t({ message: "Live", context: "where an App stands" }),
        says: known
          ? t`Nothing has changed since ${named} went live.`
          : t`${named} stays live until you publish.`,
        tone: "success",
      };
};

/** An App's own address, to copy or change, or to add. */
const AddressRow = ({
  link,
  onLink,
}: {
  link: string | null;
  onLink: () => void;
}) => {
  const { t } = useLingui();
  return (
    <Item size="xs">
      <ItemMedia>
        <Icon icon={GlobeIcon} />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>{t`Address`}</ItemTitle>
        <ItemDescription>
          {link === null ? (
            t`No address yet`
          ) : (
            <CutLine>{`${window.location.host}/${link}`}</CutLine>
          )}
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        {link === null ? (
          <Button onClick={onLink} size="xs" variant="outline">
            {t`Add address`}
          </Button>
        ) : (
          <>
            <CopyButton
              aria-label={t`Copy address`}
              size="icon-xs"
              value={linkAddress(link)}
            />
            <Button
              aria-label={t`Change the link /${link}`}
              onClick={onLink}
              size="icon-xs"
              variant="ghost"
            >
              <Icon icon={PencilIcon} />
            </Button>
          </>
        )}
      </ItemActions>
    </Item>
  );
};

/**
 * Who can open it (a workflow: use it, as its Settings say), by name, the
 * whole row leading to Share. While that is
 * read, or read again, it says so, as it may have been shared elsewhere
 * since, and where it couldn't be, that, with a way to read it again
 * (`onRead`): never that nobody can. Read again, it leads on all the same, so
 * focus on it stays.
 */
const AccessRow = ({
  title,
  members: read,
  onRead,
  onShare,
}: {
  title: string;
  members: MembersRead;
  onRead: () => void;
  onShare: () => void;
}) => {
  const { t } = useLingui();
  const reading = read === undefined || read.reading === true;
  const members = membersKnown(read);
  if (members === undefined) {
    return (
      <Item size="xs">
        <ItemMedia>
          <Icon icon={UsersIcon} />
        </ItemMedia>
        <ItemContent>
          <ItemTitle>{title}</ItemTitle>
          <ItemDescription>
            {reading ? t`Loading…` : t`Couldn't be read just now`}
          </ItemDescription>
        </ItemContent>
        {reading ? null : (
          <ItemActions>
            <Button onClick={onRead} size="xs" variant="outline">
              {t`Try again`}
            </Button>
          </ItemActions>
        )}
      </Item>
    );
  }
  const who = memberNames(members);
  const named = who.length === 0 ? t`Only its builders` : formatList(who);
  return (
    <PartRow icon={UsersIcon} onOpen={onShare} part="sharing" title={title}>
      <CutLine>{reading ? t`Loading…` : named}</CutLine>
    </PartRow>
  );
};

/**
 * How the changes' check stands, in a line that is said as it changes.
 * Empty with nothing new to check, which says no more than the heading, or
 * while why the check couldn't be read or finished stands under it.
 */
const CheckLine = ({
  publishable: { changing, read, review, unfinished, unsaved },
  running,
  asIs,
  reading,
}: {
  publishable: Publishable;
  running: boolean;
  /** Whether the draft is being read, with none to say anything of yet. */
  reading: boolean;
  /** Whether a version is published as it is, with no changes to check (`versionToPublish`). */
  asIs: boolean;
}): ReactElement | null => {
  const { t } = useLingui();
  const line = (mark: ReactNode, words: string): ReactElement => (
    <span {...stylex.props(styles.check)}>
      {mark}
      <Text as="span" color="secondary" size="sm">
        {words}
      </Text>
    </span>
  );
  if (running) {
    return line(<Spinner />, t`Grasp is still working on it…`);
  }
  if (unsaved !== undefined) {
    return unsaved.state === "saving" ? line(<Spinner />, t`Saving…`) : null;
  }
  if (reading) {
    return line(<Spinner />, t`Loading…`);
  }
  if (unfinished) {
    return null;
  }
  if (changing && review === undefined) {
    return read?.state === "failed" ? null : line(<Spinner />, t`Checking it…`);
  }
  if (review?.passed === false) {
    return line(
      <span {...stylex.props(styles.blocked)}>
        <Icon icon={TriangleAlertIcon} />
      </span>,
      t`Something to fix first`
    );
  }
  return changing || asIs
    ? line(
        <span {...stylex.props(styles.passed)}>
          <Icon icon={CircleCheckIcon} />
        </span>,
        t`Checks passed`
      )
    : null;
};

/**
 * The panel's rows. A workflow's (`pinned`) keep `foot`, Publish, or `head`,
 * the way back from a part of it, in sight however small the window, and what
 * is between scrolls; an App's scroll whole, as any popover's. What
 * scrolls is a stop of its own for the keyboard, named `label`, only while
 * there is more of it than shows.
 */
const PanelRows = ({
  label,
  pinned,
  head,
  foot,
  children,
}: {
  /** What the rows are, as what scrolls is called. */
  label: string;
  pinned: boolean;
  head?: ReactNode;
  foot?: ReactNode;
  children: ReactNode;
}) => {
  const [overflows, setOverflows] = useState(false);
  const edges = useScrollEdges({
    axis: "block",
    onChange: (found, element) => {
      markScrollEdges(found, element);
      setOverflows(found.overflows);
    },
  });
  return pinned ? (
    <div {...stylex.props(styles.rows)}>
      {head}
      <div
        ref={edges}
        {...(overflows
          ? { "aria-label": label, role: "region", tabIndex: 0 }
          : {})}
        {...stylex.props(styles.scroll, scrollbarHidden, focusRingInset)}
      >
        <div {...stylex.props(styles.scrolled)}>{children}</div>
      </div>
      {foot}
    </div>
  ) : (
    <>
      {children}
      {foot}
    </>
  );
};

/** The head of a part open in the panel: the way back to Publish, which takes focus as it opens, and what the part is. */
const PartHead = ({
  title,
  onBack,
  children,
}: {
  title: ReactNode;
  onBack: () => void;
  /** What stands at its end: Close, where the panel has none of its own. */
  children?: ReactNode;
}) => {
  const { t } = useLingui();
  const back = useRef<HTMLButtonElement>(null);
  // The row pressed went with Publish's own rows.
  useEffect(() => {
    back.current?.focus();
  }, []);
  return (
    <div {...stylex.props(styles.status)}>
      <Button
        aria-label={t({ message: "Back", context: "to the step before" })}
        onClick={onBack}
        ref={back}
        size="icon-sm"
        style={styles.back}
        // Focus lands here, and a tooltip open on it would take the first Escape.
        tooltip={false}
        variant="ghost"
      >
        <Icon icon={ArrowLeftIcon} />
      </Button>
      <div {...stylex.props(styles.heading)}>{title}</div>
      {children}
    </div>
  );
};

/**
 * Takes focus back to the row that opened a part (`PartRow`) once Publish's
 * own rows (`rows`) stand again in its place; a panel closed on a part and opened
 * again starts as any does.
 */
const useReturnToRow = (
  rows: RefObject<HTMLDivElement | null>,
  part: PublishPart | undefined,
  open: boolean
): void => {
  const left = useRef<PublishPart>(undefined);
  const moved = useEffectEvent(
    (to: PublishPart | undefined, shown: boolean) => {
      const from = left.current;
      left.current = shown ? to : undefined;
      if (!shown || to !== undefined || from === undefined) {
        return;
      }
      rows.current
        ?.querySelector<HTMLElement>(`[data-publish-part="${from}"]`)
        ?.focus();
    }
  );
  useEffect(() => {
    moved(part, open);
  }, [part, open]);
};

/**
 * Discards the draft's changes once the person confirms, over the panel:
 * Cancel comes back to it, and so does a refusal, which it says. What is
 * discarded is the draft as it was when they were asked (`Asked`), and the
 * question goes once it can't be discarded any more. The question is drawn
 * while the button isn't too, so focus goes from it to what is next to where
 * the button was.
 */
const Discard = ({
  revision,
  offered,
  disabled,
  discarding,
  sheet,
  onDiscard,
}: {
  /** The draft's, as read last; none while it is read. */
  revision: number | undefined;
  /** Whether there are changes to discard, over a live version. */
  offered: boolean;
  disabled: boolean;
  discarding: boolean;
  sheet: boolean;
  onDiscard: (confirmed: Asked) => void;
}) => {
  const { t } = useLingui();
  const [asked, setAsked] = useState<Asked>();
  const off = disabled || !offered || revision === undefined;
  // Taken back for good: it isn't asked again by itself once it can be.
  if (off && asked !== undefined) {
    setAsked(undefined);
  }
  return (
    <>
      {offered ? (
        <Button
          disabled={off}
          onClick={() => {
            if (revision !== undefined) {
              setAsked({ kind: "discard", revision });
            }
          }}
          size="sm"
          status={discarding ? "loading" : "idle"}
          style={[styles.discard, sheet && styles.sheetDiscard]}
          variant="ghost"
        >
          {t`Discard`}
        </Button>
      ) : null}
      <ConfirmChange
        asked={asked}
        onCancel={() => {
          setAsked(undefined);
        }}
        onConfirm={(confirmed) => {
          setAsked(undefined);
          onDiscard(confirmed);
        }}
      />
    </>
  );
};

/** What Publish takes from the bar. */
interface PublishProps {
  /** Its triggers: the bar shows one at each width, and it hangs off that one. */
  children: ReactNode;
  /** Whether it is a sheet along the bottom rather than beside its button. */
  sheet: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  shared: Shared;
  /** The App, for its address; none for a workflow. */
  app: App | undefined;
  /** Whom it is shared with, as the page read it. */
  members: MembersRead;
  publishable: Publishable;
  /** The workflow, for what it says of one; none for an App. */
  workflow: PublishedWorkflow | undefined;
  /** The part of the workflow open in the panel; none on Publish itself. */
  part: PublishPart | undefined;
  /** Goes back from it to Publish. */
  onPartLeft: () => void;
  /** The draft's revision, as read last; none while there is none. */
  revision: number | undefined;
  running: boolean;
  /** Whether a version is published as it is, with no changes to check (`versionToPublish`). */
  asIs: boolean;
  /** Whether its draft was read (`true`), is being read (`undefined`), or why it couldn't be. */
  draftRead: true | DraftUnread | undefined;
  /** Why publishing, or discarding, didn't go through. */
  failure: string | undefined;
  /** Whether it is being published. */
  busy: boolean;
  canPublish: boolean;
  /** Whether its changes may be discarded now, where a live version is there to go back to. */
  canDiscard: boolean;
  /** Whether its changes are being discarded. */
  discarding: boolean;
  /** Discards them, once confirmed. */
  onDiscard: (confirmed: Asked) => void;
  onLink: () => void;
  /** Reads its draft and whom it is shared with again, where they couldn't be read. */
  onReadAgain: () => void;
  onShare: () => void;
  onFix: () => void;
  onPublish: () => void;
}

/** The foot, the same in either: Publish, and Discard opposite while a live version is there to go back to. */
const PublishActions = ({
  subject,
  live,
  revision,
  sheet,
  publishable: { changing },
  busy,
  canPublish,
  canDiscard,
  discarding,
  onDiscard,
  onPublish,
}: Pick<
  PublishProps,
  | "publishable"
  | "revision"
  | "sheet"
  | "busy"
  | "canPublish"
  | "canDiscard"
  | "discarding"
  | "onDiscard"
  | "onPublish"
> &
  Pick<Shared, "subject" | "live">) => {
  const { t } = useLingui();
  const overLive = live !== null && changing;
  return (
    <>
      <Discard
        // Asked of one draft, it is never answered for another.
        key={`${subject.kind}:${subject.id}`}
        disabled={!canDiscard}
        discarding={discarding}
        offered={overLive}
        onDiscard={onDiscard}
        revision={revision}
        sheet={sheet}
      />
      <Button
        disabled={discarding || !(canPublish || busy)}
        onClick={onPublish}
        size="sm"
        status={busy ? "loading" : "idle"}
      >
        {overLive ? t`Publish changes` : t`Publish`}
      </Button>
    </>
  );
};

/** What it says under where it stands, the same in either. */
const PublishRows = ({
  rows,
  live,
  kind,
  sheet,
  app,
  members,
  publishable,
  workflow,
  running,
  asIs,
  draftRead,
  onLink,
  onReadAgain,
  onShare,
  onFix,
}: Pick<
  PublishProps,
  | "sheet"
  | "app"
  | "members"
  | "publishable"
  | "workflow"
  | "running"
  | "asIs"
  | "draftRead"
  | "onLink"
  | "onReadAgain"
  | "onShare"
  | "onFix"
> & {
  /** The element round them, to find a row in. */
  rows: RefObject<HTMLDivElement | null>;
  live: number | null;
  kind: Shared["subject"]["kind"];
}) => {
  const { t, i18n } = useLingui();
  const titles = usePartTitles();
  const { changing, read, review, unfinished, unsaved, again } = publishable;
  const unread = typeof draftRead === "object" ? draftRead : undefined;
  return (
    <div ref={rows} {...stylex.props(styles.stack)}>
      {changing && workflow !== undefined ? (
        <>
          <PublishAnswers workflow={workflow} />
          <PublishStarts workflow={workflow} />
        </>
      ) : null}
      <Card padding="none" variant="outline">
        <ItemGroup separated>
          {app === undefined ? null : (
            <AddressRow link={app.link} onLink={onLink} />
          )}
          {workflow === undefined ? null : <PublishFacts workflow={workflow} />}
          <AccessRow
            members={members}
            onRead={onReadAgain}
            onShare={onShare}
            title={kind === "workflow" ? titles.sharing : t`Who can open it`}
          />
        </ItemGroup>
      </Card>
      <output {...stylex.props(styles.said)}>
        <CheckLine
          asIs={asIs}
          publishable={publishable}
          reading={draftRead === undefined}
          running={running}
        />
      </output>
      {unread === undefined ? null : (
        <CheckAgain onAgain={onReadAgain}>
          {notLoadedText(unread, i18n)}
        </CheckAgain>
      )}
      <UnsavedNote
        Close={sheet ? DialogClose : PopoverClose}
        unsaved={unsaved}
      />
      {unsaved === undefined && read?.state === "failed" ? (
        <CheckAgain onAgain={again}>{read.text}</CheckAgain>
      ) : null}
      {review === undefined ? null : (
        <ChangesNotes onFix={onFix} review={review} workflow={workflow} />
      )}
      {changing && workflow !== undefined ? (
        <PublishNotes live={live} workflow={workflow} />
      ) : null}
      {unfinished ? (
        <CheckAgain onAgain={again}>
          {t`Grasp couldn't finish checking your changes. Try again in a moment.`}
        </CheckAgain>
      ) : null}
    </div>
  );
};

/**
 * Publish, hanging off the buttons in the bar that open it (`children`), or
 * a sheet along the bottom of a phone (`sheet`), whose buttons are then
 * DialogTriggers.
 */
export const PublishPopover = ({
  children,
  sheet,
  open,
  onOpenChange,
  shared,
  app,
  members,
  publishable,
  workflow,
  part,
  onPartLeft,
  revision,
  running,
  asIs,
  draftRead,
  failure,
  busy,
  canPublish,
  canDiscard,
  discarding,
  onDiscard,
  onLink,
  onReadAgain,
  onShare,
  onFix,
  onPublish,
}: PublishProps) => {
  const { t } = useLingui();
  const { name, live } = shared;
  const { changing } = publishable;
  const titles = usePartTitles();
  const rowsRef = useRef<HTMLDivElement>(null);
  useReturnToRow(rowsRef, part, open);
  const inPart = workflow === undefined ? undefined : part;
  /** Escape goes back from a part, one step at a time; anything else closes the panel. */
  const change = (
    next: boolean,
    details: { reason: string; cancel: () => void }
  ): void => {
    if (!next && inPart !== undefined && details.reason === "escape-key") {
      details.cancel();
      onPartLeft();
      return;
    }
    onOpenChange(next);
  };
  const { heading, says, tone } = useStanding(shared, {
    changing,
    asIs,
    known: draftRead === true,
  });
  // The same in either.
  const standing = (
    <>
      <span aria-hidden>
        <Badge dot variant={tone} />
      </span>
      <Heading level={3} size="xs" style={styles.heading}>
        {heading}
      </Heading>
    </>
  );
  // First, not only among the notes below, which a small phone cuts off.
  const means = (
    <>
      {says}
      {changing &&
      workflow !== undefined &&
      waitsForApproval(live, workflow.draft) ? (
        <Text
          as="span"
          color="default"
          size={sheet ? "default" : "xs"}
          style={styles.waits}
          weight="medium"
        >
          {t`What you publish needs admin approval before it can run.`}
        </Text>
      ) : null}
    </>
  );
  const failed =
    failure === undefined ? null : (
      <Alert style={styles.failure} variant="destructive">
        <AlertTitle>{failure}</AlertTitle>
      </Alert>
    );
  const actions = (
    <PublishActions
      subject={shared.subject}
      live={live}
      revision={revision}
      sheet={sheet}
      publishable={publishable}
      busy={busy}
      canPublish={canPublish}
      canDiscard={canDiscard}
      discarding={discarding}
      onDiscard={onDiscard}
      onPublish={onPublish}
    />
  );
  const rows = (
    <PublishRows
      rows={rowsRef}
      sheet={sheet}
      app={app}
      members={members}
      publishable={publishable}
      workflow={workflow}
      running={running}
      asIs={asIs}
      draftRead={draftRead}
      onLink={onLink}
      onReadAgain={onReadAgain}
      onShare={onShare}
      onFix={onFix}
      live={live}
      kind={shared.subject.kind}
    />
  );
  if (workflow !== undefined && inPart !== undefined) {
    const held = (
      <div key={inPart} {...stylex.props(styles.part, fadeIn)}>
        {inPart === "files" ? (
          <PublishUses live={live} workflow={workflow} />
        ) : (
          workflow.renderPart(inPart)
        )}
      </div>
    );
    return sheet ? (
      <Dialog onOpenChange={change} open={open}>
        {children}
        <DialogContent initialFocus="content">
          <DialogHeader>
            <PartHead
              onBack={onPartLeft}
              title={<DialogTitle>{titles[inPart]}</DialogTitle>}
            />
          </DialogHeader>
          <DialogBody style={styles.sheetPart}>{held}</DialogBody>
        </DialogContent>
      </Dialog>
    ) : (
      <Popover onOpenChange={change} open={open}>
        <PopoverAnchor asChild>
          <span {...stylex.props(styles.anchor)}>{children}</span>
        </PopoverAnchor>
        <PopoverContent
          align="end"
          initialFocus="content"
          style={[
            styles.popover,
            styles.tall,
            needsRoom(inPart, live) ? styles.filesPanel : styles.partPanel,
          ]}
        >
          <PanelRows
            label={titles[inPart]}
            head={
              <PopoverHeader>
                <PartHead
                  onBack={onPartLeft}
                  title={<PopoverTitle>{titles[inPart]}</PopoverTitle>}
                >
                  <ClosePanel />
                </PartHead>
              </PopoverHeader>
            }
            pinned
          >
            {held}
          </PanelRows>
        </PopoverContent>
      </Popover>
    );
  }
  // Focus starts on the panel: no control in it is the obvious first.
  return sheet ? (
    <Dialog onOpenChange={change} open={open}>
      {children}
      <DialogContent initialFocus="content">
        <DialogHeader>
          <DialogTitle>{t`Publish ${name}`}</DialogTitle>
        </DialogHeader>
        {/* All between the title and Publish scrolls, as a small phone has little room. */}
        <DialogBody>
          <div {...stylex.props(styles.standing)}>
            <div {...stylex.props(styles.status)}>{standing}</div>
            <DialogDescription>{means}</DialogDescription>
          </div>
          {rows}
        </DialogBody>
        <DialogFooter>
          {failed}
          {actions}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  ) : (
    <Popover onOpenChange={change} open={open}>
      <PopoverAnchor asChild>
        <span {...stylex.props(styles.anchor)}>{children}</span>
      </PopoverAnchor>
      <PopoverContent
        align="end"
        initialFocus="content"
        style={[styles.popover, app === undefined && styles.tall]}
      >
        <PanelRows
          label={t`Publish ${name}`}
          pinned={app === undefined}
          foot={
            <>
              {failed}
              <PopoverFooter>{actions}</PopoverFooter>
            </>
          }
        >
          <PopoverHeader>
            <div {...stylex.props(styles.header)}>
              <PopoverTitle>
                <span
                  {...stylex.props(visuallyHidden)}
                >{t`Publish ${name}`}</span>
              </PopoverTitle>
              <div {...stylex.props(styles.status)}>
                {standing}
                {app === undefined ? (
                  <ClosePanel />
                ) : (
                  <LiveMenu
                    app={app.id}
                    isShown={live !== null && !asIs}
                    onLeave={() => {
                      onOpenChange(false);
                    }}
                  />
                )}
              </div>
            </div>
            <PopoverDescription>{means}</PopoverDescription>
          </PopoverHeader>
          {rows}
        </PanelRows>
      </PopoverContent>
    </Popover>
  );
};
