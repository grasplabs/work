import { StatGroup } from "@grasp-os/ui/components/stat";
import { useLingui } from "@lingui/react/macro";

import { LoadingLines, SettingsGroup } from "./section.tsx";

// Settings › Interviews while its route reads it, and the names of its
// figures, which the placeholders keep: a module of its own, which
// imports nothing of the page, so the pending view comes with the app and
// the page's code stays in its own file.

/** The four figures' names, which the placeholders keep while the page is read. */
export const useFigureNames = () => {
  const { t } = useLingui();
  return {
    colleagues: t`Colleagues talked`,
    leads: t`Team leads talked`,
    day: t`Day`,
    known: t`Grasp knows`,
  };
};

/** The page while it is read: the figures' and a table's placeholders. */
export const InterviewsLoading = () => {
  const { t } = useLingui();
  const names = useFigureNames();
  return (
    <>
      <StatGroup
        aria-label={t`The interviews at a glance`}
        columns={2}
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
    </>
  );
};
