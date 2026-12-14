import type { Agent, AgentWake } from "@grasp-os/shared/agents";
import { Button } from "@grasp-os/ui/components/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@grasp-os/ui/components/empty";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@grasp-os/ui/components/sheet";
import { HistoryIcon, Icon, XIcon } from "@grasp-os/ui/lib/icons";
import { fadeIn, scrollbarHidden } from "@grasp-os/ui/lib/styles";
import {
  colors,
  font,
  media,
  radius,
  shadow,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useLayoutEffect, useState } from "react";
import type { RefObject } from "react";

import { hasAgentRuns, RunHistory } from "./agent-status.tsx";

// A calm Activity card docked as a sibling column when the page container has
// room for both the 42rem column and the 21rem card without overlapping, or a
// Damsko Sheet whenever narrower (including when a docked chat narrows the
// page card).

/** Minimum container width (px) to dock the 21rem Activity card beside the 42rem column. */
const DOCK_MIN_WIDTH = 1040;

const holdNothing = () => {
  // Nothing was started.
};

/**
 * Whether `container` has enough inline room to dock the Activity card as a
 * sibling column without overlapping the centered column. Unmeasured DOM
 * (`width === 0`, e.g. layoutless test DOM) defaults to docked.
 */
export const useCanDockActivity = (
  container: RefObject<HTMLElement | null>
): boolean => {
  const [docked, setDocked] = useState(true);
  useLayoutEffect(() => {
    const element = container.current;
    if (element === null) {
      return holdNothing;
    }
    const measure = () => {
      const { width } = element.getBoundingClientRect();
      setDocked(width === 0 || width >= DOCK_MIN_WIDTH);
    };
    measure();
    if (typeof ResizeObserver === "undefined") {
      return holdNothing;
    }
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => {
      observer.disconnect();
    };
  }, [container]);
  return docked;
};

const styles = stylex.create({
  card: {
    position: "sticky",
    top: space["6"],
    flexShrink: 0,
    display: "flex",
    flexDirection: "column",
    width: "21rem",
    marginBlockStart: space["8"],
    maxHeight: "min(34rem, calc(100vh - 8rem))",
    boxSizing: "border-box",
    backgroundColor: colors.card,
    borderWidth: size.hairline,
    borderStyle: "solid",
    borderColor: {
      default: colors.border,
      [media.forcedColors]: "CanvasText",
    },
    borderRadius: radius.xl,
    cornerShape: radius.shape,
    boxShadow: shadow.lg,
    overflow: "hidden",
  },
  header: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space["2"],
    flexShrink: 0,
    paddingBlock: space["3"],
    paddingInlineStart: space["4"],
    paddingInlineEnd: space["3"],
    borderBlockEndWidth: size.hairline,
    borderBlockEndStyle: "solid",
    borderBlockEndColor: colors.border,
  },
  title: {
    margin: 0,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightMedium,
    color: colors.foreground,
  },
  body: {
    flexGrow: 1,
    minHeight: 0,
    overflowY: "auto",
    overscrollBehavior: "contain",
    padding: space["4"],
  },
});

const ActivityBody = ({
  agent,
  wakes,
}: {
  agent: Agent;
  wakes: readonly AgentWake[];
}) => {
  const { t } = useLingui();
  const { name } = agent;
  if (hasAgentRuns(wakes)) {
    return <RunHistory agent={agent} showHeader={false} wakes={wakes} />;
  }
  return (
    <Empty size="sm">
      <EmptyHeader>
        <EmptyMedia icon={HistoryIcon} variant="icon" />
        <EmptyTitle>{t`No activity yet`}</EmptyTitle>
        <EmptyDescription>
          {t`As ${name} works on tasks, updates will appear here.`}
        </EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
};

const OPEN_OVERLAY = '[role="dialog"], [role="alertdialog"], [role="menu"]';

export const AgentActivityPanel = ({
  agent,
  wakes,
  open,
  docked,
  onOpenChange,
  returnFocusTo,
}: {
  agent: Agent;
  wakes: readonly AgentWake[];
  open: boolean;
  docked: boolean;
  onOpenChange: (open: boolean) => void;
  returnFocusTo: RefObject<HTMLButtonElement | null>;
}) => {
  const { t } = useLingui();

  const closeAndReturnFocus = () => {
    onOpenChange(false);
    returnFocusTo.current?.focus();
  };

  useEffect(() => {
    if (!open || !docked) {
      return holdNothing;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key === "Escape" &&
        !event.defaultPrevented &&
        document.querySelector(OPEN_OVERLAY) === null
      ) {
        event.preventDefault();
        onOpenChange(false);
        returnFocusTo.current?.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open, docked, onOpenChange, returnFocusTo]);

  if (!docked) {
    return (
      <Sheet open={open} onOpenChange={onOpenChange}>
        <SheetContent
          side="end"
          finalFocus={() => returnFocusTo.current ?? undefined}
        >
          <SheetHeader>
            <SheetTitle>{t`Activity`}</SheetTitle>
          </SheetHeader>
          <SheetBody>
            <ActivityBody agent={agent} wakes={wakes} />
          </SheetBody>
        </SheetContent>
      </Sheet>
    );
  }

  if (!open) {
    return null;
  }

  return (
    <aside
      aria-label={t`Activity`}
      data-slot="agent-activity-panel"
      {...stylex.props(styles.card, fadeIn)}
    >
      <div {...stylex.props(styles.header)}>
        <h2 {...stylex.props(styles.title)}>{t`Activity`}</h2>
        <Button
          aria-label={t`Close activity`}
          size="icon-xs"
          variant="ghost"
          onClick={closeAndReturnFocus}
        >
          <Icon icon={XIcon} />
        </Button>
      </div>
      <div {...stylex.props(styles.body, scrollbarHidden)}>
        <ActivityBody agent={agent} wakes={wakes} />
      </div>
    </aside>
  );
};
