// What the admin reads from its env that wrangler.jsonc doesn't set, so
// `wrangler types` can't see it: what local runs and tests set. Every
// setting wrangler.jsonc sets per stage is typed by
// worker-configuration.d.ts alone. Merged into the interface it generates.
interface __BaseEnv_Env {
  /** Local dev only, from .dev.vars: who requests to this machine come from (src/access.ts). */
  DEV_ACCESS_EMAIL?: string;
  /**
   * The AUD tag of the admin's MCP's own Access application, on `/mcp`
   * alone (src/access.ts): until wrangler.jsonc names it for a stage, the
   * MCP there refuses everyone. The deployer's wrangler.jsonc repeats it
   * (check:wrangler-configs holds the two equal). Typed here while no
   * stage's wrangler.jsonc names it; once one does, `wrangler types` types
   * it instead.
   */
  CF_ACCESS_MCP_AUD?: string;
}
