import path from "node:path";

import { cloudflare } from "@cloudflare/vite-plugin";
import { lingui } from "@lingui/vite-plugin";
import stylex from "@stylexjs/unplugin/vite";
import react from "@vitejs/plugin-react";
import { Features } from "lightningcss";
import { defineConfig } from "vite-plus";

import { sqlAsStrings } from "./sql-as-strings.ts";

const lightningcss = { exclude: Features.LightDark };

export default defineConfig({
  // This app only has one page, so all of web's catalog requests
  // resolve to its one whole catalog per language.
  resolve: {
    alias: [{ find: /\.po\?lean=\w+$/u, replacement: ".po" }],
  },
  plugins: [
    sqlAsStrings,
    cloudflare(),
    stylex({ lightningcssOptions: { ...lightningcss, minify: true } }),
    lingui({
      configPath: path.resolve(import.meta.dirname, "../web/lingui.config.ts"),
      macroTransform: true,
    }),
    react({ compiler: { panicThreshold: "all_errors" } }),
  ],
  css: { lightningcss },
  build: { assetsInlineLimit: 0 },
});
