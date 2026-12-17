import { PageHeader } from "@grasp-os/ui/components/page-header";
import { StatGroup } from "@grasp-os/ui/components/stat";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

import { LoadingLines } from "../frame/page-states.tsx";
import { SettingsGroup } from "../settings/section.tsx";
import { brainStyles } from "./brain-styles.ts";

// Brain › Interviews' frame, the page while its route reads it, and the
// names of its figures, which the placeholders keep: a module of its own,
// which imports nothing of the page, so the frame and the pending view
// come with the app and the page's code stays in its own file.

/** The page's pane, header and column, round what it shows. */
export const InterviewsFrame = ({ children }: { children: ReactNode }) => (
  <div {...stylex.props(brainStyles.pane)}>
    <div {...stylex.props(brainStyles.wideColumn)}>
      <PageHeader title={<Trans>Interviews</Trans>} />
      {children}
    </div>
  </div>
);

/** The three figures' names, which the placeholders keep while the page is read. */
export const useFigureNames = () => {
  const { t } = useLingui();
  return {
    colleagues: t`Colleagues talked`,
    leads: t`Team leads talked`,
    day: t`Day`,
  };
};

/** The page while it is read: the figures' and a table's placeholders. */
export const InterviewsLoading = () => {
  const { t } = useLingui();
  const names = useFigureNames();
  return (
    <InterviewsFrame>
      <StatGroup
        aria-label={t`The interviews at a glance`}
        columns={3}
        items={Object.values(names).map((label) => ({
          label,
          value: "",
          change: "",
        }))}
        loading
      />
      <SettingsGroup loading title="">
        <LoadingLines lines={5} />
      </SettingsGroup>
    </InterviewsFrame>
  );
};
