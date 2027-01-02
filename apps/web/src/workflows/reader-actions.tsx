import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import {
  HistoryIcon,
  Icon,
  SettingsIcon,
  WorkflowIcon,
} from "@grasp-os/ui/lib/icons";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";

import { formatNumber } from "../format.ts";
import { usePagePanelShown } from "../frame/page-panel.tsx";
import type { WorkflowView } from "./page-search.ts";

// What a workflow's bar offers whoever doesn't build it: its recent runs
// beside its canvas (runs-panel.tsx), with how many answers wait, as the
// panel may be closed, and its Settings; from Settings, the way back. Its
// builders have a tab for each instead (frame/studio-tabs.tsx).

const styles = stylex.create({
  // Its word gives way to its icon where the bar is too narrow for both.
  word: {
    display: {
      default: "contents",
      "@container bar (width < 40rem)": "none",
    },
  },
});

export const ReaderActions = ({
  workflow,
  view,
  waiting,
}: {
  workflow: string;
  /** The view open; none on its canvas. */
  view: WorkflowView | undefined;
  /** How many of its runs' answers wait for the reader. */
  waiting: number;
}) => {
  const { t } = useLingui();
  const { shown, show } = usePagePanelShown();
  if (view !== undefined) {
    return (
      <Button asChild size="sm" variant="ghost">
        <Link params={{ workflow }} to="/workflows/$workflow">
          <Icon icon={WorkflowIcon} />
          {t`Back to workflow`}
        </Link>
      </Button>
    );
  }
  const recent = t`Recent runs`;
  const runs =
    waiting > 0
      ? t`${plural(waiting, { one: "Recent runs, # thing waiting for you", other: "Recent runs, # things waiting for you" })}`
      : recent;
  const settings = t({ message: "Settings", context: "a workflow's view" });
  return (
    <>
      <Button
        aria-label={runs}
        aria-pressed={shown}
        onClick={() => {
          show(!shown);
        }}
        size="sm"
        tooltip={runs}
        variant="ghost"
      >
        <Icon icon={HistoryIcon} />
        <span {...stylex.props(styles.word)}>{recent}</span>
        {waiting > 0 ? (
          <Badge size="sm" variant="warning">
            {formatNumber(waiting)}
          </Badge>
        ) : null}
      </Button>
      <Button asChild size="sm" tooltip={settings} variant="ghost">
        <Link
          aria-label={settings}
          params={{ workflow }}
          search={{ view: "settings" }}
          to="/workflows/$workflow"
        >
          <Icon icon={SettingsIcon} />
          <span {...stylex.props(styles.word)}>{settings}</span>
        </Link>
      </Button>
    </>
  );
};
