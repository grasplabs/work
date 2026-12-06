import { existsSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import type { Plugin } from "vite-plus";

// The app's empty frame (src/outline/outline.tsx), in index.html from the
// first paint until the app has drawn its own (styles.css): Vite's way of
// pre-rendering, a server build of the page's entry rendered by React's own
// server renderer as the client's build runs. The web app's `build` script
// makes the server build first (`--ssr src/outline/outline.server.tsx`,
// into `outlineBuild`); this puts what it drew into the page:
//
// - the outline beside #root, out of reach (`inert`) and unseen by
//   assistive technology, which the app's own frame replaces;
// - Damsko's head script that folds its sidebar as the person left it
//   (`sidebarStateScript`), a file under `/assets/` as every script the
//   page runs (the CSP allows no inline one), right after the page's own;
// - its class names, whose generated rules the first stylesheet holds
//   (lean-parts.ts `firstPaintClasses`).

/** Where the web app's `build` script puts the outline's server build. */
export const outlineBuild = "node_modules/.cache/outline";

/** What the server build exports (src/outline/outline.server.tsx). */
interface Drawn {
  markup: string;
  foldScript: string;
}

const isDrawn = (value: unknown): value is Drawn =>
  typeof value === "object" &&
  value !== null &&
  "markup" in value &&
  typeof value.markup === "string" &&
  "foldScript" in value &&
  typeof value.foldScript === "string";

/** Every class name the markup's elements carry. */
export const classesOf = (markup: string): Set<string> =>
  new Set(
    [...markup.matchAll(/\sclass="(?<names>[^"]*)"/gu)].flatMap(({ groups }) =>
      (groups?.names ?? "").split(/\s+/u).filter(Boolean)
    )
  );

export const outlinePrerender = (): {
  plugin: Plugin;
  classes: () => ReadonlySet<string>;
} => {
  let drawn: Drawn | undefined;
  let classes = new Set<string>();
  let root = "";
  let base = "/";
  const plugin: Plugin = {
    name: "grasp:outline-prerender",
    apply: (_config, { command, isSsrBuild }) =>
      command === "build" && isSsrBuild !== true,
    configResolved: (config) => {
      ({ root, base } = config);
    },
    buildStart: async () => {
      const file = path.join(root, outlineBuild, "outline.server.js");
      if (!existsSync(file)) {
        throw new Error(
          `outline-prerender: no ${file}; build with the web app's \`build\` script, which makes it first`
        );
      }
      const module: unknown = await import(pathToFileURL(file).href);
      if (!isDrawn(module)) {
        throw new Error(`outline-prerender: ${file} drew no outline`);
      }
      drawn = module;
      classes = classesOf(module.markup);
    },
    generateBundle: {
      // After Vite wrote index.html, which this adds the outline to.
      order: "post",
      handler(_options, bundle) {
        const html = bundle["index.html"];
        if (
          drawn === undefined ||
          html?.type !== "asset" ||
          typeof html.source !== "string"
        ) {
          throw new Error("outline-prerender: the build has no index.html");
        }
        const headScript = /<script src="[^"]+"><\/script>/u.exec(
          html.source
        )?.[0];
        const rootTag = '<div id="root"></div>';
        if (headScript === undefined || !html.source.includes(rootTag)) {
          throw new Error(
            "outline-prerender: index.html has no head script or no #root"
          );
        }
        const fold = this.getFileName(
          this.emitFile({
            type: "asset",
            name: "sidebar-fold.js",
            source: drawn.foldScript,
          })
        );
        html.source = html.source
          .replace(
            headScript,
            `${headScript}\n    <script src="${base}${fold}"></script>`
          )
          .replace(
            rootTag,
            `${rootTag}\n    <div id="outline" aria-hidden="true" inert>${drawn.markup}</div>`
          );
      },
    },
  };
  return { plugin, classes: () => classes };
};
