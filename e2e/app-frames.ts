import { test } from "@playwright/test";

// An App's frame enters its own address with a partitioned cookie
// (`SameSite=None; Secure; Partitioned`, core's apps/pages/address-route.ts),
// which every browser Grasp supports keeps for a frame on another site:
// Chrome and Edge 114+, Firefox 141+, Safari 26.2+. Playwright's WebKit on
// Linux isn't Safari: its network stack has no partitioned cookies, and
// refuses every cookie a frame on another site sets, so no App's frame opens
// there (each shows that the browser blocks what Apps need). Playwright's
// WebKit on macOS keeps it, as Safari does. So CI runs WebKit on a Mac, every
// night (e2e-browsers in ci.yml), and on Linux the journeys that open an
// App's frame are skipped in it.

/** Why a journey that opens an App's frame doesn't run in Playwright's WebKit on Linux. */
const noPartitionedCookies =
  "Playwright's WebKit on Linux keeps no partitioned cookie, so no App's frame opens there; CI runs it on a Mac every night";

/**
 * Whether the running journey's browser keeps no cookie a frame on another
 * site sets: Playwright's WebKit on Linux alone (above).
 */
export const keepsNoAppCookie = (): boolean =>
  test.info().project.name === "webkit" && process.platform === "linux";

/**
 * Skips the journey calling it where no App's frame can open
 * (`keepsNoAppCookie`). Called first in each journey that opens one.
 */
export const skipWhereAppFramesCantOpen = (): void => {
  test.skip(keepsNoAppCookie(), noPartitionedCookies);
};
