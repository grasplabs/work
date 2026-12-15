import { Alert } from "@grasp-os/ui/components/alert";
import type { AlertProps } from "@grasp-os/ui/components/alert";
import { createContext, use, useEffect } from "react";
import type { ReactElement, ReactNode } from "react";
import { createPortal } from "react-dom";

import {
  closeBanner,
  forgetClosedBanner,
  useBannerClosed,
} from "./closed-banners.ts";

/**
 * The top-of-card banner container inside `AppFrame`: `null` until it has
 * mounted, `undefined` outside `AppFrame` (tests).
 */
const BannerSlotContext = createContext<HTMLElement | null | undefined>(
  undefined
);

/** Provides the top-of-card banner container inside `AppFrame` so any page can render into it. */
export const PageBannerProvider = ({
  slot,
  children,
}: {
  slot: HTMLElement | null;
  children: ReactNode;
}) => <BannerSlotContext value={slot}>{children}</BannerSlotContext>;

/** Every prop a PageBanner takes: an Alert's, but its look, and its cause. */
export type PageBannerProps = Omit<AlertProps, "appearance"> & {
  /**
   * What the banner is about, stable across languages and reloads (which
   * notice; for a failure, which one): closed, it stays closed for this
   * person in this browser while the cause lasts.
   */
  cause: string;
  /**
   * Whether its cause holds now. A page renders its banner while it is
   * mounted and says here whether it shows: once the page sees the cause
   * gone, a close is forgotten, so the cause's next occurrence shows again.
   */
  shows: boolean;
};

/**
 * A page's line across the top of its card, over everything the page lays
 * out or floats over it. Inside `AppFrame` it renders only once the bar's
 * container exists (the frame's commit, before the first paint), so it
 * mounts there once rather than in place and then again in the bar.
 * Renders in place outside `AppFrame` (tests).
 */
export const OverPage = ({ children }: { children: ReactElement }) => {
  const slot = use(BannerSlotContext);
  if (slot === undefined) {
    return children;
  }
  return slot === null ? null : createPortal(children, slot);
};

/**
 * A page-level notice rendered edge-to-edge in `AppShellCard`'s top banner bar
 * (using Damsko's `Alert appearance="banner"`), above the page content and
 * corner controls, with a close button that keeps it closed while its
 * cause lasts (closed-banners.ts), where `OverPage` puts it.
 */
export const PageBanner = ({
  cause,
  shows,
  onClose,
  ...props
}: PageBannerProps) => {
  const closed = useBannerClosed(cause);
  useEffect(() => {
    if (!shows) {
      forgetClosedBanner(cause);
    }
  }, [cause, shows]);
  if (!shows || closed) {
    return null;
  }
  return (
    <OverPage>
      <Alert
        {...props}
        appearance="banner"
        onClose={() => {
          closeBanner(cause);
          onClose?.();
        }}
      />
    </OverPage>
  );
};
