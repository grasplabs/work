import { createFileRoute } from "@tanstack/react-router";

import { ChatLookSettings } from "../settings/chat-look-settings.tsx";
import { SettingsError } from "../settings/section.tsx";
import { ThemeSettings } from "../settings/theme-settings.tsx";

// Settings → Appearance: how Grasp looks for this person, in two cards:
// the theme and its colours (settings/theme-settings.tsx), and Chat
// (settings/chat-look-settings.tsx).

const Appearance = () => {
  const { identity } = Route.useRouteContext();
  return (
    <>
      <ThemeSettings userId={identity.userId} />
      <ChatLookSettings userId={identity.userId} />
    </>
  );
};

export const Route = createFileRoute("/_shell/settings/appearance")({
  errorComponent: SettingsError,
  component: Appearance,
});
