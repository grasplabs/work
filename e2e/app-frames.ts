import { test } from "@playwright/test";

// An App's frame enters its own address with a partitioned cookie
// (`SameSite=None; Secure; Partitioned`, core's app-hosts.ts), which
// every browser Grasp supports keeps for a frame on another site: Chrome
// and Edge 114+, Firefox 141+, Safari 26.2+. Playwright's WebKit on Linux
// isn't Safari: its network stack has no partitioned cookies, and refuses
// every cookie a frame on another site sets, so no App's frame opens
// there (each shows that the browser blocks what Apps need). Playwright's
// WebKit on macOS keeps it, as Safari does. So on Linux the journeys that
// open an App's frame are skipped in WebKit, and checked by hand in Safari
// on a Mac instead; every other journey still runs there.

/** Why a journey that opens an App's frame doesn't run in Playwright's WebKit on Linux. */
const noPartitionedCookies =
  "Playwright's WebKit on Linux keeps no partitioned cookie, so no App's frame opens there; Safari 26.2+ does, checked by hand on a Mac";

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
