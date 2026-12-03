import { Button } from "@grasp-os/ui/components/button";
import { Text } from "@grasp-os/ui/components/text";
import { colors, font, radius, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { Cell, InMode, Section } from "./basis-parts.tsx";
import { DoneMark } from "./done-mark.tsx";
import type { LabDay } from "./lab-day.ts";
import { DayCards } from "./stream.tsx";
import type { ToolDay } from "./tools-day.ts";

// Two references for the day: the mark for something finished, in light
// and dark, and the card's main action outlined as in the reference card or
// filled in the brand colour.

const styles = stylex.create({
  modes: {
    display: "grid",
    gridTemplateColumns: "1fr 1fr",
    borderRadius: radius.lg,
    overflow: "clip",
  },
  mode: {
    display: "flex",
    flexDirection: "column",
    gap: space["3"],
    padding: space["4"],
    backgroundColor: colors.background,
    color: colors.foreground,
  },
  sizes: { display: "flex", alignItems: "center", gap: space["3"] },
  line: {
    display: "flex",
    alignItems: "center",
    gap: space["3"],
    minWidth: 0,
  },
  struck: {
    textDecorationLine: "line-through",
    color: colors.mutedForeground,
    fontSize: font.textBase,
  },
  head: { display: "flex", flexDirection: "column", minWidth: 0 },
  top: { alignItems: "flex-start" },
  muted: { color: colors.mutedForeground },
});

/** The mark in one mode: at 16 and 20px, then as a list row and a card's head. */
const InContext = ({ mode }: { mode: "light" | "dark" }) => {
  const { t } = useLingui();
  return (
    <InMode mode={mode}>
      <div {...stylex.props(styles.mode)}>
        <div {...stylex.props(styles.sizes)}>
          <DoneMark />
          <DoneMark scale="md" />
        </div>
        <div {...stylex.props(styles.line)}>
          <DoneMark />
          <span
            {...stylex.props(styles.struck)}
          >{t`Send the Q4 forecast`}</span>
        </div>
        <div {...stylex.props(styles.line, styles.top)}>
          <DoneMark scale="md" />
          <span {...stylex.props(styles.head)}>
            <span {...stylex.props(styles.muted)}>
              <Text as="span">{t`Approve Kestrel's contract change`}</Text>
            </span>
            <Text as="span" color="muted" size="xs">
              {t({ message: "Approved", context: "a card's result" })}
            </Text>
          </span>
        </div>
      </div>
    </InMode>
  );
};

/** The done mark, light and dark, with a way to see it draw in again. */
export const DoneSection = () => {
  const { t } = useLingui();
  const [round, setRound] = useState(0);
  return (
    <Section
      about={t`Every finished mark in the inbox: the list's rows, a card's finished head and a sent reply. A solid disc in the page's ink with the check knocked out, drawn in once on Damsko's swap.`}
      id="basis-done"
      wide
      title={t`10. The done check`}
    >
      <Cell key={round} letter="A" note={t`The one done check.`}>
        <div {...stylex.props(styles.modes)}>
          <InContext mode="light" />
          <InContext mode="dark" />
        </div>
      </Cell>
      <div>
        <Button
          onClick={() => {
            setRound((was) => was + 1);
          }}
          variant="outline"
        >
          {t`Draw it in again`}
        </Button>
      </div>
    </Section>
  );
};

/** The card's main action outlined, as in the reference card, or filled in the brand colour. */
export const MainActionSection = ({
  day,
  tools,
}: {
  day: LabDay;
  tools: ToolDay;
}) => {
  const { t } = useLingui();
  return (
    <Section
      about={t`The same card twice. The day uses the outlined one.`}
      id="basis-main"
      wide
      title={t`11. The main action: outlined or filled`}
    >
      <Cell letter={t`Outlined`} note={t`As in the reference card`}>
        <DayCards day={day} ids={["sharepoint"]} tools={tools} />
      </Cell>
      <Cell letter={t`Filled`} note={t`Our green button`}>
        <DayCards day={day} filled ids={["sharepoint"]} tools={tools} />
      </Cell>
    </Section>
  );
};
