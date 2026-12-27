import type { Identity } from "@grasp-os/shared/rpc";
import { Container } from "@grasp-os/ui/components/container";
import { PageHeader } from "@grasp-os/ui/components/page-header";
import { useLingui } from "@lingui/react/macro";
import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";

import { useShownPage } from "../current-page.ts";
import { CalmPage } from "../frame/calm-page.tsx";
import { mayOpen, sectionsFor } from "../settings/sections.ts";

// Settings: the workspace and who may do what in it, then one's own
// account, one section at a time, each under its own name as the page's
// one header. The sections, their groups and who sees each are data
// (settings/sections.ts); the sidebar lists them while the person is in
// Settings (frame/app-sidebar.tsx), on a phone in its sheet.
//
// A section stands in one column in the page's middle, Damsko's
// settings column (Container `sm`, 40rem): a settings page needs no more, and its rows
// read as one group. Its loading state stands in the same column. Only a
// section that needs the room (the Audit trail's log beside its details)
// says `wide` and keeps the page's whole width.

/** Who is looking: Grasp's staff have no AI of their own here. */
const viewerOf = (identity: Identity) => ({
  role: identity.role,
  personalAvailable: !identity.staff,
});

/** Settings: the section the address names, under its name. */
const SettingsLayout = () => {
  const { t, i18n } = useLingui();
  // The header names the section shown (current-page.ts): the one
  // beneath it, its skeleton included, never one still being opened
  // or one left.
  const { pathname } = useShownPage();
  const { identity } = Route.useRouteContext();
  const current = sectionsFor(viewerOf(identity)).find((section) =>
    pathname.startsWith(section.href)
  );
  // One header: the section's own name; the sidebar names Settings.
  const header = (
    <PageHeader
      size="sm"
      title={current === undefined ? t`Settings` : i18n._(current.label)}
    />
  );
  return (
    <CalmPage>
      {current?.wide === true ? (
        <>
          {header}
          <Outlet />
        </>
      ) : (
        <Container size="sm">
          {header}
          <Outlet />
        </Container>
      )}
    </CalmPage>
  );
};

export const Route = createFileRoute("/_shell/settings")({
  // Someone who follows a link to a section that isn't for them goes to
  // their own settings: core refuses them all the same, this only spares
  // them a refusal.
  beforeLoad: ({ context: { identity }, location: { pathname } }) => {
    if (!mayOpen(pathname, viewerOf(identity))) {
      // oxlint-disable-next-line typescript/only-throw-error -- the router redirects on a thrown redirect
      throw redirect({ to: "/settings/profile", replace: true });
    }
  },
  component: SettingsLayout,
});
