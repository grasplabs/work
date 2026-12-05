// What the deployer reads from its env that wrangler.jsonc doesn't set, so
// `wrangler types` can't see it: what local runs and tests set. Every
// setting wrangler.jsonc sets per stage is typed by
// worker-configuration.d.ts alone. Merged into the interface it generates.
interface __BaseEnv_Env {
  /**
   * The alert mail's sender (src/alerts/senders.ts), who it's from and the
   * one staff mailbox it goes to: bound by a deploy only once the stage's
   * 1Password Environment has both addresses, to send from and to them
   * alone (scripts/cf-worker.ts). Unset in tests and local runs.
   */
  ALERTS_MAIL?: SendEmail;
  ALERTS_MAIL_FROM?: string;
  ALERTS_MAIL_TO?: string;
  /**
   * `none` in tests and local runs, where workerd has no jurisdictions: the
   * deployer's objects are then got without one (src/workflow-runs.ts,
   * src/live.ts).
   * Never set in wrangler.jsonc; unset or anything else means the EU.
   */
  DURABLE_OBJECT_JURISDICTION?: string;
  /**
   * Local dev only: the staff member every forwarded token stands for, in
   * a development build alone, as the admin's (src/access-token.ts).
   */
  DEV_ACCESS_EMAIL?: string;
  /**
   * The AUD tag of the admin's MCP's own Access application, as the
   * admin's wrangler.jsonc names it (its src/env.d.ts): a token for it is
   * taken for a read, never an act or a live socket (src/deployer.ts).
   * Unset, the MCP's reads are refused. Typed here while no stage's
   * wrangler.jsonc names it, as the admin's.
   */
  CF_ACCESS_MCP_AUD?: string;
  /**
   * Staging only, for testing: the providers whose platform features go to
   * their usual host on every client (src/deploy/context.ts,
   * `usualHostsOf`). Ignored on production.
   */
  PLATFORM_AI_USUAL_HOSTS?: string;
}

// workerd's streaming digest (src/deploy/release.ts): workers-types puts it
// on its Crypto, which the DOM's replaces where both are loaded, as in the
// admin's tests, which run the deployer beside the admin. Merged into it.
interface Crypto {
  DigestStream: typeof DigestStream;
}
