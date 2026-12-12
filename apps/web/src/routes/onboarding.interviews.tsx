import { Toaster } from "@grasp-os/ui/components/toast";
import {
  createFileRoute,
  redirect,
  useNavigate,
  useRouter,
} from "@tanstack/react-router";
import type { ReactNode } from "react";

import {
  InterviewsFrame,
  InterviewsPlaceholders,
} from "../brain/interviews-loading.tsx";
import { readInterviews } from "../brain/interviews-read.ts";
import { InterviewsPanel } from "../brain/interviews.tsx";
import { shellStatus } from "../core-connection.ts";
import { CoreTimeoutError, timeoutMs } from "../core.ts";
import {
  heldInterviewsPage,
  heldWhileOnboarding,
  onboardingIsBehind,
} from "../landing.ts";
import { CalmFrame } from "../onboarding/calm-frame.tsx";
import { returnPathOf, signInErrorSearch } from "../sign-in-errors.ts";

// Brain › Interviews' page (brain/interviews.tsx) alone, for the company's
// admins while its onboarding isn't behind them (landing.ts): in the
// onboarding's own frame, outside the shell, so nothing of the platform is
// drawn round it or read for it (no Brain, no chats, no search, no models).
// Back leads to the setup, and the frame's way out signs out. Once the
// onboarding is behind them, the page is the Brain's again.

/** The onboarding's frame round the page, with its way back to the setup and the page's toasts. */
const AloneFrame = ({ children }: { children: ReactNode }) => {
  const { identity } = Route.useRouteContext();
  const navigate = useNavigate();
  return (
    <>
      <CalmFrame
        userId={identity.userId}
        ways={{
          onBack: () => {
            void navigate({ to: "/setup" });
          },
        }}
        wide
      >
        <InterviewsFrame>{children}</InterviewsFrame>
      </CalmFrame>
      {/* Outside the shell, so with a Toaster of its own, beside the frame as the shell's is. */}
      <Toaster />
    </>
  );
};

const InterviewsAlone = () => {
  const router = useRouter();
  return (
    <AloneFrame>
      <InterviewsPanel
        loaded={Route.useLoaderData()}
        reread={async () => {
          // This page alone, waited for: a change shows once it is read again.
          await router.invalidate({
            filter: (match) => match.routeId === Route.id,
            sync: true,
          });
        }}
      />
    </AloneFrame>
  );
};

/** The page while it is read, in its frame. */
const InterviewsAloneLoading = () => (
  <AloneFrame>
    <InterviewsPlaceholders />
  </AloneFrame>
);

export const Route = createFileRoute("/onboarding/interviews")({
  beforeLoad: async ({ context: { core }, location }) => {
    const [{ connected, identity }, behind] = await Promise.all([
      shellStatus(core),
      onboardingIsBehind(core),
    ]);
    if (!connected) {
      // Core out of reach: the page's error says so, with a way to ask again.
      throw new CoreTimeoutError(timeoutMs);
    }
    if (identity === undefined) {
      // oxlint-disable-next-line typescript/only-throw-error -- the router redirects on a thrown redirect
      throw redirect({
        to: "/sign-in",
        search: {
          returnTo: returnPathOf(location.pathname, location.searchStr),
          ...signInErrorSearch(location.search),
        },
      });
    }
    // A guest reaches the Apps shared with them alone (routes/guest.tsx).
    if (identity.guest === true) {
      // oxlint-disable-next-line typescript/only-throw-error -- the router redirects on a thrown redirect
      throw redirect({ to: "/guest", replace: true });
    }
    // Only for an admin held here: anyone else goes where they are held,
    // and an admin, once the onboarding is behind them, to the Brain's page.
    const held = heldWhileOnboarding({
      path: heldInterviewsPage,
      identity,
      behind,
    });
    if (held !== heldInterviewsPage) {
      // oxlint-disable-next-line typescript/only-throw-error -- the router redirects on a thrown redirect
      throw redirect({ to: held ?? "/brain/interviews", replace: true });
    }
    return { identity };
  },
  pendingComponent: InterviewsAloneLoading,
  component: InterviewsAlone,
  loader: async ({ abortController, context: { core } }) =>
    await readInterviews(core, abortController.signal),
});
