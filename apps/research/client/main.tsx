import "@grasp-os/web/styles.css";
import "@grasp-os/web/theme.js";
import { UiWords } from "@grasp-os/web/frame/ui-words";
import { startI18n } from "@grasp-os/web/i18n";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { createRoot } from "react-dom/client";

import { InterviewVisit, privateLinkOf } from "./interview.tsx";
import { Pages } from "./pages.tsx";
import { useAddress } from "./router.ts";
import { inviteOf, routeOf } from "./routes.ts";

// A private link always arrives as a page load, never by a move inside the
// site: read it once, as the interview's screens always have.
const invite = inviteOf(location.pathname);
const link = invite === null ? null : privateLinkOf(invite);

const Site = () => {
  const address = useAddress();
  const { pathname } = new URL(address, location.origin);
  return <Pages route={routeOf(pathname)} />;
};

const boot = async () => {
  await startI18n("whole");
  const root = document.querySelector("#root");
  if (root) {
    createRoot(root).render(
      <I18nProvider i18n={i18n}>
        <UiWords>
          {link === null ? <Site /> : <InterviewVisit link={link} />}
        </UiWords>
      </I18nProvider>
    );
  }
};
void boot();
