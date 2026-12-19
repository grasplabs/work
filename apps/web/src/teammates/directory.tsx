import type { Public as Teammate, Starter } from "@grasp-os/shared/teammates";
import { Text } from "@grasp-os/ui/components/text";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import type { ReactNode } from "react";

import { PillTabs } from "../frame/pill-tabs.tsx";
import type { PillTab } from "../frame/pill-tabs.tsx";
import { useJobs } from "./jobs.ts";
import { look } from "./look-styles.ts";
import type { Mood } from "./look.ts";
import { PageBar } from "./page-bar.tsx";
import { page as pageStyles } from "./page-styles.ts";
import { Heroes, NotAll, Section, TeammateRows } from "./parts.tsx";
import { SearchField } from "./search-field.tsx";

// The directory: the three to begin with, and everyone's teammates, by what
// they do, each one press away from being given work.

const styles = stylex.create({
  shown: { gap: space["6"] },
});

type Filter = Starter | "all";

/** Why there is nobody in the list. */
const NoneFound = ({ front, whole }: { front: boolean; whole: boolean }) => {
  if (front) {
    return <Trans>Nobody here has a teammate yet.</Trans>;
  }
  return whole ? (
    <Trans>No teammate fits. Try other words.</Trans>
  ) : (
    <Trans>None of these fits. Show more to look further.</Trans>
  );
};

export const Directory = ({
  teammates,
  whole,
  more,
  you,
  canCreate,
  moodOf,
}: {
  teammates: readonly Teammate[];
  /** They are all of them: only then does finding none mean there is none. */
  whole: boolean;
  /** The way to the next page of them. */
  more: ReactNode;
  you: string;
  canCreate: boolean;
  moodOf: (teammate: Teammate) => Mood;
}) => {
  const { t } = useLingui();
  const jobs = useJobs();
  const [filter, setFilter] = useState<Filter>("all");
  const [sought, setSought] = useState("");
  const words = sought.trim().toLowerCase();
  const filters: PillTab<Filter>[] = [
    { value: "all", label: t`All` },
    ...jobs.map(({ starter, role }) => ({ value: starter, label: role })),
  ];
  const found = teammates.filter(
    ({ name, role, ownerName, starter }) =>
      (filter === "all" || starter === filter) &&
      `${name} ${role} ${ownerName ?? ""}`.toLowerCase().includes(words)
  );
  // Looked for, or of one job, everything is a row: the large ones are the way in.
  const front = filter === "all" && words === "";
  return (
    <>
      <PageBar title={t`Directory`} />
      <div {...stylex.props(pageStyles.scroll)}>
        <div {...stylex.props(look.stack, pageStyles.wide)}>
          <SearchField
            label={t`Search teammates`}
            onSeek={setSought}
            sought={sought}
          />
          <PillTabs
            label={t`Show`}
            onChange={setFilter}
            tabs={filters}
            value={filter}
          >
            <div {...stylex.props(look.stack, styles.shown)}>
              {front && canCreate ? (
                <Section name={t`Make your own`}>
                  <Heroes fresh />
                </Section>
              ) : null}
              {found.length === 0 && (whole || teammates.length > 0) ? (
                <Text as="p" color="muted" size="sm">
                  <NoneFound front={front} whole={whole} />
                </Text>
              ) : null}
              {found.length === 0 ? null : (
                <Section name={t`Everyone’s teammates`}>
                  <TeammateRows moodOf={moodOf} teammates={found} you={you} />
                </Section>
              )}
            </div>
          </PillTabs>
          {whole || front || found.length === 0 ? null : (
            <NotAll count={teammates.length} />
          )}
          {more}
        </div>
      </div>
    </>
  );
};
