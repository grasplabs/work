import type { WorkflowResource } from "@grasp-os/shared/workflow-resources";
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
import type { BadgeVariant } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import { Link as TextLink } from "@grasp-os/ui/components/link";
import { Icon, PauseIcon, PlayIcon } from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { announce } from "@grasp-os/ui/lib/utils";
import type { LayoutStyle } from "@grasp-os/ui/lib/utils";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { useEffect, useRef } from "react";

import { useCoreAction } from "../core/use-core-action.ts";
import { StatusBadge } from "../drafts/status-badge.tsx";
import { ErrorText } from "../errors/error-text.tsx";
import { useHeldDialog } from "./held-dialog.ts";
import type { TriggerBlock } from "./overview.ts";
import { triggerBlockText } from "./trigger-block.ts";

// Where an independent workflow stands, on its page: "Paused" while it is
// paused; while something it uses has no admin's approval, that it can't run
// until then; while its triggers can't start it, why (an admin is told where
// to allow it); else, for its builders, in the words an App's bar has
// (drafts/status-badge.tsx), "Draft" until a version is live, "Not shared
// yet" until it is shared, then who uses it; for anyone else, whether it is live. Beside
// Run, for its builders, Pause while a version is live, or Resume while
// paused (`workflowResources.pause`, `resume`).
//
// Pausing stops real work, and loses some for good, so it asks first and
// says so: core refuses new starts while it is paused, skips the scheduled
// times that pass and drops the emails and events that come in, none of
// which resuming brings back; runs already going carry on. The yes pauses
// it at once.

const styles = stylex.create({
  row: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: space["2"],
    rowGap: space["1"],
  },
  whole: { whiteSpace: "nowrap" },
});

/** Where the workflow stands, as its page says it. */
export const WorkflowStatus = ({
  live,
  paused,
  unapproved,
  blocked,
  builder,
  admin,
  who,
}: {
  /** Its live version; null before the first. */
  live: number | null;
  paused: boolean;
  /** How many of the things it uses no admin approved; undefined while that isn't known. */
  unapproved: number | undefined;
  /** Why its triggers start nothing, if they can't; null where they can or aren't read. */
  blocked: TriggerBlock | null;
  /** Whether the reader builds it: they are told whom it is shared with. */
  builder: boolean;
  /** Whether the reader is an admin, who allows a trigger in the Inbox. */
  admin: boolean;
  /** Whom it is shared with, by name, for its builders; none while they are read. */
  who: readonly string[] | undefined;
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
  if (builder) {
    return who === undefined ? null : <StatusBadge live={live} who={who} />;
  }
  return live === null ? (
    <Badge>
      {t({ message: "Not live yet", context: "how a workflow stands" })}
    </Badge>
  ) : (
    <Badge variant="success">
      {t({ message: "Live", context: "how a workflow stands" })}
    </Badge>
  );
};

/**
 * How it stands in the bar beside its name, in a word, for its builders:
 * Live only while it can run. Paused, or while its triggers can't start it,
 * the bar's menu says why (workflow-menu.tsx), so this says no more than
 * that it is published.
 */
export const BarStatus = ({
  live,
  unapproved,
  blocked,
  style,
}: {
  /** Its live version; null before the first. */
  live: number | null;
  /** How many of the things it uses no admin approved; undefined while that isn't known. */
  unapproved: number | undefined;
  blocked: boolean;
  style?: LayoutStyle;
}) => {
  const { t } = useLingui();
  let words = t({ message: "Live", context: "how a workflow stands" });
  let variant: BadgeVariant = "success";
  if (live === null) {
    words = t({ message: "Draft", context: "how a workflow stands" });
    variant = "secondary";
  } else if (unapproved !== undefined && unapproved > 0) {
    words = t({ message: "Needs approval", context: "how a workflow stands" });
    variant = "warning";
  } else if (blocked || unapproved === undefined) {
    words = t({ message: "Published", context: "how a workflow stands" });
    variant = "secondary";
  }
  return (
    <Badge
      size="sm"
      variant={variant}
      {...(style === undefined ? {} : { style })}
    >
      {words}
    </Badge>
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
    <span ref={row} {...stylex.props(styles.row)}>
      {paused ? (
        <>
          {/* Why it wasn't resumed, beside Resume. */}
          <ErrorText>{resuming.failure}</ErrorText>
          <Button
            disabled={resuming.busy}
            onClick={resume}
            size="sm"
            variant="ghost"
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
            <Button size="sm" variant="ghost">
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
