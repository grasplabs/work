import { Alert } from "@grasp-os/ui/components/alert";
import type { AlertProps } from "@grasp-os/ui/components/alert";
import { createContext, use } from "react";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";

const BannerSlotContext = createContext<HTMLElement | null>(null);

/** Provides the top-of-card banner container inside `AppFrame` so any page can render into it. */
export const PageBannerProvider = ({
  slot,
  children,
}: {
  slot: HTMLElement | null;
  children: ReactNode;
}) => <BannerSlotContext value={slot}>{children}</BannerSlotContext>;

const dismiss = (): void => {
  // Handled by Damsko Alert's own closed state until the page mounts again.
};

/**
 * A page-level notice rendered edge-to-edge in `AppShellCard`'s top banner bar
 * (using Damsko's `Alert appearance="banner"`), above the page content and
 * corner controls. Dismissible by default so every page banner shares the same
 * quiet `×` close button. Falls back to rendering in place outside `AppFrame` (tests).
 */
export const PageBanner = ({
  appearance: _appearance,
  dismissible = true,
  onClose,
  ...props
}: AlertProps & { dismissible?: boolean }) => {
  const slot = use(BannerSlotContext);
  const close = dismissible ? (onClose ?? dismiss) : undefined;
  const banner = <Alert {...props} appearance="banner" onClose={close} />;
  return slot === null ? banner : createPortal(banner, slot);
};
