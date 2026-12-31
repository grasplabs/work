import { readFile } from "node:fs/promises";
import path from "node:path";

import type { Plugin } from "vite-plus";

/**
 * The store's migrations (drizzle-kit's `.sql` files) bundled as strings,
 * so the Worker is the one `index.js` the deploy checks for
 * (scripts/deploy/cf-deploy.ts) rather than a bundle with text modules beside it.
 * Runs before cf's plugin, which would otherwise keep them as Text
 * modules. Either way the Worker imports each as its text; the tests'
 * Worker keeps them as Text modules (vite.workerd.config.ts).
 */
export const sqlAsStrings: Plugin = {
  name: "research:sql-as-strings",
  enforce: "pre",
  resolveId: {
    filter: { id: /\.sql$/u },
    handler: (source, importer) =>
      importer === undefined
        ? undefined
        : `\0sql:${path.resolve(path.dirname(importer), source)}`,
  },
  load: {
    filter: { id: /^\0sql:/u },
    async handler(id) {
      const file = id.slice("\0sql:".length);
      this.addWatchFile(file);
      return `export default ${JSON.stringify(await readFile(file, "utf-8"))};`;
    },
  },
};
