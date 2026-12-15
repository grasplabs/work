import type { ViewedApp } from "@grasp-os/shared/apps";
import { canBuild } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";

// An App's settings sections on their own: their list (settings-rail.tsx)
// and their address (the routes' validateSearch) come with the app, its
// settings page (app-settings.tsx) doesn't.

/** The sections, in the order the list shows them. */
export const appSettingsSections = [
  "general",
  "sharing",
  "history",
  "connections",
  "webhooks",
] as const;

export type AppSettingsSection = (typeof appSettingsSections)[number];

/** A section named in an address, or none for anything else. */
export const settingsSectionOf = (
  value: unknown
): AppSettingsSection | undefined =>
  appSettingsSections.find((section) => section === value);

export const sectionLabels: Record<AppSettingsSection, MessageDescriptor> = {
  general: msg({ message: "General", context: "an app's settings section" }),
  sharing: msg({ message: "Sharing", context: "an app's settings section" }),
  history: msg({ message: "History", context: "an app's settings section" }),
  connections: msg({
    message: "Connections",
    context: "an app's settings section",
  }),
  webhooks: msg({ message: "Webhooks", context: "an app's settings section" }),
};

/** The sections `identity` sees of `app`. */
export const shownSections = (
  app: ViewedApp,
  identity: Identity
): AppSettingsSection[] => {
  const builder = app.role === "builder";
  const shown: Record<AppSettingsSection, boolean> = {
    general: true,
    sharing: true,
    // Core lists versions and webhooks to its builders alone.
    history: builder,
    connections: canBuild(identity.role),
    webhooks: builder,
  };
  return appSettingsSections.filter((section) => shown[section]);
};
