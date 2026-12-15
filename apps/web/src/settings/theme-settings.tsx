import { FieldGroup } from "@grasp-os/ui/components/field";
import {
  isThemeId,
  isThemeMode,
  themeModes,
} from "@grasp-os/ui/components/theme-toggle";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@grasp-os/ui/components/toggle-group";
import { colors, radius, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useSyncExternalStore } from "react";

import {
  chooseTheme,
  chooseThemeId,
  onThemeChange,
  readTheme,
  readThemeId,
} from "../frame/theme.ts";
import { AccentRow } from "./accent-settings.tsx";
import { SettingRow, SettingsGroup } from "./section.tsx";

// Settings › Appearance: how Grasp looks for this person: light, dark or
// the device's, its colours (Damsko's themes), and the accent over them
// (accent-settings.tsx), each a row. A choice is kept as it is pressed
// (frame/theme.ts keeps it, as the person menu's Appearance does), and the
// page takes it at once.

// The themes' names are their own, as a product's are.
const surfaces = [
  { id: "evergreen", name: "Evergreen" },
  { id: "pine", name: "Pine" },
  { id: "paper", name: "Paper" },
] as const;

const styles = stylex.create({
  // A theme's ground and its action colour, half each, in the tokens its element sets.
  swatch: {
    flexShrink: 0,
    width: space["3"],
    height: space["3"],
    borderRadius: radius.circle,
    backgroundImage: `linear-gradient(135deg, ${colors.background} 50%, ${colors.primary} 50%)`,
    boxShadow: size.borderStrong,
    // A sample of a colour: it is the colour in forced colours too.
    forcedColorAdjust: "none",
  },
});

/** The mode, the surface and the accent, a row each. */
export const ThemeSettings = ({ userId }: { userId: string }) => {
  const { t } = useLingui();
  // Read where it is kept, so a choice made in another tab shows here too.
  const mode = useSyncExternalStore(onThemeChange, () => readTheme(userId));
  const theme = useSyncExternalStore(onThemeChange, () => readThemeId(userId));
  const modes = {
    light: t`Light`,
    dark: t`Dark`,
    system: t`System`,
  };
  return (
    <SettingsGroup flush title={t`Theme & colour`}>
      <FieldGroup controls="fit">
        <SettingRow label={t`Mode`}>
          <ToggleGroup
            onValueChange={([next]) => {
              if (isThemeMode(next)) {
                chooseTheme(userId, next);
              }
            }}
            size="sm"
            value={[mode]}
          >
            {themeModes.map((each) => (
              <ToggleGroupItem key={each} value={each}>
                {modes[each]}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </SettingRow>
        <SettingRow
          label={t({ message: "Surface", context: "the theme's colours" })}
        >
          <ToggleGroup
            onValueChange={([next]) => {
              if (isThemeId(next)) {
                chooseThemeId(userId, next);
              }
            }}
            size="sm"
            value={[theme]}
          >
            {surfaces.map(({ id, name }) => (
              <ToggleGroupItem key={id} value={id}>
                <span
                  aria-hidden="true"
                  data-theme={id}
                  {...stylex.props(styles.swatch)}
                />
                {name}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </SettingRow>
        <AccentRow userId={userId} />
      </FieldGroup>
    </SettingsGroup>
  );
};
