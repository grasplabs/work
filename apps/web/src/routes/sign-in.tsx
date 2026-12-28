import {
  interviewPagePath,
  isInterviewPagePath,
} from "@grasp-os/shared/page-paths";
import type { SignInOption } from "@grasp-os/shared/rpc";
import { LockIcon } from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { createFileRoute, redirect } from "@tanstack/react-router";
import { useState } from "react";
import { z } from "zod";

import {
  GoogleLogo,
  GraspLogo,
  MicrosoftLogo,
} from "../connections/brand-logos.ts";
import { forgetTyped, loadCoreStatus } from "../core/core-connection.ts";
import { deadline } from "../core/core.ts";
import { LanguageButton } from "../frame/language-button.tsx";
import { OnboardingFrame } from "../frame/onboarding-frame.tsx";
import { GuestCodeSignIn } from "../sign-in/guest-sign-in.tsx";
import {
  signInErrorMessage,
  signInErrorSearch,
} from "../sign-in/sign-in-errors.ts";
import { SignIn as SignInPage, staffProviderId } from "../sign-in/sign-in.tsx";
import type { SignInNotice } from "../sign-in/sign-in.tsx";
import { useLeave } from "../sign-in/use-leave.ts";

// Where the product sends whoever isn't signed in (routes/_shell.tsx),
// with the page to go back to. Someone already signed in goes straight
// back there.

const signInPath = "/sign-in";

/** A provider's own mark, by the key core gives it; a lock for one with no mark here. */
const marks: Readonly<Record<string, IconData>> = {
  [staffProviderId]: GraspLogo,
  microsoft: MicrosoftLogo,
  google: GoogleLogo,
};

/** Refusals that are no fault of the person's: said plainly, not as a refusal. */
const plainCodes = new Set(["not_open_yet"]);

/**
 * What no path of this site holds: control characters and spaces, which
 * browsers drop from an address (`/\t/evil.test` is `//evil.test`), and
 * backslashes, which they read as `/` (`/\evil.test`).
 */
// oxlint-disable-next-line no-control-regex -- control characters are what it looks for
const unsafeInPath = /[\u0000- \u007F\\]/u;

/**
 * The page to go back to: a path of this site, never another site's
 * address (`//evil.test`) and never this page, which would send a signed-in
 * person round in circles. Anyone can put anything in a link.
 */
const safeReturnPath = (value: unknown): string =>
  typeof value === "string" &&
  value.startsWith("/") &&
  !value.startsWith("//") &&
  !unsafeInPath.test(value) &&
  !value.startsWith(signInPath)
    ? value
    : "/";

/** A session core made for someone's interview alone, as Better Auth tells it (GRA-1790). */
const interviewSessionSchema = z.object({
  session: z.object({ interview: z.literal(true) }),
});

/**
 * Whether this browser is signed in for an interview alone. While the gate
 * is closed, someone an interview went to who signed in here gets such a
 * session: they go to it, rather than asked to sign in again and again.
 * Not told within a few seconds, the page shows its ways in.
 */
const isInterviewOnly = async (): Promise<boolean> => {
  try {
    const response = await fetch("/api/auth/get-session", {
      signal: deadline(),
    });
    return (
      response.ok &&
      interviewSessionSchema.safeParse(await response.json()).success
    );
  } catch {
    return false;
  }
};

/** What the ways-in page shows: core's answer and the link's. */
interface WaysInProps {
  connected: boolean;
  signInOptions: readonly SignInOption[];
  /** A guest signs in here with a code sent by email. */
  guestSignIn: boolean;
  error: string | undefined;
  returnTo: string;
  /** Grasp staff's own page (`?by=staff`): their way in alone, kept off the company's. */
  staff: boolean;
}

/**
 * The log-in (sign-in/): a button for each way this deployment
 * offers, a guest's way in by code where Grasp sends email, why the last sign-in was refused across the top, and
 * the language in the corner. A chosen way asks core where to go at the
 * press and leaves for its identity provider as soon as core answers,
 * coming back to `returnTo`; never once the page has gone (the person went
 * Back, or to the code). Grasp staff's way is not among them: it has its
 * own page, `/sign-in?by=staff`, which offers it alone, so a company's
 * people never see it.
 */
