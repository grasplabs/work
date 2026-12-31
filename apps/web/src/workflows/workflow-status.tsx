import type { WorkflowResource } from "@grasp-os/shared/workflow-resources";
import type { TriggerKind } from "@grasp-os/shared/workflow-triggers";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@grasp-os/ui/components/alert-dialog";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import { Link as TextLink } from "@grasp-os/ui/components/link";
import {
  Icon,
  PauseIcon,
  PlayIcon,
  TriangleAlertIcon,
} from "@grasp-os/ui/lib/icons";
import { colors, media, space } from "@grasp-os/ui/lib/tokens.stylex";
import { announce } from "@grasp-os/ui/lib/utils";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import type { ReactElement, ReactNode } from "react";

import { useCoreAction } from "../core/use-core-action.ts";
import { ErrorText } from "../errors/error-text.tsx";
import { useHeldDialog } from "./held-dialog.ts";
import type { TriggerBlock } from "./overview.ts";
import type { WorkflowView } from "./page-search.ts";
import { triggerBlockText } from "./trigger-block.ts";

// Where an independent workflow stands, on its page: "Paused" while it is
// paused; while something it uses has no admin's approval, that it can't run
// until then; while its triggers can't start it, why (an admin is told where
// to allow it); else whether it is live. Whom it is shared with is another
// thing, which its Who can use it says. Beside it, for its builders, Pause
// while a version is live, or Resume while paused
// (`workflowResources.pause`, `resume`). Its bar says the same in a word or
// two, which lead to where that is put right (`BarStatus`).
//
// Pausing stops real work, and loses some for good, so it asks first and
// says so: core refuses new starts while it is paused, skips the scheduled
// times that pass and drops the emails and events that come in, none of
// which resuming brings back; runs already going carry on. The yes pauses
// it at once.

/** A bar too narrow for news of the workflow to be said in words. */
const NARROW = "@container bar (width < 42rem)";

const styles = stylex.create({
  row: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: space["2"],
    rowGap: space["1"],
  },
  whole: { whiteSpace: "nowrap" },
  // Pause keeps its word: a long status beside it wraps first.
  control: { flexShrink: 0, justifyContent: "flex-end", maxWidth: "100%" },
  // In the bar: news in words, then as a mark where the bar has no room for
  // them; that all is well goes whole before the workflow's name gives way,
  // as Settings says it.
  // A small window's bar holds the sidebar's button too.
  words: {
    display: {
      default: "contents",
      [NARROW]: "none",
      [media.maxMd]: "none",
    },
  },
  mark: {
    display: {
      default: "none",
      [NARROW]: "inline-flex",
      [media.maxMd]: "inline-flex",
    },
    color: colors.warning,
  },
  // On a line of its own under the bar, which always has the room.
  wholeWords: { display: "contents" },
  // In the button's own mark too, which has a colour of its own.
  warns: { display: "contents", color: colors.warning },
  quiet: {
    display: {
      default: "inline-flex",
      "@container bar (width < 50rem)": "none",
    },
    flexShrink: 0,
  },
  wholeQuiet: { display: "inline-flex", flexShrink: 0 },
  // Its words stay whole: the name beside it gives way first.
  news: { flexShrink: 0 },
});

/** Where the workflow stands, as its page says it. */
export const WorkflowStatus = ({
  live,
  paused,
  unapproved,
  blocked,
  builder,
  admin,
}: {
  /** Its live version; null before the first. */
  live: number | null;
  paused: boolean;
  /** How many of the things it uses no admin approved; undefined while that isn't known. */
  unapproved: number | undefined;
  /** Why its triggers start nothing, if they can't; null where they can or aren't read. */
  blocked: TriggerBlock | null;
  /** Whether the reader builds it, and so knows its draft. */
  builder: boolean;
  /** Whether the reader is an admin, who allows a trigger in the Inbox. */
  admin: boolean;
}) => {
  const { t, i18n } = useLingui();
  if (paused) {
    return (
      <Badge dot variant="warning">
        {t({ message: "Paused", context: "a workflow someone paused" })}
      </Badge>
    );
  }
  if (live !== null && unapproved !== undefined && unapproved > 0) {
    return (
      <Badge dot variant="warning">
        {t`Can’t run until an admin approves what it uses`}
      </Badge>
    );
  }
  if (live !== null && blocked !== null) {
    return (
      <span {...stylex.props(styles.row)}>
        <Badge dot variant="warning">
          {triggerBlockText(blocked, i18n)}
        </Badge>
        {admin && blocked.why === "waiting" ? (
          <span {...stylex.props(styles.whole)}>
            <TextLink asChild variant="plain">
              <Link to="/inbox">
                {t({
                  message: "Allow it",
                  context: "go to the Inbox to allow a trigger",
                })}
              </Link>
            </TextLink>
          </span>
        ) : null}
      </span>
    );
  }
  if (live !== null) {
    return (
      <Badge variant="success">
        {t({ message: "Live", context: "how a workflow stands" })}
      </Badge>
    );
  }
  return builder ? (
    <Badge variant="secondary">
      {t({ message: "Draft", context: "how a workflow stands" })}
    </Badge>
  ) : (
    <Badge variant="secondary">
      {t({ message: "Not live yet", context: "how a workflow stands" })}
    </Badge>
  );
};

