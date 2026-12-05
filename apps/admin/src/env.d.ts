// What the admin reads from its env that wrangler.jsonc doesn't set, so
// `wrangler types` can't see it: what local runs and tests set. Every
// setting wrangler.jsonc sets per stage is typed by
// worker-configuration.d.ts alone. Merged into the interface it generates.
interface __BaseEnv_Env {
  /** Local dev only, from .dev.vars: who requests to this machine come from (src/access.ts). */
  DEV_ACCESS_EMAIL?: string;
}
