import { Button } from "@grasp-os/ui/components/button";
import { useLingui } from "@lingui/react/macro";
import { createRouter, RouterProvider } from "@tanstack/react-router";
import type { ErrorComponentProps } from "@tanstack/react-router";

import { CoreConnection } from "./core/core-connection.ts";
import { useRouteErrorReason } from "./errors/route-error-reason.ts";
import { TopError } from "./frame/top-error.tsx";
import { UiWords } from "./frame/ui-words.tsx";
import { Actions, Page as Calm, Words } from "./interview/calm-screen.tsx";
import { Frame } from "./interview/frame.tsx";
import { interviewsRoute } from "./interview/route.tsx";
import { fromTheTop } from "./onboarding/field/poses.ts";
import { Route as rootRoute } from "./routes/__root.tsx";

// Someone's own interview (`/interviews`), loaded by main.tsx without the
// rest of the app (lean-pages.ts `routesAt`): the people who open it are
// employees, often on a phone, who see nothing of Grasp but this page.
// The app's route tree (routeTree.gen.ts) imports what every route checks
// before it loads, and much of the app comes with it; this tree holds the
// root and the interview alone. The interview leads nowhere else in the
// app: signing in leaves for core's sign-in and comes back here, and
// signing out loads the page anew.

const routeTree = rootRoute.addChildren([interviewsRoute]);

// Its own connection to core, as the app's: when the session ends, the
// Apps' addresses forget what they kept and the page loads again, asking
// who signs in (core/core-connection.ts `#leave`).
const core = new CoreConnection({});

/**
 * The interview failed to show: why, as anywhere in the app
 * (errors/route-error-reason.ts), laid out as the interview's own notices, and
 * trying again loads the page anew.
 */
const InterviewError = ({ error }: ErrorComponentProps) => {
  const { t } = useLingui();
  const reason = useRouteErrorReason(error);
  return (
    <Frame pose={fromTheTop}>
      <Calm>
        <Words title={t`This page didn't load`} />
        <TopError>{reason}</TopError>
        <Actions>
          <Button
            onClick={() => {
              window.location.reload();
            }}
            variant="outline"
          >
            {t`Try again`}
          </Button>
        </Actions>
      </Calm>
    </Frame>
  );
};

/** An address under the interview's page that is none of it, laid out as the interview's own notices. */
const InterviewNotFound = () => {
  const { t } = useLingui();
  return (
    <Frame pose={fromTheTop}>
      <Calm>
        <Words
          line={t`The address may be wrong, or the page was moved or removed.`}
          title={t`This page is not here`}
        />
      </Calm>
    </Frame>
  );
};

const router = createRouter({
  routeTree,
  context: { core },
  defaultErrorComponent: InterviewError,
  defaultNotFoundComponent: InterviewNotFound,
});

/**
 * The pattern of the route the page is on, never its URL: what main.tsx
 * reports an uncaught error with.
 */
export const routePattern = (): string | undefined =>
  router.state.matches.at(-1)?.fullPath;

/**
 * The interview, mounted afresh in each language, as the app's routes are
 * (app-routes.tsx). Damsko's components say their own words here too.
 */
export const Routes = () => {
  const { i18n } = useLingui();
  return (
    <UiWords>
      <RouterProvider key={i18n.locale} router={router} />
    </UiWords>
  );
};
