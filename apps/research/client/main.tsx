import "../../web/src/styles.css";
import "../../web/src/theme.js";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { createRoot } from "react-dom/client";

import { UiWords } from "../../web/src/frame/ui-words.tsx";
import { startI18n } from "../../web/src/i18n.ts";
import { InterviewVisit, privateLinkOf } from "./interview.tsx";
import { Portal as Pages } from "./pages.tsx";
import { useAddress } from "./router.ts";
import { interviewPath, inviteOf, routeOf } from "./routes.ts";

// Invitations sent before the portal held their links at the root, on the
// old host. Remove with direct .app access in the first release of 2028
// (src/routing.ts), after the 365-day invitation retention window.
if (location.pathname === "/" && inviteOf(location.search) !== null) {
  history.replaceState(
    null,
    "",
    interviewPath + location.search + location.hash
  );
}

// A private link always arrives as a page load, never by a move inside the
// portal: read it once, as the interview's screens always have.
const invite =
  location.pathname === interviewPath ? inviteOf(location.search) : null;
const link = invite === null ? null : privateLinkOf(invite);

const Portal = () => {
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
          {link === null ? <Portal /> : <InterviewVisit link={link} />}
        </UiWords>
      </I18nProvider>
    );
  }
};
void boot();
