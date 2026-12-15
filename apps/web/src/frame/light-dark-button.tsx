import { Button } from "@grasp-os/ui/components/button";
import { Icon, MoonIcon, SunIcon } from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";
import { useEffect, useSyncExternalStore } from "react";

import {
  applyAccent,
  applyTheme,
  chooseTheme,
  onResolvedThemeChange,
  readAccent,
  readTheme,
  resolvedTheme,
} from "./theme.ts";

/**
 * Light or dark, as one quiet icon button for the onboarding and interview
 * bars: follows the system until pressed, then flips straight between light
 * and dark without a third "system" icon.
 */
export const LightDarkButton = ({
  owner,
  size = "icon-sm",
}: {
  owner: string;
  size?: "icon-xs" | "icon-sm" | "icon" | "icon-lg";
}) => {
  const { t } = useLingui();
  // Read where it is kept, and follow the system until this person chooses.
  const shown = useSyncExternalStore(onResolvedThemeChange, () =>
    resolvedTheme(owner)
  );
  // What theme.js painted first was whoever was here last; this is theirs.
  useEffect(() => {
    applyTheme(readTheme(owner));
    applyAccent(readAccent(owner));
  }, [owner]);
  const dark = shown === "dark";
  const label = dark ? t`Switch to light` : t`Switch to dark`;
  return (
    <Button
      aria-label={label}
      onClick={() => {
        chooseTheme(owner, dark ? "light" : "dark");
      }}
      size={size}
      tooltip={label}
      variant="ghost"
    >
      <Icon icon={dark ? MoonIcon : SunIcon} />
    </Button>
  );
};
