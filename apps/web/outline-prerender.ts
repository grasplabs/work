import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { build } from "vite-plus";
import type { Plugin } from "vite-plus";

// The app's empty frame (src/outline/outline.tsx), in index.html from the
// first paint until the app has drawn its own (styles.css): Vite's way of
// pre-rendering, a server build of an entry rendered by React's own server
// renderer, here as the client's build starts (Vite's `build()`, with this
// config: the same plugins, so the same StyleX class names). Drawn afresh
// on every build, kept nowhere. This puts what it drew into the page:
//
// - the outline beside #root, out of reach (`inert`) and unseen by
//   assistive technology, which the app's own frame replaces;
// - Damsko's head script that folds its sidebar as the person left it
//   (`sidebarStateScript`), at the end of the page's own head script
//   (src/theme.js), so the page still waits for one script alone;
// - its class names, whose generated rules the first stylesheet holds
//   (lean-parts.ts `firstPaintClasses`).

/** The entry the outline is drawn from. */
const entry = "src/outline/outline.server.tsx";

/** What the entry exports (src/outline/outline.server.tsx). */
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

/**
 * The entry, built for Node with everything it imports in it, then run
 * from a folder of its own that goes with it.
 */
const draw = async (
  configFile: string | false,
  root: string,
  mode: string
): Promise<Drawn> => {
  const built = await build({
    configFile,
    root,
    mode,
    logLevel: "warn",
    ssr: { noExternal: true },
    build: { ssr: entry, write: false, copyPublicDir: false },
  });
  const outputs = (Array.isArray(built) ? built : [built]).flatMap((each) =>
    "output" in each ? each.output : []
  );
  const dir = mkdtempSync(path.join(tmpdir(), "grasp-outline-"));
  try {
    for (const output of outputs) {
      const file = path.join(dir, output.fileName);
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(
        file,
        output.type === "chunk" ? output.code : output.source
      );
    }
    const start = outputs.find(
      (output) => output.type === "chunk" && output.isEntry
    );
    if (start === undefined) {
      throw new Error("outline-prerender: the server build has no entry");
    }
    const module: unknown = await import(
      pathToFileURL(path.join(dir, start.fileName)).href
    );
    if (!isDrawn(module)) {
      throw new Error(`outline-prerender: ${entry} drew no outline`);
    }
    return { markup: module.markup, foldScript: module.foldScript };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

export const outlinePrerender = (): {
  plugin: Plugin;
  classes: () => ReadonlySet<string>;
} => {
  let drawn: Drawn | undefined;
  let classes = new Set<string>();
  let configFile: string | false = false;
  let root = "";
  let mode = "production";
  let base = "/";
  const plugin: Plugin = {
    name: "grasp:outline-prerender",
    // The client's build: not the outline's own.
    apply: (_config, { command, isSsrBuild }) =>
      command === "build" && isSsrBuild !== true,
    configResolved: (config) => {
      ({ root, mode, base } = config);
      configFile = config.configFile ?? false;
    },
    buildStart: async () => {
      drawn = await draw(configFile, root, mode);
      classes = classesOf(drawn.markup);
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
        const headScript = /<script src="(?<src>[^"]+)"><\/script>/u.exec(
          html.source
        )?.groups?.src;
        const theme =
          headScript === undefined
            ? undefined
            : bundle[headScript.slice(base.length)];
        const rootTag = '<div id="root"></div>';
        if (
          headScript === undefined ||
          theme?.type !== "asset" ||
          !html.source.includes(rootTag)
        ) {
          throw new Error(
            "outline-prerender: index.html has no head script or no #root"
          );
        }
        // The head script with Damsko's fold after it, named by what it
        // now holds.
        const withFold = this.getFileName(
          this.emitFile({
            type: "asset",
            name: "theme.js",
            source: `${String(theme.source)}\n${drawn.foldScript}\n`,
          })
        );
        Reflect.deleteProperty(bundle, theme.fileName);
        html.source = html.source
          .replace(`src="${headScript}"`, `src="${base}${withFold}"`)
          .replace(
            rootTag,
            `${rootTag}\n    <div id="outline" aria-hidden="true" inert>${drawn.markup}</div>`
          );
      },
    },
  };
  return { plugin, classes: () => classes };
};
