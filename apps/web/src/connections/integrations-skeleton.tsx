import { isAdmin } from "@grasp-os/shared/roles";
import { Container } from "@grasp-os/ui/components/container";
import { Sheet, SheetContent, SheetTitle } from "@grasp-os/ui/components/sheet";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import {
  useNavigate,
  useRouteContext,
  useSearch,
} from "@tanstack/react-router";

import { CalmPage } from "../frame/calm-page.tsx";
import { PageCrumbs } from "../frame/page-crumbs.tsx";
import {
  PageSkeletonAppPage,
  PageSkeletonAppPanel,
  PageSkeletonIntegrations,
} from "./app/skeleton.tsx";
import { useAppIntegrationWords } from "./app/words.ts";

// The Integrations overview before it arrives, as its skeleton
// (app/skeleton.tsx) stands it, so nothing moves when it does: on the overview with the slim
// band (integrations-band.tsx); with an app's panel waiting
// over it too, when the address opens one (`?app=`).

/** The overview, waiting, and the panel of the app the address names. */
export const IntegrationsSkeleton = () => {
  const { t } = useLingui();
  const words = useAppIntegrationWords();
  const { app, group, q } = useSearch({ strict: false });
  // The overview shows the slim band, then Recommended, Connected and a kind.
  const overview = group === undefined && q === undefined;
  const navigate = useNavigate({ from: "/connectors/" });
  const close = (): void => {
    void navigate({
      search: (last) => ({ ...last, app: undefined }),
    });
  };
  return (
    <>
      <CalmPage>
        <Container size="lg">
          <PageSkeletonIntegrations
            band={overview}
            label={t`Loading connectors`}
            runs={overview ? [{ tiles: 3, note: true }, 2, 4] : undefined}
          />
        </Container>
      </CalmPage>
      {app === undefined ? null : (
        <Sheet
          modal={false}
          onOpenChange={(open) => {
            if (!open) {
              close();
            }
          }}
          open
        >
          <SheetContent showCloseButton={false}>
            <div {...stylex.props(visuallyHidden)}>
              <SheetTitle>{t`Loading the app`}</SheetTitle>
            </div>
            <PageSkeletonAppPanel
              label={t`Loading the app`}
              onClose={close}
              words={{
                account: words.account,
                mayDo: words.mayDo,
                usedBy: words.usedBy,
                signedInAs: words.signedInAs,
                forWhom: words.forWhom,
              }}
            />
          </SheetContent>
        </Sheet>
      )}
    </>
  );
};

const skeletonStyles = stylex.create({
  crumbs: {
    width: "100%",
    maxWidth: "40rem",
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
