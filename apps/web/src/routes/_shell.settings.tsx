import { Container } from "@grasp-os/ui/components/container";
import { PageHeader } from "@grasp-os/ui/components/page-header";
import { useLingui } from "@lingui/react/macro";
import { createFileRoute, Outlet } from "@tanstack/react-router";

import { useShownPage } from "../current-page.ts";
import { CalmPage } from "../frame/calm-page.tsx";
import { sectionsFor } from "../settings/sections.ts";

// Settings: the workspace and who may do what in it, then one's own
// account, one section at a time, each under its own name as the page's
// one header. The sections, their groups and who sees each are data
// (settings/sections.ts); the sidebar lists them while the person is in
// Settings (frame/app-sidebar.tsx), on a phone in its sheet.
//
// A section stands in one column in the page's middle, Damsko's
// settings column (Container `sm`, 40rem): a settings page needs no more, and its rows
// read as one group. Its loading state stands in the same column. A
// section whose layout needs a wider column (Storage) says `roomy`
// (Container `lg`); one that needs the page's whole width (the Audit
// trail's log beside its details) says `wide`.

/** Settings: the section the address names, under its name. */
const SettingsLayout = () => {
  const { t, i18n } = useLingui();
  // The header names the section shown (current-page.ts): the one
  // beneath it, its skeleton included, never one still being opened
  // or one left.
  const { pathname } = useShownPage();
  const { identity } = Route.useRouteContext();
  const current = sectionsFor(identity).find((section) =>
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
        <Container size={current?.roomy === true ? "lg" : "sm"}>
          {header}
          <Outlet />
        </Container>
      )}
    </CalmPage>
  );
};

export const Route = createFileRoute("/_shell/settings")({
  component: SettingsLayout,
});
