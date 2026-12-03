import { Avatar, AvatarFallback } from "@grasp-os/ui/components/avatar";
import { Badge } from "@grasp-os/ui/components/badge";
import { Card } from "@grasp-os/ui/components/card";
import { Heading } from "@grasp-os/ui/components/heading";
import { Stat } from "@grasp-os/ui/components/stat";
import { Text } from "@grasp-os/ui/components/text";
import { CheckIcon, ClockIcon } from "@grasp-os/ui/lib/icons";
import { media, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

import { Pill } from "../pill.tsx";
import type { LabDay, LabSourceKind } from "./lab-day.ts";
import { AppPill, OldAppPill, PeopleHover } from "./sources.tsx";

// The board's Pills section: the pills as they were beside the pills
// drawn with Haz's geometry (pill.tsx), the same ones in light and in
// dark, so the change can be judged at a glance: app pills, the time, a
// status, people, and the deal's figure with where it came from.

const styles = stylex.create({
  section: { display: "flex", flexDirection: "column", gap: space["4"] },
  grid: {
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 1fr)",
      [media.lg]: "repeat(2, minmax(0, 1fr))",
    },
    gap: space["4"],
  },
  mode: { display: "contents" },
  panel: { display: "flex", flexDirection: "column", gap: space["4"] },
  row: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
  },
  figure: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "flex-end",
    gap: space["3"],
  },
});

const kinds: readonly LabSourceKind[] = [
  "gmail",
  "calendar",
  "meet",
  "granola",
  "drive",
  "attio",
];
const names: Record<LabSourceKind, string> = {
  gmail: "Gmail",
  calendar: "Google Calendar",
  meet: "Google Meet",
  granola: "Granola",
  drive: "Google Drive",
  attio: "Attio",
};

/** The pills one way: as they were, or with the geometry. */
const Set = ({ after, day }: { after: boolean; day: LabDay }) => {
  const { meeting, deal } = day;
  const App = after ? AppPill : OldAppPill;
  return (
    <>
      <div {...stylex.props(styles.row)}>
        {kinds.map((kind) => (
          <App key={kind} kind={kind}>
            {names[kind]}
          </App>
        ))}
      </div>
      <div {...stylex.props(styles.row)}>
        {after ? (
          <>
            <Pill lead={{ icon: ClockIcon }}>{meeting.span}</Pill>
            <Pill lead={{ icon: CheckIcon }} tone="success">
              {deal.stage}
            </Pill>
            <PeopleHover
              href={meeting.calendarHref}
              meeting={meeting.title}
              people={meeting.people}
            />
          </>
        ) : (
          <>
            <Badge icon={ClockIcon} variant="secondary">
              {meeting.span}
            </Badge>
            <Badge variant="success">{deal.stage}</Badge>
            {meeting.people.map(({ name }) => (
              <Avatar key={name} name={name} size="sm">
                <AvatarFallback />
              </Avatar>
            ))}
          </>
        )}
      </div>
      {after ? (
        <div {...stylex.props(styles.row)}>
          <AppPill kind="attio" value={deal.amount}>
            {deal.amountLabel}
          </AppPill>
          {deal.facts.map(({ label, value }) => (
            <Pill key={label} value={value}>
              {label}
            </Pill>
          ))}
        </div>
      ) : (
        <div {...stylex.props(styles.figure)}>
          <Stat label={deal.amountLabel} unstyled value={deal.amount} />
          <OldAppPill kind="attio">{deal.amountSource.label}</OldAppPill>
        </div>
      )}
    </>
  );
};

/** One panel: before or after, in one mode. */
const Panel = ({
  mode,
  after,
  title,
  day,
}: {
  mode: "light" | "dark";
  after: boolean;
  title: ReactNode;
  day: LabDay;
}) => (
  <div data-mode={mode} {...stylex.props(styles.mode)}>
    <Card>
      <div {...stylex.props(styles.panel)}>
        <Text color="muted" size="sm">
          {title}
        </Text>
        <Set after={after} day={day} />
      </div>
    </Card>
  </div>
);

/** The Pills section: before and after, in light and in dark. */
export const PillsCompare = ({ day }: { day: LabDay }) => {
  const { t } = useLingui();
  return (
    <section {...stylex.props(styles.section)}>
      <Heading level={2} size="xs">
        {t({ message: "Pills", context: "the board's section on pills" })}
      </Heading>
      <Text color="muted" size="sm">
        {t`Before, and after with Haz's geometry: a mark or face concentric with the round end, the gap the same room, and the words given back what the curve takes from them.`}
      </Text>
      <div {...stylex.props(styles.grid)}>
        <Panel after={false} day={day} mode="light" title={t`Before, light`} />
        <Panel after day={day} mode="light" title={t`After, light`} />
        <Panel after={false} day={day} mode="dark" title={t`Before, dark`} />
        <Panel after day={day} mode="dark" title={t`After, dark`} />
      </div>
    </section>
  );
};
