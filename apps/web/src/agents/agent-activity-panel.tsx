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
import { useEffect, useState } from "react";

import { hasAgentRuns, RunHistory } from "./agent-status.tsx";

// A calm floating card on desktop (and a Sheet on narrow viewports) showing
// the agent's recent scheduled runs, or a quiet empty state until it has run.

const NARROW_QUERY = "(width < 64rem)";

const holdNothing = () => {
  // Nothing was started.
};

const useNarrow = (): boolean => {
  const [narrow, setNarrow] = useState(
    () =>
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia(NARROW_QUERY).matches
  );
  useEffect(() => {
    if (
      typeof window === "undefined" ||
      typeof window.matchMedia !== "function"
    ) {
      return holdNothing;
    }
    const query = window.matchMedia(NARROW_QUERY);
    const sync = () => {
      setNarrow(query.matches);
    };
    sync();
    query.addEventListener("change", sync);
    return () => {
      query.removeEventListener("change", sync);
    };
  }, []);
  return narrow;
};

const styles = stylex.create({
  card: {
    position: "absolute",
    insetBlockStart: space["12"],
    insetInlineEnd: 0,
    zIndex: 10,
    display: "flex",
    flexDirection: "column",
    width: "21rem",
    maxWidth: `calc(100% - 2 * ${space["4"]})`,
    maxHeight: "min(34rem, calc(100vh - 10rem))",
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

export const AgentActivityPanel = ({
  agent,
  wakes,
  open,
  onOpenChange,
}: {
  agent: Agent;
  wakes: readonly AgentWake[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) => {
  const { t } = useLingui();
  const narrow = useNarrow();

  useEffect(() => {
    if (!open || narrow) {
      return holdNothing;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key === "Escape" &&
        !event.defaultPrevented &&
        document.querySelector('[role="dialog"]') === null
      ) {
        onOpenChange(false);
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open, narrow, onOpenChange]);

  if (narrow) {
    return (
      <Sheet open={open} onOpenChange={onOpenChange}>
        <SheetContent side="end">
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
          onClick={() => {
            onOpenChange(false);
          }}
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
