import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite-plus";

/**
 * The deployer's build: its Worker as cloudflare.config.ts builds it from
 * wrangler.jsonc, for a stage (`vp build --mode staging`), which
 * deploy-platform then deploys with cf. Locally it runs beside the admin's
 * dev server (the admin's vite.config.ts), never on its own.
 */
export default defineConfig({
  plugins: [cloudflare()],
});
