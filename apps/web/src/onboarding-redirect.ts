import { isAdmin } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";

import { readWithin } from "./core/core-connection.ts";
import type { CoreConnection } from "./core/core-connection.ts";

// Where someone signed in is held while their company's onboarding isn't
// behind it (`onboardingBehind`, @grasp-os/shared/onboarding-flow, as core
// answers it): its admins in the onboarding (/setup), which is all of
// theirs to finish, with its interviews' page alone beside it; everyone
// else on a page that asks them to wait (/waiting). Asked on the way to every page of the platform, so nobody
// finds it by an address before it is ready. Core decides who may read or
// do what, as ever; this only keeps the pages closed until then.

/** The connections whose company has its onboarding behind it: it stays behind. */
const behindOn = new WeakSet<object>();

/**
 * Whether the onboarding is behind the company on `core`, as core says:
 * asked on the way to each page until it is, then known. The first time,
 * what core said as the tab's connection opened, beside who is signed in
 * (`openedBehind`), serves once it is behind, with no call of its own.
 * Core out of reach for it holds nobody: each page then shows its own
 * reads failing. Unless core had just said it isn't behind: asking again
 * then failing holds them still.
 */
export const onboardingIsBehind = async (
  core: Pick<CoreConnection, "withSession" | "openedBehind">
): Promise<boolean> => {
  if (behindOn.has(core)) {
    return true;
  }
  let opened: boolean | undefined;
  try {
    opened = await core.openedBehind();
    const behind =
      opened === true ||
      (await readWithin(
        core,
        async (session) => await session.onboarding.behind()
      ));
    if (behind) {
      behindOn.add(core);
    }
    return behind;
  } catch {
    return opened !== false;
  }
};

/** The interviews' own page in the Brain, which its admins keep while they run: how far they are, and the links. */
const interviewsPage = "/brain/interviews";

/**
 * The same page while the onboarding isn't behind the company: alone, in
 * the onboarding's own frame (routes/onboarding.interviews.tsx), with
 * nothing of the platform drawn or read around it.
 */
export const heldInterviewsPage = "/onboarding/interviews";

/**
 * Where someone on their way to `path` goes instead while the onboarding
 * isn't behind the company: `/setup` for its admins, or the interviews'
 * page alone for one on their way to it; `/waiting` for everyone else;
 * null to go on, once it is behind them.
 */
export const heldWhileOnboarding = ({
  path,
  identity,
  behind,
}: {
  path: string;
  identity: Pick<Identity, "role">;
  /** Whether the onboarding is behind the company, as core says. */
  behind: boolean;
}): "/setup" | typeof heldInterviewsPage | "/waiting" | null => {
  if (behind) {
    return null;
  }
  if (!isAdmin(identity.role)) {
    return "/waiting";
  }
  // As the router matches it: in any case, with or without a trailing slash.
  const at = path.toLowerCase().replace(/\/+$/u, "");
  return at === interviewsPage || at === heldInterviewsPage
    ? heldInterviewsPage
    : "/setup";
};