const WaysIn = ({
  connected,
  signInOptions,
  guestSignIn,
  error,
  returnTo,
  staff,
}: WaysInProps) => {
  const { t } = useLingui();
  // The way being left for, so the others are out of use meanwhile.
  const [leaving, setLeaving] = useState<string>();
  // A press whose sign-in didn't start: the page again, from the start, saying so.
  const [tries, setTries] = useState(0);
  const [failed, setFailed] = useState(false);
  // A refused staff sign-in comes back to staff's own page, not the company's.
  const { ask, leave } = useLeave({
    returnTo,
    errorTo: staff
      ? `${signInPath}?by=staff&returnTo=${encodeURIComponent(returnTo)}`
      : returnTo,
    // The page shows why the last sign-in was refused: this one lets the
    // person choose another account at the IdP.
    pickAccount: error !== undefined,
  });
  const notice = ((): SignInNotice | undefined => {
    if (!connected) {
      return {
        plain: false,
        words: t`Grasp can't be reached right now. Try again in a moment.`,
      };
    }
    if (failed) {
      return { plain: false, words: signInErrorMessage("") };
    }
    // Staff's own page where the company has turned staff access off: no
    // way in to offer, and the page says why rather than stand empty.
    if (
      error === undefined &&
      staff &&
      !signInOptions.some(({ providerId }) => providerId === staffProviderId)
    ) {
      return { plain: true, words: t`Grasp's team can't sign in.` };
    }
    return error === undefined
      ? undefined
      : { plain: plainCodes.has(error), words: signInErrorMessage(error) };
  })();
  const ways = connected ? signInOptions : [];
  return (
    <SignInPage
      again={failed}
      codeHref={
        connected && guestSignIn && !staff
          ? `${signInPath}?by=code&returnTo=${encodeURIComponent(returnTo)}`
          : undefined
      }
      key={tries}
      language={<LanguageButton align="end" side="bottom" />}
      leaving={leaving}
      notice={notice}
      remember={!staff}
      // Core is asked where to go at the press, and the page leaves as
      // soon as it answers.
      onChoose={(id) => {
        setLeaving(id);
        ask(id);
        void leave(() => {
          setLeaving(undefined);
          setFailed(true);
          setTries((count) => count + 1);
        });
      }}
      providers={ways
        .filter(({ providerId }) => (providerId === staffProviderId) === staff)
        .map(({ providerId, label }) => ({
          id: providerId,
          name: label,
          icon: marks[providerId] ?? LockIcon,
        }))}
    />
  );
};

/**
 * Signing in: the ways in (`WaysIn`), or, for a guest from outside the
 * company, an emailed code (sign-in/guest-sign-in.tsx).
 */
const SignIn = () => {
  const { connected, signInOptions, guestSignIn } = Route.useLoaderData();
  const { error, returnTo, by } = Route.useSearch();
  const navigate = Route.useNavigate();
  // The code is a way in only where Grasp sends email: elsewhere the ways in.
  if (by === "code" && connected && guestSignIn) {
    return (
      <OnboardingFrame>
        {/* The page's title, heard and not shown: the form is the whole page. */}
        <h1 {...stylex.props(visuallyHidden)}>
          <Trans>Sign in to Grasp</Trans>
        </h1>
        <GuestCodeSignIn
          returnTo={returnTo}
          onBack={() => {
            void navigate({ search: { returnTo } });
          }}
        />
      </OnboardingFrame>
    );
  }
  return (
    <WaysIn
      connected={connected}
      error={error}
      guestSignIn={guestSignIn}
      returnTo={returnTo}
      signInOptions={signInOptions}
      staff={by === "staff"}
    />
  );
};

export const Route = createFileRoute("/sign-in")({
  validateSearch: (
    search: Record<string, unknown>
  ): { returnTo: string; error?: string; by?: "code" | "staff" } => ({
    returnTo: safeReturnPath(search.returnTo),
    ...(search.by === "code" || search.by === "staff" ? { by: search.by } : {}),
    ...signInErrorSearch(search),
  }),
  loaderDeps: ({ search }) => ({ returnTo: search.returnTo }),
  // Read only once opened, never ahead (navigation.ts).
  preload: false,
  loader: async ({ context: { core }, deps }) => {
    const status = await loadCoreStatus(core);
    if (status.identity !== undefined) {
      const targetPath = new URL(deps.returnTo, "https://local").pathname;
      // oxlint-disable-next-line typescript/only-throw-error -- the router redirects on a thrown redirect
      throw redirect({
        href: deps.returnTo,
        ...(isInterviewPagePath(targetPath) ? { reloadDocument: true } : {}),
      });
    }
    if (status.connected && (await isInterviewOnly())) {
      // Someone the connection answers as nobody, whose typed text this
      // browser never keeps, so nobody else's stays (core/core-connection.ts
      // `forgetTyped`, as an interview's own sign-in does).
      forgetTyped();
      // Their interview is all they may open: the page loads anew there,
      // outside the app (lean-pages.ts).
      // oxlint-disable-next-line typescript/only-throw-error -- the router redirects on a thrown redirect
      throw redirect({ href: interviewPagePath, reloadDocument: true });
    }
    return status;
  },
  component: SignIn,
});
