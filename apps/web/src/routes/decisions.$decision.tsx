import { decisionErrors } from "@grasp-os/shared/decisions";
import type { DecisionView } from "@grasp-os/shared/decisions";
import type { Identity } from "@grasp-os/shared/rpc";
import { Alert, AlertDescription } from "@grasp-os/ui/components/alert";
import { Heading } from "@grasp-os/ui/components/heading";
import { Link } from "@grasp-os/ui/components/link";
import { Text } from "@grasp-os/ui/components/text";
import { Icon } from "@grasp-os/ui/lib/icons";
import { size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import {
  createFileRoute,
  redirect,
  Link as RouterLink,
} from "@tanstack/react-router";
import type { ParsedLocation } from "@tanstack/react-router";
import type { ReactNode } from "react";

import { loadCoreStatus, readWithin } from "../core/core-connection.ts";
import type { CoreConnection } from "../core/core-connection.ts";
import { CoreTimeoutError } from "../core/core.ts";
import { notLoadedText } from "../core/load-from-core.tsx";
import { DecisionCard } from "../decisions/decision-card.tsx";
import { decisionSource } from "../decisions/decision-source.ts";
import { failureText } from "../errors/error-words.ts";
import { AppFrame } from "../frame/app-frame.tsx";
import { calmPageStyles } from "../frame/calm-page-styles.ts";
import type { Crumb } from "../frame/crumb.tsx";
import { frameReadsIn } from "../frame/frame-entered.ts";
import { GraspMark } from "../frame/grasp-mark.ts";
import { PageCrumbs } from "../frame/page-crumbs.tsx";
import { NotFound } from "../frame/page-states.tsx";
import {
  returnPathFrom,
  signInErrorSearch,
} from "../sign-in/sign-in-errors.ts";

// Where a decision link leads (`/decisions/<id>`), from notifications, the
// runs log or mail. Opening it answers nothing (threat model R8): the
// person signs in, sees what is asked, and answers with a button. Core
// checks on every call that they may answer; this page only shows what
// core says. Someone signed in sees it in the app's frame; anyone else
// signs in first and comes back here. The card is
// decisions/decision-card.tsx.

const styles = stylex.create({
  // A page of its own: the mark and what it says, in the middle.
  alone: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    gap: space["4"],
    minHeight: "100svh",
    padding: space["6"],
    textAlign: "center",
  },
  // Center the decision card within the shell's page insets.
  inFrame: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: space["4"],
    paddingBlockStart: space["7"],
    paddingBlockEnd: size.appShellPageRoomBelow,
    paddingInline: size.appShellPageInline,
  },
});

/** Why something failed, said as it appears. */
const Failure = ({ children }: { children: string }) => (
  <Alert variant="destructive">
    <AlertDescription>{children}</AlertDescription>
  </Alert>
);

type DecisionPage =
  | { state: "offline"; slow?: true }
  | { state: "missing"; identity: Identity }
  | { state: "refused"; identity: Identity; message: string }
  | { state: "not-yours"; identity: Identity }
  | { state: "ready"; identity: Identity; decision: DecisionView };

const loadDecision = async (
  core: CoreConnection,
  decision: string,
  location: ParsedLocation
): Promise<DecisionPage> => {
  const { connected, identity } = await loadCoreStatus(core);
  if (!connected) {
    return { state: "offline" };
  }
  if (identity === undefined) {
    // As the shell's pages do (_shell.tsx): back here once signed in.
    // oxlint-disable-next-line typescript/only-throw-error -- the router redirects on a thrown redirect
    throw redirect({
      to: "/sign-in",
      search: {
        returnTo: returnPathFrom(location.pathname, location.searchStr),
        ...signInErrorSearch(location.search),
      },
    });
  }
  // A guest reaches the Apps shared with them alone (routes/guest.tsx).
  if (identity.guest === true) {
    // oxlint-disable-next-line typescript/only-throw-error -- the router redirects on a thrown redirect
    throw redirect({ to: "/guest", replace: true });
  }
  // Beside the decision, what the frame shows from its first paint.
  const framed = frameReadsIn(core, identity);
  try {
    // A connection that answered the status check can still hang here.
    const found = await readWithin(
      core,
      async (session) => await session.decisions.get(decision)
    );
    return { state: "ready", identity, decision: found };
  } catch (error) {
    if (error instanceof CoreTimeoutError) {
      return error.asked
        ? { state: "offline", slow: true }
        : { state: "offline" };
    }
    const code = decisionErrors.codeOf(error);
    if (code === "decision.not_found") {
      return { state: "missing", identity };
    }
    if (code === "decision.forbidden") {
      return { state: "not-yours", identity };
    }
    return { state: "refused", identity, message: failureText(error) };
  } finally {
    await framed;
  }
};

