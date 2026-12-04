import { aiProviders } from "@grasp-os/shared/ai-providers";
import type {
  AiProvidersListing,
  ProviderTrouble,
} from "@grasp-os/shared/ai-providers";
import { isAdmin } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@grasp-os/ui/components/alert";
import { alertVars } from "@grasp-os/ui/components/alert.stylex";
import { Link } from "@grasp-os/ui/components/link";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link as RouterLink } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

import { readWithin } from "../core-connection.ts";
import type { CoreConnection } from "../core-connection.ts";
import { formatSince } from "../format.ts";
import { useTabShown } from "../use-tab-shown.ts";

// What the organization's admins see over every page while one of its
// AI providers fails its calls, worded by what was seen, by HTTP class
// only, never a guess at why (`ProviderTrouble`, from the gateway's
// provider health through `aiProviders.list`): it refuses the key, it
// isn't answering (an outage, most often), or it is limiting requests. No
// call has worked since. Chats fall back to the organization's backup
// model where it has one; workflow runs wait. The banner goes once a call
// works again, or the key is replaced. Members never see it: only the
// organization's admins can change a key or a provider.

/** How often the banner asks again how the providers fare, in ms. */
const refreshMs = 60_000;

const noTimer = () => {
  // Nothing to stop.
};

/** A connected provider whose calls fail, as the banner names it. */
export interface FailingProvider {
  label: string;
  since: number;
  trouble: ProviderTrouble;
  /** Where the provider says how its service is doing, if it has a page. */
  statusPage: string | undefined;
}

/**
 * The organization's providers whose calls fail: what they show and since
 * when, as long as none worked since and the key wasn't replaced. None
 * while its AI runs on Grasp's AI: no call goes out on its own keys then,
 * so one that failed before keeps nothing from answering.
 */
export const failingProviders = (
  listing: AiProvidersListing
): FailingProvider[] =>
  listing.providers.flatMap(({ provider, label, status }) =>
    listing.source === "grasp" ||
    status === null ||
    status.failingSince === null ||
    status.failingClass === null
      ? []
      : [
          {
            label,
            since: status.failingSince,
            trouble: status.failingClass,
            statusPage: aiProviders[provider].statusPage,
          },
        ]
  );

const styles = stylex.create({
  // Across the top of the page's card, one under the other: each a band,
  // as the reference's banner in the shell's banner row, with no corner of
  // its own, so it takes the card's at its top and meets the bar under it
  // square.
  banners: {
    [alertVars.bannerCorner]: "0px",
    display: "flex",
    flexDirection: "column",
    flexShrink: 0,
  },
});

/** What to do about a provider that isn't answering. */
const IfItLasts = ({ statusPage }: { statusPage: string | undefined }) => {
  if (statusPage === undefined) {
    return <Trans>If it lasts, switch provider.</Trans>;
  }
  const page = new URL(statusPage).host;
  return (
    <Trans>
      If it lasts, check{" "}
      <Link external href={statusPage}>
        {page}
      </Link>{" "}
      or switch provider.
    </Trans>
  );
};

/** One failing provider, in a line, by what it shows. */
const FailingLine = ({ failing }: { failing: FailingProvider }) => {
  const { t } = useLingui();
  const since = formatSince(failing.since);
  const { label } = failing;
  let title = t`${label} is limiting requests since ${since} (rate or spending limit at ${label}).`;
  let description: ReactNode = null;
  if (failing.trouble === "refused") {
    title = t`${label} is refusing your key since ${since}.`;
    description = (
      <Link asChild>
        <RouterLink to="/settings/ai-providers">
          <Trans>Check or replace it in Settings › AI and spend.</Trans>
        </RouterLink>
      </Link>
    );
  } else if (failing.trouble === "not_answering") {
    title = t`${label} isn't answering since ${since}.`;
    description = (
      <>
        <Trans>
          This is usually an outage on their side; Grasp keeps retrying.
        </Trans>{" "}
        <IfItLasts statusPage={failing.statusPage} />
      </>
    );
  }
  return (
    <Alert appearance="banner" live="polite" variant="warning">
      <AlertTitle>{title}</AlertTitle>
      {description === null ? null : (
        <AlertDescription>{description}</AlertDescription>
      )}
    </Alert>
  );
};

/** The organization's providers as core lists them, read over `core`. */
export const providersOf =
  (core: Pick<CoreConnection, "withSession">) =>
  async (): Promise<AiProvidersListing> =>
    await readWithin(core, async (session) => await session.aiProviders.list());

/**
 * The failing providers `identity` is shown, read before the page shows.
 * Unread (undefined), which leaves it to the banner, for anyone but the
 * organization's admins (the banner reads at once should they become
 * one while on the page) and when core doesn't answer in time.
 */
export const failingUpFront = async (
  identity: Identity,
  providers: () => Promise<AiProvidersListing>
): Promise<FailingProvider[] | undefined> => {
  if (!isAdmin(identity.role)) {
    return undefined;
  }
  try {
    return failingProviders(await providers());
  } catch {
    return undefined;
  }
};

/**
 * A banner across the top of the page's card (Damsko's Alert, as a
 * banner), for each AI provider whose calls fail,
 * for the organization's admins; nothing for anyone else, or while
 * every key works.
 */
export const AiKeyBanner = ({
  identity,
  providers,
  failing: readBefore,
}: {
  identity: Identity;
  /** The organization's providers as core lists them (`aiProviders.list`). */
  providers: () => Promise<AiProvidersListing>;
  /**
   * The failing providers, read before the page showed (`failingUpFront`):
   * the banner then comes with the page, and never pushes it down under
   * the person's pointer as it arrives. Without it, read once mounted.
   * Only what it had as it mounted counts: after that it reads again
   * itself, every minute while the tab is shown, and as it is shown again.
   */
  failing?: FailingProvider[];
}) => {
  const [failing, setFailing] = useState<FailingProvider[]>(readBefore ?? []);
  const shown = isAdmin(identity.role);
  // As it was mounted: the shell hands it over once, as it is entered.
  const readAtMount = useRef(readBefore !== undefined);
  // A hidden tab asks nothing on a timer, as the connection makes no
  // reconnect for it: it reads again at once as it is shown.
  const tabShown = useTabShown();
  const wasHidden = useRef(false);
  useEffect(() => {
    if (!shown) {
      return noTimer;
    }
    if (!tabShown) {
      wasHidden.current = true;
      return noTimer;
    }
    let live = true;
    const read = async () => {
      try {
        const listing = await providers();
        if (live) {
          setFailing(failingProviders(listing));
        }
      } catch {
        // Not read just now: the banner stays as it was until the next read.
      }
    };
    if (!readAtMount.current || wasHidden.current) {
      void read();
    }
    wasHidden.current = false;
    const timer = setInterval(() => {
      void read();
    }, refreshMs);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [providers, shown, tabShown]);
  if (!shown || failing.length === 0) {
    return null;
  }
  return (
    <div {...stylex.props(styles.banners)}>
      {failing.map((key) => (
        <FailingLine failing={key} key={key.label} />
      ))}
    </div>
  );
};