/** What a trigger that waits for an admin is short of, by its kind, in the bar's few words. */
const approvalWords: Readonly<Record<TriggerKind, MessageDescriptor>> = {
  email: msg`Email approval`,
  schedule: msg`Schedule approval`,
  connector: msg`Trigger approval`,
  webhook: msg`Webhook approval`,
};

/** Draws the link to where some news is put right, round what it is given. */
type LinkTo = (props: { children: ReactNode }) => ReactElement;

/** What someone should look at in how a workflow stands. */
interface News {
  /** In a word or two. */
  words: string;
  /** In a sentence, for whoever wonders. */
  about: string;
  /** Where the reader can do something about it; none where they can't. */
  link: LinkTo | undefined;
}

/** What the page's bar knows of how its workflow stands. */
interface Standing {
  workflow: string;
  /** The view open, which stays under a section's dialog. */
  view: WorkflowView | undefined;
  /** Its live version; null before the first. */
  live: number | null;
  paused: boolean;
  /** How many of the things it uses no admin approved; undefined while that isn't known. */
  unapproved: number | undefined;
  /** Why its triggers start nothing, if they can't; null where they can or aren't read. */
  blocked: TriggerBlock | null;
  builder: boolean;
  /** Whether the reader is an admin, who allows a trigger in the Inbox. */
  admin: boolean;
}

/** The news of a workflow, what matters most first, as its Settings puts it; none while all is well. */
const useNews = ({
  workflow,
  view,
  live,
  paused,
  unapproved = 0,
  blocked,
  builder,
  admin,
}: Standing): News | undefined => {
  const { t, i18n } = useLingui();
  const params = { workflow };
  if (paused) {
    return {
      words: t({ message: "Paused", context: "a workflow someone paused" }),
      about: t`This workflow is paused, but existing runs can finish.`,
      // Resume is there.
      link: builder
        ? (props) => (
            <Link
              {...props}
              params={params}
              search={{ view: "settings" }}
              to="/workflows/$workflow"
            />
          )
        : undefined,
    };
  }
  if (live === null) {
    return undefined;
  }
  if (unapproved > 0) {
    return {
      words: t({ message: "Needs approval", context: "how a workflow stands" }),
      about: t`Can’t run until an admin approves what it uses`,
      link:
        builder || admin
          ? (props) => (
              <Link
                {...props}
                params={params}
                search={{ view, section: "files" }}
                to="/workflows/$workflow"
              />
            )
          : undefined,
    };
  }
  if (blocked === null) {
    return undefined;
  }
  const waits = blocked.why === "waiting";
  return {
    words: waits ? i18n._(approvalWords[blocked.kind]) : t`Trigger blocked`,
    about: triggerBlockText(blocked, i18n),
    link:
      waits && admin
        ? (props) => <Link {...props} to="/inbox" />
        : (props) => (
            <Link
              {...props}
              params={params}
              search={{ view, section: "triggers" }}
              to="/workflows/$workflow"
            />
          ),
  };
};

/** News of a workflow in its bar: a word or two that lead to where it is put right, or, unless `whole`, a mark where the bar is narrow. */
const NewsBadge = ({
  news: { words, about, link },
  whole = false,
}: {
  news: News;
  whole?: boolean;
}) => (
  <>
    <span {...stylex.props(whole ? styles.wholeWords : styles.words)}>
      {link === undefined ? (
        // Plain words with a tooltip, which describes only what has a name.
        <Badge
          asChild
          size="sm"
          style={styles.news}
          tooltip={about}
          variant="warning"
        >
          {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a stop for the keyboard, so its tooltip is reached too */}
          <span aria-label={words} role="note" tabIndex={0}>
            {words}
          </span>
        </Badge>
      ) : (
        <Badge
          asChild
          size="sm"
          style={styles.news}
          tooltip={about}
          variant="warning"
        >
          {link({ children: words })}
        </Badge>
      )}
    </span>
    {whole ? null : (
      <span {...stylex.props(styles.mark)}>
        {link === undefined ? (
          <Icon icon={TriangleAlertIcon} label={words} />
        ) : (
          <Button
            aria-label={words}
            asChild
            size="icon-xs"
            tooltip={words}
            variant="ghost"
          >
            {link({
              children: (
                <span {...stylex.props(styles.warns)}>
                  <Icon icon={TriangleAlertIcon} />
                </span>
              ),
            })}
          </Button>
        )}
      </span>
    )}
  </>
);