/** A page of its own, when core is away. */
const OnItsOwn = ({ children }: { children: ReactNode }) => (
  <main {...stylex.props(styles.alone)}>
    <Icon icon={GraspMark} label="Grasp" />
    {children}
  </main>
);

/** The decision in the app's frame, under the crumbs to its workflow. */
const DecisionInFrame = ({
  identity,
  crumbs,
  children,
}: {
  identity: Identity;
  crumbs: readonly Crumb[];
  children: ReactNode;
}) => {
  const { core } = Route.useRouteContext();
  return (
    <AppFrame core={core} identity={identity}>
      <div {...stylex.props(styles.inFrame, calmPageStyles.clearance)}>
        {crumbs.length > 1 ? <PageCrumbs crumbs={crumbs.slice(0, -1)} /> : null}
        {children}
      </div>
    </AppFrame>
  );
};

const Decision = () => {
  const page = Route.useLoaderData();
  const { core } = Route.useRouteContext();
  const { t, i18n } = useLingui();
  if (page.state === "offline") {
    return (
      <OnItsOwn>
        <Heading level={1}>{t`Decision`}</Heading>
        <Failure>{notLoadedText(page, i18n) ?? ""}</Failure>
      </OnItsOwn>
    );
  }
  const workflows: Crumb = { label: t`Workflows`, to: "/workflows" };
  if (page.state === "missing") {
    return (
      <AppFrame core={core} identity={page.identity}>
        <NotFound
          crumbs={[workflows, { label: t`Not found` }]}
          title={t`Decision not found`}
        />
      </AppFrame>
    );
  }
  if (page.state === "not-yours") {
    return (
      <DecisionInFrame
        crumbs={[workflows, { label: t`Decision` }]}
        identity={page.identity}
      >
        <Heading level={1}>{t`Decision`}</Heading>
        <Text color="muted">
          {t`This decision is for someone else to answer.`}
        </Text>
        <Link asChild>
          <RouterLink to="/">{t`Go to Grasp`}</RouterLink>
        </Link>
      </DecisionInFrame>
    );
  }
  if (page.state === "refused") {
    return (
      <DecisionInFrame
        crumbs={[workflows, { label: t`Decision` }]}
        identity={page.identity}
      >
        <Heading level={1}>{t`Decision`}</Heading>
        <Failure>{page.message}</Failure>
        <Link asChild>
          <RouterLink to="/">{t`Go to Grasp`}</RouterLink>
        </Link>
      </DecisionInFrame>
    );
  }
  const { decision } = page;
  // From the App's workflow, or the independent workflow's own page.
  const source = decisionSource(decision);
  return (
    <DecisionInFrame
      crumbs={[workflows, source, { label: t`Decision` }]}
      identity={page.identity}
    >
      <DecisionCard decision={decision} />
    </DecisionInFrame>
  );
};

export const Route = createFileRoute("/decisions/$decision")({
  component: Decision,
  // A refused sign-in comes back as `error=<code>`.
  validateSearch: (search: Record<string, unknown>): { error?: string } =>
    signInErrorSearch(search),
  loader: async ({ context: { core }, params, location }) =>
    await loadDecision(core, params.decision, location),
});
