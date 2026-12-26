/**
 * The refusals that say a release is out of force: an admin revoked it
 * (`version.revoked`, and `page.revoked` for the version a page opened),
 * or a package graph it was built on is in force for nobody any more
 * (`dependency.revoked`). Core's one answer to whether a release is in
 * force (apps/core/src/apps/versions/release-in-force.ts) and a page's standing
 * (apps/address/page-delivery.ts) refuse with these alone, whatever the cause, and
 * everything that reacts to a release going out of force knows it by this
 * set: the page client's fence (the runtime's refusals.ts), a live query
 * ending (apps/address/query-subscriptions.ts), a staged notification settled
 * (apps/notifications.ts) and the page around a frame (page-host.ts).
 */
export const outOfForceCodes: ReadonlySet<string> = new Set([
  "version.revoked",
  "page.revoked",
  "dependency.revoked",
]);

/** Whether refusal `code` says the release asked for is out of force. */
export const outOfForce = (code: string): boolean => outOfForceCodes.has(code);
