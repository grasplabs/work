import { size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { inboxStyles } from "../inbox-styles.ts";
import { DayView } from "./day-view.tsx";
import { PreferencesPanel, TuneButton } from "./preferences-panel.tsx";
import { labDayFor } from "./sample-cards.ts";
import { toolDayFor } from "./sample-tools.ts";

// Home as Grasp's staff see it for now: the day as Grasp would draw it,
// on sample cards (sample-cards.ts, sample-tools.ts), to show and try the
// design. Everyone else's Home is what waits on them (inbox-page.tsx);
// the route chooses (routes/_shell.inbox.tsx). Tune Home opens
// the person's preferences in a popup over the day (preferences-panel.tsx).

const styles = stylex.create({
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
  tune: {
    position: "absolute",
    insetBlockStart: space["2.5"],
    insetInlineEnd: space["12"],
    zIndex: 10,
  },
});

/** Home on the sample day, calm without a top bar, with Tune Home in the top corner. */
export const DayPage = ({ name }: { name: string }) => {
  const { i18n } = useLingui();
  const day = labDayFor(i18n.locale);
  const tools = toolDayFor(i18n.locale);
  return (
    <div {...stylex.props(inboxStyles.page)}>
      <div {...stylex.props(inboxStyles.column)}>
        <div {...stylex.props(styles.tune)}>
          <TuneButton />
        </div>
        <div {...stylex.props(styles.pane)}>
          <DayView day={day} name={name} tools={tools} />
        </div>
      </div>
      <PreferencesPanel tools={tools} />
    </div>
  );
};
