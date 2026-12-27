import path from "node:path";

import { cloudflare } from "@cloudflare/vite-plugin";
import { catalogParts } from "@grasp-os/web/catalog-parts";
import { getConfig } from "@lingui/conf";
import { lingui } from "@lingui/vite-plugin";
import stylex from "@stylexjs/unplugin/vite";
import react from "@vitejs/plugin-react";
import { Features } from "lightningcss";
import { defineConfig } from "vite-plus";

import { sqlAsStrings } from "./sql-as-strings.ts";

// The site's texts are part of the web app's catalogs.
const linguiConfigPath = path.resolve(
  import.meta.dirname,
  "../web/lingui.config.ts"
);

const lightningcss = { exclude: Features.LightDark };

export default defineConfig({
  plugins: [
    sqlAsStrings,
    cloudflare(),
    stylex({ lightningcssOptions: { ...lightningcss, minify: true } }),
    lingui({
      configPath: linguiConfigPath,
      macroTransform: true,
    }),
    react({ compiler: { panicThreshold: "all_errors" } }),
    // Whichever part of a catalog the web app's code asks for, the site
    // loads one per language: what its own modules say.
    catalogParts({
      linguiConfig: getConfig({ configPath: linguiConfigPath }),
      partOf: () => "site",
      modules: (graph) => graph.getModuleIds(),
    }).plugin,
  ],
  css: { lightningcss },
  build: { assetsInlineLimit: 0 },
});