/** What someone should look at in how the workflow stands, for the bar of whoever doesn't build it; nothing while all is well. */
export const BarNews = (standing: Standing) => {
  const news = useNews(standing);
  return news === undefined ? null : <NewsBadge news={news} />;
};

/**
 * How it stands in the bar beside its name, in a word or two, for its
 * builders: its news, else a draft, or live, which it is said to be only once
 * it is known that it can run. `whole` where it has a line with room for its
 * words whatever the bar's width.
 */
export const BarStatus = ({
  whole = false,
  ...standing
}: Standing & { whole?: boolean }) => {
  const { t } = useLingui();
  const news = useNews(standing);
  if (news !== undefined) {
    return <NewsBadge news={news} whole={whole} />;
  }
  const { live, unapproved } = standing;
  const quiet = whole ? styles.wholeQuiet : styles.quiet;
  if (live !== null && unapproved !== undefined) {
    return (
      <span {...stylex.props(quiet)}>
        <Badge size="sm" variant="success">
          {t({ message: "Live", context: "how a workflow stands" })}
        </Badge>
      </span>
    );
  }
  return (
    <span {...stylex.props(quiet)}>
      <Badge size="sm" variant="secondary">
        {live === null
          ? t({ message: "Draft", context: "how a workflow stands" })
          : t({ message: "Published", context: "how a workflow stands" })}
      </Badge>
    </span>
  );
};

/**
 * Pause, or Resume while paused, for its builders: nothing before a
 * version is live, as nothing runs to pause. Pause asks first, and says
 * what a pause loses for good; once the person says yes, core pauses it
 * at once, the question open until it did, and open with why when it
 * didn't, to try again or keep it running; asked again, it starts with
 * no reason from before. `onChange` takes the workflow as core answered a
 * change made here; keyboard focus then goes to the button that took the
 * pressed one's place, Resume for Pause and Pause for Resume.
 */
export const PauseControl = ({
  workflow,
  name,
  live,
  paused,
  onChange,
}: {
  workflow: string;
  name: string;
  /** Its live version; null before the first. */
  live: number | null;
  paused: boolean;
  onChange: (changed: WorkflowResource) => void;
}) => {
  const { t } = useLingui();
  const pausing = useCoreAction();
  const resuming = useCoreAction();
  const dialog = useHeldDialog();
  const row = useRef<HTMLSpanElement>(null);
  /** Whether a change made here replaced the button focus was on. */
  const refocus = useRef(false);
  // After the render that swapped the button.
  useEffect(() => {
    if (refocus.current) {
      refocus.current = false;
      row.current?.querySelector("button")?.focus();
    }
  });

  const changed = (to: WorkflowResource): void => {
    refocus.current = true;
    onChange(to);
    // Said once it is so: the button that was pressed goes.
    announce(to.paused ? t`${name} is paused.` : t`${name} is running again.`);
  };
  const pause = async (): Promise<void> => {
    await dialog.hold(async () => {
      const done = await pausing.run(
        async (session) => await session.workflowResources.pause(workflow)
      );
      if (done === undefined) {
        // The question stays open, with core's reason in it.
        throw new Error("It wasn't paused.");
      }
      changed(done);
    });
  };
  const resume = async (): Promise<void> => {
    const done = await resuming.run(
      async (session) => await session.workflowResources.resume(workflow)
    );
    if (done !== undefined) {
      changed(done);
    }
  };

  // Running again, from here or elsewhere: why it once wasn't resumed is
  // moot, and gone before it is paused again.
  if (!paused && resuming.failure !== undefined) {
    resuming.clear();
  }
  if (live === null && !paused) {
    return null;
  }
  return (
    <span ref={row} {...stylex.props(styles.row, styles.control)}>
      {paused ? (
        <>
          {/* Why it wasn't resumed, beside Resume. */}
          <ErrorText>{resuming.failure}</ErrorText>
          <Button
            disabled={resuming.busy}
            onClick={resume}
            size="xs"
            variant="outline"
          >
            <Icon icon={PlayIcon} />
            {t`Resume`}
          </Button>
        </>
      ) : (
        <AlertDialog
          onOpenChange={(next, details) => {
            if (next) {
              pausing.clear();
            }
            dialog.handleOpenChange(next, details);
          }}
          open={dialog.open}
        >
          <AlertDialogTrigger asChild>
            <Button size="xs" variant="outline">
              <Icon icon={PauseIcon} />
              {t`Pause`}
            </Button>
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{t`Pause ${name}?`}</AlertDialogTitle>
              <AlertDialogDescription>
                {t`Nothing new starts while it's paused. Scheduled times that pass are skipped, and emails and events that come in are dropped, not started later. Resuming it doesn't bring them back.`}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <ErrorText>{pausing.failure}</ErrorText>
            <AlertDialogFooter>
              <AlertDialogCancel>{t`Keep it running`}</AlertDialogCancel>
              <Button onClick={pause}>{t`Pause it`}</Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </span>
  );
};
