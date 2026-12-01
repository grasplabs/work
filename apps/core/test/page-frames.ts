import { sha256Hex } from "@grasp-os/shared/encoding";
import { pageFramePath } from "@grasp-os/shared/pages";
import { routerSecretHeader } from "@grasp-os/shared/router";
import { compatibilityDate } from "@grasp-os/shared/runtime";
import { env, exports } from "cloudflare:workers";
import { parse } from "es-module-lexer/js";
import { z } from "zod";

import { frameKey } from "../src/page-frame.ts";
import type { FrameCode } from "../src/page-frame.ts";

// What a browser loads for a page's frame, through core's own routes:
// the frame's document for a build, its policy, and each module it names.

/**
 * `modules` as a build's kit (`FrameCode`): each a file of its own, named
 * by the hash of its code, as a build that loads no file of the release's.
 */
export const kitOf = async (
  modules: Record<string, string>
): Promise<Pick<FrameCode, "kit" | "kitCode" | "lazyKit">> => {
  const files = await Promise.all(
    Object.entries(modules).map(
      async ([name, code]) => [name, await sha256Hex(code), code] as const
    )
  );
  return {
    kit: Object.fromEntries(files.map(([name, file]) => [name, file])),
    kitCode: Object.fromEntries(files.map(([, file, code]) => [file, code])),
    lazyKit: [],
  };
};

/** A build's kit when it loads none of it. */
export const noKit: Pick<FrameCode, "kit" | "kitCode" | "lazyKit"> = {
  kit: {},
  kitCode: {},
  lazyKit: [],
};

/** A request to core as the router sends it, for `path`. */
export const routed = async (
  path: string,
  headers: Record<string, string> = {}
): Promise<Response> =>
  await exports.default.fetch(`https://core${path}`, {
    headers: { ...headers, [routerSecretHeader]: env.ROUTER_SECRET },
  });

const whitespace = /\s+/u;

/**
 * The directives of a response's Content Security Policy, by name. As in
 * browsers, the first of a repeated directive counts.
 */
export const policyOf = (response: Response): Map<string, string[]> => {
  const header = response.headers.get("content-security-policy") ?? "";
  const directives = new Map<string, string[]>();
  for (const directive of header.split(";")) {
    const [name = "", ...sources] = directive.trim().split(whitespace);
    const key = name.toLowerCase();
    if (key !== "" && !directives.has(key)) {
      directives.set(key, sources);
    }
  }
  return directives;
};

const importMapPattern = /<script type="importmap">(?<json>.*?)<\/script>/su;
const pagePattern =
  /<script type="application\/json" id="page">(?<json>.*?)<\/script>/su;
const preloadPattern =
  /<link rel="modulepreload" href="(?<href>[^"]+)" integrity="(?<integrity>[^"]+)" \/>/gu;
const inlineScriptPattern =
  /<script(?<attributes>[^>]*)>(?<text>.*?)<\/script>/gsu;

/** A CSP hash source for an inline script with exactly `text`. */
const hashSource = async (text: string): Promise<string> => {
  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))
  );
  return `'sha256-${btoa(String.fromCodePoint(...digest))}'`;
};

/** A frame's document, read as a browser reads it, and what it loads. */
export interface LoadedFrame {
  status: number;
  /** The frame's policy, by directive. */
  policy: Map<string, string[]>;
  /** What the document says it runs: `entry` is its page module's address. */
  page: { artifact: string; entry: string; runtime: string; css: string };
  /** The page's module, by name. */
  entry: string;
  /**
   * Each module it loads, by name, with the code its address serves: the
   * kit's its import map names, and the App's, which import each other
   * by address beside the page's own.
   */
  modules: Record<string, string>;
  /** Each module's address, by name. */
  addresses: Record<string, string>;
  /** The import map's Subresource Integrity, by address. */
  integrity: Record<string, string>;
  /** What the document asks for as it is read (`modulepreload`): each address's integrity. */
  preloads: Record<string, string>;
  /** The hash sources of the scripts a browser would run inline in it. */
  inline: string[];
}

const jsonIn = (pattern: RegExp, html: string): unknown =>
  JSON.parse(pattern.exec(html)?.groups?.json ?? "null");

/** What a page frames a build with: its hash, and core's token for it. */
export interface Framed {
  artifact: string;
  frameToken: string;
}

/** The frame's document for a build, as the page frames it. */
export const frameDocument = async (
  { artifact, frameToken }: Framed,
  extra: Record<string, string> = {}
): Promise<Response> => {
  const query = new URLSearchParams({
    load: "test",
    artifact,
    token: frameToken,
    ...extra,
  }).toString();
  return await routed(`${pageFramePath}?${query}`);
};

/**
 * The App's modules of the build `artifact` staged, by name, as their
 * addresses: what its frame's document names only by the page's own,
 * read from the manifest core staged.
 */
const stagedAppModules = async (
  artifact: string
): Promise<Record<string, string>> => {
  const stored = await env.FILES.get(frameKey(artifact));
  const manifest: unknown = await stored?.json();
  const app: unknown =
    typeof manifest === "object" && manifest !== null && "app" in manifest
      ? manifest.app
      : {};
  return z.record(z.string(), z.string()).parse(app);
};

