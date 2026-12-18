import type { AppReview } from "@grasp-os/shared/app-review";
import type { App } from "@grasp-os/shared/apps";
import type { DraftProblem } from "@grasp-os/shared/drafts";
import type { SubjectMember } from "@grasp-os/shared/subject-members";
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
  PopoverContent,
  PopoverDescription,
  PopoverFooter,
  PopoverHeader,
  PopoverTitle,
} from "@grasp-os/ui/components/popover";
import { Spinner } from "@grasp-os/ui/components/spinner";
import { Text } from "@grasp-os/ui/components/text";
import {
  ArrowUpRightIcon,
  ChevronRightIcon,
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
} from "@grasp-os/ui/lib/icons";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import { colors, font, space } from "@grasp-os/ui/lib/tokens.stylex";
import type { I18n } from "@lingui/core";
import { plural } from "@lingui/core/macro";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import type { ReactElement, ReactNode } from "react";

import { linkAddress } from "../apps/app-own-link.tsx";
import { planLines } from "../apps/data-model-changes.tsx";
import {
  AccessChanges,
  ChangesSection,
  DataChanges,
  FileChanges,
} from "../apps/draft-changes.tsx";
import {
  useShownEnv,
  useWorkspaceSearch,
  versionSearch,
} from "../apps/workspace-search.ts";
import { formatList } from "../format.ts";
import { checkUnfinished } from "./publish-review.ts";
import type { Publishable, Review } from "./publish-review.ts";
import type { Shared } from "./share-dialog.tsx";
import { memberNames } from "./sharing.tsx";

// Publish, hanging off its button at the end of the bar of an App's
// workspace and of a workflow's page (share-with-team.tsx), as Share hangs
// off its own: where it stands, an App's address and who can open it, how
// the check of its changes stands with what stops them, and Publish.
// Address and Who can open it each lead to their own dialog. Escape, a
// press outside and its button close it, so it has no Cancel.

const styles = stylex.create({
  anchor: { display: "inline-flex", flexShrink: 0 },
  // As tall as the window has room for before it scrolls, as Share.
  popover: {
    width: "min(24rem, calc(100vw - 2rem))",
    maxHeight: "min(40rem, var(--available-height, 40rem))",
  },
  // Holds the title only a screen reader reads: the eye has the button above.
  header: { position: "relative" },
  status: { display: "flex", alignItems: "center", gap: space[2] },
  heading: { flexGrow: 1, minWidth: 0 },
  // Its round end on the content's edge, without making the row taller.
  more: { marginBlock: `calc(-1 * ${space[1]})` },
  stack: { display: "grid", gap: space[3], minWidth: 0 },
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
});

/** Whether publishing changes the App's records, as the popover says once. */
const changesData = (changes: AppReview, i18n: I18n): boolean =>
  (changes.plan === null ? 0 : planLines(changes.plan, i18n).length) > 0 ||
  (changes.migrations?.length ?? 0) > 0;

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
        <ul aria-label={t`Problems`} {...stylex.props(styles.problems)}>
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

/** Everything an App's changes hold, folded away. */
const Summary = ({ changes }: { changes: AppReview }) => {
  const { t } = useLingui();
  return (
    <Collapsible>
      <CollapsibleTrigger>{t`What changes`}</CollapsibleTrigger>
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
  onAgain,
  onFix,
}: {
  review: Review;
  onAgain: () => void;
  onFix: (problems: readonly DraftProblem[]) => void;
}) => {
  const { t } = useLingui();
  const unfinished = checkUnfinished(review);
  return (
    <>
      {review.app === null ? null : <AppNotes changes={review.app} />}
      {unfinished ? (
        <CheckAgain onAgain={onAgain}>
          {t`Grasp couldn't finish checking your changes. Try again in a moment.`}
        </CheckAgain>
      ) : null}
      {review.passed || unfinished ? null : (
        <Problems
          onFix={() => {
            onFix(review.problems);
          }}
          problems={review.problems}
        />
      )}
    </>
  );
};

