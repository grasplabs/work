import { size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { DayView } from "./day-view.tsx";
import { PreferencesPanel } from "./preferences-panel.tsx";
import { labDayFor } from "./sample-cards.ts";
import { toolDayFor } from "./sample-tools.ts";

// Home as Grasp's staff see it for now: the day as Grasp would draw it,
// on sample cards (sample-cards.ts, sample-tools.ts), to show and try the
// design. Everyone else's Home is what waits on them (inbox-page.tsx);
// the route chooses (routes/_shell.inbox.tsx). Tune Home sits under the
// day's list and opens preferences in a popup over the day (preferences-panel.tsx).

const styles = stylex.create({
  page: {
    display: "flex",
    height: "100%",
    minHeight: 0,
  },
  column: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minWidth: 0,
    minHeight: 0,
  },
  pane: {
    flexGrow: 1,
    minHeight: 0,
    overflowY: "auto",
    paddingBlockStart: `calc(${size.appShellBar} + ${space["3"]})`,
    // Room for the chat's box and, over it, a notice such as "Connect an
    // AI provider", so the last row is never under them.
    paddingBlockEnd: `calc(${space["24"]} + ${space["24"]})`,
    paddingInline: space["6"],
  },
});

/** Home on the sample day, calm without a top bar, with preferences popup when open. */
export const DayPage = ({ name }: { name: string }) => {
  const { i18n } = useLingui();
  const day = labDayFor(i18n.locale);
  const tools = toolDayFor(i18n.locale);
  return (
    <div {...stylex.props(styles.page)}>
      <div {...stylex.props(styles.column)}>
        <div {...stylex.props(styles.pane)}>
          <DayView day={day} name={name} tools={tools} />
        </div>
      </div>
      <PreferencesPanel tools={tools} />
    </div>
  );
};