const modulePathPattern =
  /^\/page-modules\/(?<scope>[^/]+)\/(?:\d+\/)?(?<hash>[^/]+)\.js$/u;

/** One module's address in parts: what a frame asks core for. */
export interface ModuleParts {
  scope: string;
  token: string;
  hash: string;
}

/**
 * A module's address, `/page-modules/<scope>/<hash>.js?token=<token>`,
 * in parts.
 */
export const modulePartsOf = (address: string): ModuleParts => {
  const url = new URL(address);
  const { scope = "", hash = "" } =
    modulePathPattern.exec(url.pathname)?.groups ?? {};
  return { scope, token: url.searchParams.get("token") ?? "", hash };
};

/** The path and query core serves a module at, from its parts. */
export const modulePath = ({ scope, token, hash }: ModuleParts): string =>
  `/page-modules/${scope}/${hash}.js?${new URLSearchParams({ token }).toString()}`;

/** Where a module is staged in R2, from its address. */
export const moduleKeyOf = (address: string): string => {
  const { scope, hash } = modulePartsOf(address);
  return `page-modules/${scope}/${hash}.js`;
};

/** A path and query of an absolute address, as core is asked for it. */
export const pathOf = (address: string): string => {
  const { pathname, search } = new URL(address);
  return `${pathname}${search}`;
};

/**
 * The frame core serves for a build, with every module it names fetched
 * from its address: what a browser's frame runs. Null when core serves no
 * page for it.
 */
export const loadFrame = async (
  framed: Framed
): Promise<LoadedFrame | null> => {
  const response = await frameDocument(framed);
  if (response.status !== 200) {
    return null;
  }
  const html = await response.text();
  // SAFETY: core's own document, which writes these shapes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  const { imports, integrity = {} } = jsonIn(importMapPattern, html) as {
    imports: Record<string, string>;
    integrity?: Record<string, string>;
  };
  // SAFETY: as above, core's own document.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  const page = jsonIn(pagePattern, html) as LoadedFrame["page"];
  // The App's modules, which import each other by address beside the
  // page's own, by the names core staged them under.
  const addresses = {
    ...imports,
    ...Object.fromEntries(
      Object.entries(await stagedAppModules(framed.artifact)).map(
        ([name, address]) => [
          name,
          // As the page's module imports it: beside it, under its token.
          new URL(`${address}.js${new URL(page.entry).search}`, page.entry)
            .href,
        ]
      )
    ),
  };
  // Each address once: a kit file holds many names (a preview's import
  // map names every file of the kit).
  const served = new Map(
    await Promise.all(
      [...new Set(Object.values(addresses))].map(async (address) => {
        const module = await routed(pathOf(address));
        return [address, await module.text()] as const;
      })
    )
  );
  const modules = Object.fromEntries(
    Object.entries(addresses).map(([name, address]) => [
      name,
      served.get(address) ?? "",
    ])
  );
  const inline = await Promise.all(
    [...html.matchAll(inlineScriptPattern)]
      // A data block is not run, so no policy governs it.
      .filter(
        ({ groups }) =>
          groups?.attributes?.includes("application/json") !== true
      )
      .map(async ({ groups }) => await hashSource(groups?.text ?? ""))
  );
  const [entry = ""] =
    Object.entries(addresses).find(([, address]) => address === page.entry) ??
    [];
  return {
    status: response.status,
    policy: policyOf(response),
    page,
    entry,
    modules,
    addresses,
    integrity,
    preloads: Object.fromEntries(
      Array.from(html.matchAll(preloadPattern), ({ groups }) => [
        groups?.href ?? "",
        groups?.integrity ?? "",
      ])
    ),
    inline,
  };
};

/**
 * The code core serves of module `address`, from the module
 * directory of `frame`, the preview's frame: what the frame imports.
 */
export const servedFrom = async (
  frame: LoadedFrame | null,
  address: string
): Promise<{ status: number; code: string }> => {
  const response = await routed(
    pathOf(
      new URL(
        `${address}.js${new URL(frame?.page.entry ?? "").search}`,
        frame?.page.entry
      ).href
    )
  );
  return { status: response.status, code: await response.text() };
};

/**
 * The code core serves of every module an update loads (its `modules`,
 * by address), together, from the module directory of `frame`: what the
 * frame imports of it. Its status is the worst of theirs.
 */
export const servedAll = async (
  frame: LoadedFrame | null,
  { modules }: { modules: Record<string, number> }
): Promise<{ status: number; code: string }> => {
  const served = await Promise.all(
    Object.keys(modules).map(
      async (address) => await servedFrom(frame, address)
    )
  );
  return {
    status: Math.max(...served.map(({ status }) => status)),
    code: served.map(({ code }) => code).join("\n"),
  };
};

/** The App's own modules of a frame: the rest are the kit's. */
export const appModulesOf = ({
  modules,
}: Pick<LoadedFrame, "modules">): string[] =>
  Object.keys(modules).filter((name) => name.startsWith("app~"));

