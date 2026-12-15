import { useFieldControl } from "@grasp-os/ui/components/field";
import { colors } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useSyncExternalStore } from "react";

import {
  accentIds,
  chooseAccent,
  onThemeChange,
  readAccent,
  readThemeId,
} from "../frame/theme.ts";
import type { AccentId } from "../frame/theme.ts";
import { ColourDots } from "./colour-dots.tsx";
import { SettingRow } from "./section.tsx";

// Settings › Appearance: the person's accent, the colour of what acts and
// what is chosen, over whichever theme they have (frame/theme.ts keeps it),
// as a row of dots (colour-dots.tsx). The whole page takes a colour as it is
// chosen, so the page is the preview.

const styles = stylex.create({
  // The accent's own glass, as a button in it is drawn, in the tokens its element sets.
  glass: {
    backgroundColor: colors.primary,
    backgroundImage: colors.primaryLight,
  },
});

/** The accents, named by the row's label. */
const Accents = ({ userId }: { userId: string }) => {
  const { t } = useLingui();
  const field = useFieldControl();
  // Read where they are kept, so a choice made in another tab shows here too.
  const chosen = useSyncExternalStore(onThemeChange, () => readAccent(userId));
  const theme = useSyncExternalStore(onThemeChange, () => readThemeId(userId));
  const names: Record<AccentId, string> = {
    default: t({ message: "Default", context: "an accent colour" }),
    emerald: t({ message: "Emerald", context: "an accent colour" }),
    cobalt: t({ message: "Cobalt", context: "an accent colour" }),
    violet: t({ message: "Violet", context: "an accent colour" }),
    amber: t({ message: "Amber", context: "an accent colour" }),
    rose: t({ message: "Rose", context: "an accent colour" }),
    graphite: t({ message: "Graphite", context: "an accent colour" }),
  };
  return (
    <ColourDots
      aria-labelledby={field?.["aria-labelledby"]}
      chosen={chosen}
      dots={accentIds.map((accent) => ({
        value: accent,
        name: names[accent],
        fill: styles.glass,
        // Each dot is drawn in its own accent's tokens; the default's in
        // the theme's, restated here so the accent in use doesn't reach it.
        tokens:
          accent === "default"
            ? { "data-theme": theme }
            : { "data-accent": accent },
      }))}
      id={field?.id}
      onChoose={(accent) => {
        chooseAccent(userId, accent);
      }}
    />
  );
};

/** The person's accent, chosen by its colour, as a setting's row. */
export const AccentRow = ({ userId }: { userId: string }) => {
  const { t } = useLingui();
  return (
    <SettingRow
      label={t({
        message: "Accent",
        context: "the colour of buttons and selections",
      })}
    >
      <Accents userId={userId} />
    </SettingRow>
  );
};
