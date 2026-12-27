import { createServer as createHttpServer } from "node:http";
import { fileURLToPath } from "node:url";

import react from "@vitejs/plugin-react";
import { createServer } from "vite-plus";
import { describe, expect, it } from "vite-plus/test";

// The entry starts the whole page as it runs: its root, its error reports
// and, through the routes, core's connection. The dev server runs a module
// it can replace in place again in the same page, and React Refresh makes
// one of any that defines a component: the entry would start a second page
// under the first. Without one, a change that reaches it loads the page anew.

describe("the page's entry", () => {
  it("is never run again in a page it started, as the dev server can't replace it in place", async () => {
    const server = await createServer({
      configFile: false,
      root: fileURLToPath(new URL("../", import.meta.url)),
      logLevel: "silent",
      plugins: [react()],
      optimizeDeps: { noDiscovery: true },
      server: {
        middlewareMode: true,
        preTransformRequests: false,
        watch: null,
        // Never listening: it opens no port.
        hmr: { server: createHttpServer() },
      },
    });
    try {
      const replaceable = async (url: string) => {
        await server.transformRequest(url);
        const found = await server.moduleGraph.getModuleByUrl(url);
        return found?.isSelfAccepting;
      };

      expect({
        entry: await replaceable("/src/main.tsx"),
        // A component's own file is, so the check sees what it looks for.
        component: await replaceable("/src/errors/error-text.tsx"),
      }).toStrictEqual({ entry: false, component: true });
    } finally {
      await server.close();
    }
  });
});