/** What a live App's version offers besides publishing: to see it. */
const LiveMenu = ({ app, onLeave }: { app: string; onLeave: () => void }) => {
  const { t } = useLingui();
  const held = useWorkspaceSearch();
  const env = useShownEnv();
  if (
    env === "live" &&
    held.point === undefined &&
    held.version === undefined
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

/** Where it stands: the words after the dot, what they mean, and the dot. */
const useStanding = (
  { live, liveLabel }: Shared,
  { changing, asIs }: { changing: boolean; asIs: boolean }
): { heading: string; says: string; tone: "success" | "warning" } => {
  const { t } = useLingui();
  if (live === null) {
    return {
      heading: t`Not published`,
      says: asIs
        ? t`Everyone it is shared with can open it once it is published.`
        : t`Your changes go live for everyone it is shared with.`,
      tone: "warning",
    };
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
        says: t`Nothing has changed since ${named} went live.`,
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
            <Text as="span" color="muted" size="xs" truncate>
              {`${window.location.host}/${link}`}
            </Text>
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

/** Who can open it, by name, the whole row leading to Share. */
const AccessRow = ({
  members,
  onShare,
}: {
  members: readonly SubjectMember[];
  onShare: () => void;
}) => {
  const { t } = useLingui();
  const who = memberNames(members);
  return (
    <Item onClick={onShare} size="xs">
      <ItemMedia>
        <Icon icon={UsersIcon} />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>{t`Who can open it`}</ItemTitle>
        <ItemDescription>
          <Text as="span" color="muted" size="xs" truncate>
            {who.length === 0 ? t`Only its builders` : formatList(who)}
          </Text>
        </ItemDescription>
      </ItemContent>
      <ItemMedia align="center">
        <Icon icon={ChevronRightIcon} />
      </ItemMedia>
    </Item>
  );
};

/**
 * How the changes' check stands, in a line that is said as it changes.
 * Empty with nothing new to check, which says no more than the heading, or
 * while why the check couldn't be read or finished stands under it.
 */
const CheckLine = ({
  publishable: { changing, read, review },
  running,
  asIs,
}: {
  publishable: Publishable;
  running: boolean;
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
  if (changing && review === undefined) {
    return read?.state === "failed" ? null : line(<Spinner />, t`Checking it…`);
  }
  if (review?.passed === false) {
    return checkUnfinished(review)
      ? null
      : line(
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

/** Publish, hanging off the buttons in the bar that open it (`children`). */
export const PublishPopover = ({
  children,
  open,
  onOpenChange,
  shared,
  app,
  members,
  publishable,
  running,
  asIs,
  failure,
  busy,
  canPublish,
  onLink,
  onShare,
  onFix,
  onPublish,
}: {
  /** Its triggers: the bar shows one at each width, and it hangs off that one. */
  children: ReactNode;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  shared: Shared;
  /** The App, for its address; none for a workflow. */
  app: App | undefined;
  members: readonly SubjectMember[];
  publishable: Publishable;
  running: boolean;
  /** Whether a version is published as it is, with no changes to check (`versionToPublish`). */
  asIs: boolean;
  /** Why publishing didn't go through. */
  failure: string | undefined;
  /** Whether it is being published. */
  busy: boolean;
  canPublish: boolean;
  onLink: () => void;
  onShare: () => void;
  onFix: (problems: readonly DraftProblem[]) => void;
  onPublish: () => void;
}) => {
  const { t } = useLingui();
  const { name, live } = shared;
  const { changing, read, review, again } = publishable;
  const { heading, says, tone } = useStanding(shared, { changing, asIs });
  return (
    <Popover onOpenChange={onOpenChange} open={open}>
      <PopoverAnchor asChild>
        <span {...stylex.props(styles.anchor)}>{children}</span>
      </PopoverAnchor>
      {/* Focus starts on the panel: no control in it is the obvious first. */}
      <PopoverContent align="end" initialFocus="content" style={styles.popover}>
        <PopoverHeader>
          <div {...stylex.props(styles.header)}>
            <PopoverTitle>
              <span
                {...stylex.props(visuallyHidden)}
              >{t`Publish ${name}`}</span>
            </PopoverTitle>
            <div {...stylex.props(styles.status)}>
              <span aria-hidden>
                <Badge dot variant={tone} />
              </span>
              <Heading level={3} size="xs" style={styles.heading}>
                {heading}
              </Heading>
              {app === undefined || live === null || asIs ? null : (
                <LiveMenu
                  app={app.id}
                  onLeave={() => {
                    onOpenChange(false);
                  }}
                />
              )}
            </div>
          </div>
          <PopoverDescription>{says}</PopoverDescription>
        </PopoverHeader>
        <div {...stylex.props(styles.stack)}>
          <Card padding="none" variant="outline">
            <ItemGroup separated>
              {app === undefined ? null : (
                <AddressRow link={app.link} onLink={onLink} />
              )}
              <AccessRow members={members} onShare={onShare} />
            </ItemGroup>
          </Card>
          <output {...stylex.props(styles.said)}>
            <CheckLine
              asIs={asIs}
              publishable={publishable}
              running={running}
            />
          </output>
          {read?.state === "failed" ? (
            <CheckAgain onAgain={again}>{read.text}</CheckAgain>
          ) : null}
          {review === undefined ? null : (
            <ChangesNotes onAgain={again} onFix={onFix} review={review} />
          )}
          {failure === undefined ? null : (
            <Alert variant="destructive">
              <AlertTitle>{failure}</AlertTitle>
            </Alert>
          )}
        </div>
        <PopoverFooter>
          <Button
            disabled={!(canPublish || busy)}
            onClick={onPublish}
            size="sm"
            status={busy ? "loading" : "idle"}
          >
            {live !== null && changing ? t`Publish changes` : t`Publish`}
          </Button>
        </PopoverFooter>
      </PopoverContent>
    </Popover>
  );
};