/** The kit's modules of a frame, by the names its import map gives them, with their file's code. */
export const kitModulesOf = ({
  modules,
}: LoadedFrame): Record<string, string> =>
  Object.fromEntries(
    Object.entries(modules).filter(([name]) => !name.startsWith("app~"))
  );

/** The kit's file an address names (`/_kit/<file>.js`). */
export const kitFileOf = (address: string): string =>
  /\/_kit\/(?<file>[0-9a-f]{64})\.js$/u.exec(new URL(address).pathname)?.groups
    ?.file ?? "";

/** The addresses of the kit's files a frame's import map names, by name. */
export const kitAddressesOf = ({
  addresses,
}: Pick<LoadedFrame, "addresses">): Record<string, string> =>
  Object.fromEntries(
    Object.entries(addresses).filter(([name]) => !name.startsWith("app~"))
  );

/**
 * The addresses of the kit's files `frame` loads as it starts: those its
 * runtime and its App modules import, and those these import, statically
 * (an `import()` asks for its file only once it runs).
 */
export const kitFilesStarted = (frame: LoadedFrame): string[] => {
  const kit = kitAddressesOf(frame);
  const reached = new Set<string>();
  const follow = (code: string): void => {
    const [imports] = parse(code);
    for (const { specifier, type } of imports) {
      const address =
        typeof specifier === "string" ? kit[specifier] : undefined;
      if (
        type !== "dynamic" &&
        address !== undefined &&
        !reached.has(address)
      ) {
        reached.add(address);
        follow(frame.modules[specifier ?? ""] ?? "");
      }
    }
  };
  follow(`import "${frame.page.runtime}";`);
  for (const name of appModulesOf(frame)) {
    follow(frame.modules[name] ?? "");
  }
  return [...reached];
};

/**
 * Whether `frame`'s policy lets a browser load the script at `address`,
 * as browsers match a source (CSP3): scheme, host and port, then the
 * path, as a prefix when the source ends in `/`, exactly otherwise,
 * never the query. A hash source matches no address.
 */
export const allowsScript = (
  frame: Pick<LoadedFrame, "policy">,
  address: string
): boolean => {
  const { origin, pathname } = new URL(address);
  const path = `${origin}${pathname}`;
  return (frame.policy.get("script-src") ?? []).some((source) =>
    source.endsWith("/") ? path.startsWith(source) : path === source
  );
};

/**
 * A module that is the kit file `own` (`code`) under another name, as an
 * import map points each name of a file at it: its exports, its default
 * among them.
 */
export const reexported = (own: string, code: string): string => {
  const [, named] = parse(code);
  return [
    `export * from "${own}";`,
    ...(named.some(
      (exported) =>
        exported.type !== "reexport-all" && exported.name === "default"
    )
      ? [`export { default } from "${own}";`]
      : []),
  ].join("\n");
};

/**
 * Loads `code` into a fresh isolate, as a page does with an import map,
 * beside `probe`, a module that imports what it reads of them: what its
 * `fetch` answers.
 */
const probed = async (
  code: Record<string, string>,
  probe: string
): Promise<unknown> => {
  const modules = Object.fromEntries(
    Object.entries(code).map(([name, js]) => [name, { js }])
  );
  const worker = env.LOADER.load({
    compatibilityDate,
    mainModule: "probe.js",
    modules: { ...modules, "probe.js": probe },
    globalOutbound: null,
  });
  const response = await worker.getEntrypoint().fetch("https://probe/");
  return await response.json();
};

/**
 * Loads modules into a fresh isolate, as a page does with an import map,
 * and says what `imports` evaluate to there.
 */
export const evaluate = async (
  code: Record<string, string>,
  imports: string[]
): Promise<unknown> =>
  await probed(
    code,
    `${imports.map((name, index) => `import * as m${index} from "${name}";`).join("\n")}
export default {
  fetch: () => Response.json({
${imports.map((name, index) => `    "${name}": Object.fromEntries(Object.entries(m${index}).map(([key, value]) => [key, typeof value])),`).join("\n")}
  }),
};`
  );

/**
 * What `probe` answers beside `frame`'s modules, loaded as the frame
 * loads them: the kit's by the names its import map gives them, each
 * file once, and the App's at their addresses, which they import each
 * other by. `probe` is the code of a module whose default export's
 * `fetch` answers JSON, given the page module's specifier.
 */
export const evaluateFrame = async (
  frame: LoadedFrame,
  probe: (entry: string) => string
): Promise<unknown> => {
  const modules: Record<string, string> = {};
  for (const [name, address] of Object.entries(frame.addresses)) {
    const code = frame.modules[name] ?? "";
    if (name.startsWith("app~")) {
      // Each imports the others under its own token, which names no
      // other module here.
      modules[`${modulePartsOf(address).hash}.js`] = code.replaceAll(
        /\.js\?token=[\w.-]+/gu,
        ".js"
      );
    } else {
      const own = `kit-file~${kitFileOf(address)}.js`;
      modules[own] = code;
      modules[name] = reexported(own, code);
    }
  }
  return await probed(
    modules,
    probe(`${modulePartsOf(frame.page.entry).hash}.js`)
  );
};
