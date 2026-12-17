import { devInterviewPath } from "@grasp-os/shared/dev-reset";
import type { InterviewSession } from "@grasp-os/shared/interview-links";
import { interviewPagePath } from "@grasp-os/shared/page-paths";
import type { SignInOption } from "@grasp-os/shared/rpc";
import { Button } from "@grasp-os/ui/components/button";
import { Heading } from "@grasp-os/ui/components/heading";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { createRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import type { ReactNode } from "react";

import { forgetTyped, loadCoreStatus, signOut } from "../core-connection.ts";
import type { CoreConnection } from "../core-connection.ts";
import { TopError } from "../frame/top-error.tsx";
import { fromTheTop } from "../onboarding/field/poses.ts";
import { Route as rootRoute } from "../routes/__root.tsx";
import { signInErrorMessage, signInErrorSearch } from "../sign-in-errors.ts";
import { SignInOptions } from "../sign-in-options.tsx";
import {
  isRefused,
  leaveInterview,
  openInterview,
  reachInterview,
} from "./api.ts";
import { Actions, Page as Calm, Words } from "./calm.tsx";
import { jumpOnOpen } from "./dev-jump.tsx";
import { Frame } from "./frame.tsx";
import { holdSession, releaseInterview } from "./kept.ts";
import { stopLoop } from "./loop.ts";
import { InterviewPage, isPickingLanguage } from "./page.tsx";
import { StephenSpot } from "./stephen-spot.tsx";
import { StephenStage } from "./stephen-stage.tsx";

// Where someone's interview invitation leads (`/interviews`): their
// interview with Stephen, full screen, outside the app. They sign in with
// their company's sign-in first (GRA-1790): core opens the interview sent
// to the account signed in, and to nobody else; anyone else is told no
// interview waits for them, and nothing that was said (core's
// onboarding/interview-rpc.ts).

const styles = stylex.create({
  opening: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: space["3"],
  },
  stephen: { width: "184px", height: "184px" },
});

/** What the page shows. */
type Page =
  | { state: "loading" }
  | {
      state: "refused";
      message: string;
      /**
       * Someone is signed in: core answered, as it does for an account no
       * interview was sent to (`interview.not_found`).
       */
      signedIn: boolean;
    }
  | { state: "sign_in"; options: SignInOption[] }
  /**
   * No interview yet, but one is coming: no connection (`busy` false), or
   * core busy or failing. Either way it is tried again by itself, and
   * they can try at once.
   */
  | { state: "offline"; busy?: boolean }
  | { state: "open"; session: InterviewSession };

/** Asks to sign in; or, when core can't say how, tries again once it can. */
const askToSignIn = async (core: CoreConnection): Promise<Page> => {
  const { connected, signInOptions } = await loadCoreStatus(core);
  if (!connected) {
    return { state: "offline" };
  }
  // Grasp's staff open nobody's interview: only the company's sign-in.
  return {
    state: "sign_in",
    options: signInOptions.filter(({ staff }) => !staff),
  };
};

/**
 * On a local stack only (`vp run dev`): `/interviews?dev` gives whoever is
 * signed in an interview first, as it is now, however often the
 * onboarding starts over (core's onboarding/dev-reset.ts); a refusal of
 * any other opening goes there too, once. A build for anywhere else has
 * no such way: Vite leaves it out, and core has no such route there.
 */
let devGiven = false;

/** Whether a refusal goes to the local stack's own interview instead (`devGiven`). */
const fallsBackToDev = (): boolean =>
  import.meta.env.DEV &&
  // Tests hold the page to how it is for everyone else.
  import.meta.env.MODE !== "test" &&
  !devGiven;

