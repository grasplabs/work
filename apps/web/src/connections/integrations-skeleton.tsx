import { isAdmin } from "@grasp-os/shared/roles";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useRouteContext, useSearch } from "@tanstack/react-router";

import { CalmPage } from "../frame/calm-page.tsx";
import { PageCrumbs } from "../frame/page-crumbs.tsx";
import {
  PageSkeletonAppPage,
  PageSkeletonIntegrations,
} from "./app/skeleton.tsx";
import { useAppIntegrationWords } from "./app/words.ts";

// The Connectors overview and an app's own page before they arrive.

/** The overview, waiting. */
export const IntegrationsSkeleton = () => {
  const { t } = useLingui();
  const { group, q } = useSearch({ strict: false });
  // The overview shows the slim band, then Recommended, Connected and a kind.
  const overview = group === undefined && q === undefined;
  return (
    <CalmPage>
      <PageSkeletonIntegrations
        band={overview}
        label={t`Loading connectors`}
        runs={overview ? [{ tiles: 3, note: true }, 2, 4] : undefined}
      />
    </CalmPage>
  );
};

const skeletonStyles = stylex.create({
  crumbs: {
    width: "100%",
    maxWidth: "46rem",
    marginInline: "auto",
  },
});

/**
 * An app's own page, waiting, as its app page stands: one
 * account's row, and, for the organization's admins, whether it is offered.
 */
export const IntegrationSkeleton = () => {
  const { t } = useLingui();
  const words = useAppIntegrationWords();
  const { identity } = useRouteContext({ from: "/_shell" });
  return (
    <CalmPage>
      <div {...stylex.props(skeletonStyles.crumbs)}>
        <PageCrumbs crumbs={[{ label: t`Connectors`, to: "/connectors" }]} />
      </div>
      <PageSkeletonAppPage
        accounts={1}
        connection={words.connection}
        label={t`Loading the app`}
        mayDo={words.mayDo}
        offer={isAdmin(identity.role)}
      />
    </CalmPage>
  );
};