/** Gives whoever is signed in on the local stack its interview, then opens it. */
const openDev = async (core: CoreConnection): Promise<Page> => {
  devGiven = true;
  let response: Response;
  try {
    response = await fetch(devInterviewPath, {
      method: "POST",
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    return { state: "offline" };
  }
  if (response.status === 401) {
    return await askToSignIn(core);
  }
  if (!response.ok) {
    return {
      state: "refused",
      message: "No interview could be given on this local stack.",
      signedIn: true,
    };
  }
  // oxlint-disable-next-line no-use-before-define -- the two call each other
  return await opened(core);
};

/** Opens the interview for whoever is signed in, or asks them to sign in. */
const opened = async (core: CoreConnection): Promise<Page> => {
  const answer = await openInterview();
  if (isRefused(answer) && answer.why !== "refused") {
    // Never a dead end, as an interview that isn't theirs is.
    return { state: "offline", busy: answer.why === "busy" };
  }
  if (isRefused(answer)) {
    if (answer.code === "interview.sign_in") {
      return await askToSignIn(core);
    }
    if (fallsBackToDev()) {
      return await openDev(core);
    }
    return {
      state: "refused",
      message: answer.message,
      signedIn: answer.code === "interview.not_found",
    };
  }
  // Back after stopping, it carries on where it was.
  holdSession(answer);
  // On a local stack, `?jump=` puts the interview where it asks first.
  await jumpOnOpen();
  return { state: "open", session: answer };
};

/**
 * Why no interview opens here, in the interview's own calm frame: the
 * serif title, one line under it, and what they can do about it.
 */
const Notice = ({
  title,
  message,
  failed = false,
  children,
}: {
  title: string;
  message: string;
  /** Core's refusal, with its reference for the person to quote. */
  failed?: boolean;
  /** What they can do about it, under what there is to say. */
  children?: ReactNode;
}) => (
  <Frame pose={fromTheTop}>
    <Calm>
      {/* A refusal is said in the bar at the top, as every error is; the page keeps its title. */}
      <Words line={failed ? undefined : message} title={title} />
      {failed ? <TopError>{message}</TopError> : null}
      {children === undefined ? null : <Actions>{children}</Actions>}
    </Calm>
  </Frame>
);

/** While it opens: Stephen over the words, until the screen it opens takes him on. */
const Loading = () => {
  const { t } = useLingui();
  return (
    <Frame plain>
      <Calm>
        <output {...stylex.props(styles.opening)}>
          <StephenSpot id="opening" step="opening" style={styles.stephen} />
          <Heading level={1} size="lg">
            {t`Opening your conversation…`}
          </Heading>
        </output>
      </Calm>
    </Frame>
  );
};

/**
 * Signs this browser out, and the page loads again, asking who signs in
 * (core-connection.ts `signOut`). A sign-out core didn't carry out leaves
 * the page as it is.
 */
const SignOut = ({ core }: { core: CoreConnection }) => {
  const { t } = useLingui();
  const signingOut = async (): Promise<void> => {
    try {
      await signOut(core);
    } catch {
      // Core didn't sign them out: the page stays as it is.
    }
  };
  return (
    <Button
      onClick={() => {
        void signingOut();
      }}
      variant="outline"
    >
      {t`Sign out`}
    </Button>
  );
};

/**
 * Why a sign-in on the way to an interview was refused: an account the
 * gate doesn't let in is one no interview went to (core's auth.ts), so
 * they are told which account to use; anything else as anywhere.
 */
const signInRefusal = (error: string, wrongAccount: string): string =>
  error === "not_open_yet" ? wrongAccount : signInErrorMessage(error);

/**
 * Before the interview: the company's sign-in, and that it is recorded
 * there, said before the button (GRA-1790), in the line under the title.
 */
const SignIn = ({
  options,
  error,
}: {
  options: SignInOption[];
  error: string | undefined;
}) => {
  const { t } = useLingui();
  return (
    <Frame pose={fromTheTop}>
      <Calm>
        <Words
          line={
            // One sentence a line: which account, then that it is recorded.
            <>
              {t`Use the work account your invitation was sent to.`}
              <br />
              {t`Your company’s sign-in records it, like every sign-in.`}
            </>
          }
          title={t`Sign in to open your conversation`}
        />
        <Actions>
          <TopError>
            {error === undefined
              ? undefined
              : signInRefusal(
                  error,
                  t`That account can't open this interview. Sign in with the work account your invitation was sent to.`
                )}
          </TopError>
          <SignInOptions
            error={undefined}
            // The refusal shows above, in the interview's own words.
            pickAccount={error !== undefined}
            fit
            // Whoever signs in here may not be who typed it: what anyone
            // typed in Grasp on this browser and didn't send goes.
            onLeave={() => {
              forgetTyped();
            }}
            options={options}
            returnTo={interviewPagePath}
          />
        </Actions>
      </Calm>
    </Frame>
  );
};

/** Calls `again` the moment the browser is back online, and every little while; returns what stops it. */
const tryAgainWhenOnline = (again: () => void): (() => void) => {
  window.addEventListener("online", again);
  const every = window.setInterval(again, 10_000);
  return () => {
    window.removeEventListener("online", again);
    window.clearInterval(every);
  };
};

/** One opening of the interview, and what it shows. */
const Visit = () => {
  const { t, i18n } = useLingui();
  // oxlint-disable-next-line no-use-before-define -- the route this is the page of
  const { core } = interviewsRoute.useRouteContext();
  // oxlint-disable-next-line no-use-before-define -- the route this is the page of
  const { error, dev } = interviewsRoute.useSearch();
  const [page, setPage] = useState<Page>({ state: "loading" });
  // Each try to open it again after no connection.
  const [attempt, setAttempt] = useState(0);
  // The page's calls go to the interview while it is here; once it is
  // gone, nothing more does, and what it held is let go of.
  useEffect(() => {
    reachInterview(core);
    return () => {
      stopLoop({ keep: false });
      releaseInterview();
      leaveInterview();
    };
  }, [core]);
  useEffect(() => {
    let current = true;
    const load = async (): Promise<void> => {
      // Opened again on each try after no connection (`attempt`).
      const next =
        dev === true && attempt === 0
          ? await openDev(core)
          : await opened(core);
      if (current) {
        setPage(next);
      }
    };
    void load();
    return () => {
      current = false;
    };
  }, [core, dev, attempt]);
  // No connection: tried again the moment the browser is back online, and every little while.
  const offline = page.state === "offline";
  useEffect(
    () =>
      offline
        ? tryAgainWhenOnline(() => {
            setAttempt((was) => was + 1);
          })
        : undefined,
    [offline]
  );
  switch (page.state) {
    case "loading": {
      return <Loading />;
    }
    case "refused": {
      return (
        <Notice
          failed
          message={page.message}
          title={t`This interview can't be opened`}
        >
          {/* Signed in with another account than the one the interview went
              to: a way out to sign in again. */}
          {page.signedIn ? <SignOut core={core} /> : null}
        </Notice>
      );
    }
    case "sign_in": {
      return <SignIn error={error} options={page.options} />;
    }
    case "offline": {
      return (
        <Notice
          message={
            page.busy === true
              ? t`Grasp is busy for a moment. Your interview opens by itself shortly.`
              : t`Grasp can't be reached right now. Your conversation opens by itself once you're back online.`
          }
          title={page.busy === true ? t`One moment` : t`No connection`}
        >
          <Button
            onClick={() => {
              setAttempt((was) => was + 1);
            }}
            variant="outline"
          >
            {t`Try again`}
          </Button>
        </Notice>
      );
    }
    case "open": {
      // Drawn afresh in each language.
      return <InterviewPage key={i18n.locale} session={page.session} />;
    }
    default: {
      return page satisfies never;
    }
  }
};

/**
 * The interview, opened afresh in each language, as the app's routes are
 * (app-routes.tsx), except for the one picked on its first step: nothing
 * was said yet, so that goes straight on to the next. Stephen's stage is
 * round all of it, so he is the same one throughout.
 */
const Interview = () => {
  const { i18n } = useLingui();
  const [visit, setVisit] = useState({ locale: i18n.locale, count: 0 });
  if (visit.locale !== i18n.locale) {
    setVisit({
      locale: i18n.locale,
      count: isPickingLanguage() ? visit.count : visit.count + 1,
    });
  }
  return (
    <StephenStage>
      <Visit key={visit.count} />
    </StephenStage>
  );
};

/** What the address may ask of the page. */
interface InterviewSearch {
  /** Why the last sign-in was refused. */
  error?: string;
  /** On a local stack, its own interview first (`openDev`). */
  dev?: true;
}

export const interviewsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: interviewPagePath,
  validateSearch: (search: Record<string, unknown>): InterviewSearch => ({
    ...signInErrorSearch(search),
    ...(import.meta.env.DEV && "dev" in search ? { dev: true } : {}),
  }),
  component: Interview,
});
