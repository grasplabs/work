/**
 * What a page's build makes of its packages' stylesheets and of the files
 * they and its modules point at (bundle.ts): WebAssembly, fonts, images
 * and media (`packageFileTypes`). Rolldown no longer bundles CSS, so a
 * stylesheet is bundled with Lightning CSS, its own `@import`s inlined as
 * the standard says (a condition kept around what it imports), and every
 * file it points at with `url()` emitted beside the build's modules. Each
 * file is emitted as a Rolldown asset named by the SHA-256 of its bytes
 * (`packageAssetOf`), and pointed at relative to what points at it, so it
 * is found in the one directory a page loads its packages' files from:
 *
 * - a module that imports a stylesheet (`import "./style.css"`, or the
 *   App importing `pkg/style.css`) imports an empty module in its place;
 *   the stylesheets the modules of each chunk import, in order, are that
 *   chunk's stylesheet (`stylesheetOf`), which the page loads with it;
 * - a module that imports a file (`import icon from "./icon.svg"`) gets
 *   its address, as `new URL(…, import.meta.url).href`;
 * - `new URL("./x.wasm", import.meta.url)` points at the file emitted.
 *
 * Every file is read through the view of the package that points at it
 * (plugin.ts), never outside it; one that isn't there, or of no type a
 * page loads, is left as the package wrote it, and fails where the page
 * asks for it, as a missing file does anywhere. A URL elsewhere
 * (`https:`, `//`) is left as written too and fetched by nobody: the
 * page's policy loads nothing from elsewhere (core's security-headers.ts),
 * and an `@import` of one is dropped (`nothingElsewhere`). An `@import`
 * of anything but a stylesheet is refused. An App's server loads none of
 * these: there, a stylesheet or such a file is refused.
 */
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  isPackageAssetType,
  packageAssetOf,
  stylesheetClassChars,
} from "@grasp-os/shared/packages";
import type { PackageAssetType } from "@grasp-os/shared/packages";
import { bundleAsync, transform } from "lightningcss";
import type { Plugin, PluginContext } from "rolldown";
import { parseSync } from "rolldown/utils";

import { emptyPrefix } from "./plugin.ts";
import type { graspPlugin } from "./plugin.ts";
import type { BuildTarget } from "./settings.ts";

/** A file's extension, as written; none for a file without. */
const extensionOf = (file: string): string | undefined =>
  /\.(?<extension>[A-Za-z0-9]+)$/u.exec(path.basename(file))?.groups?.extension;

/** What a file is that is no module, by its extension in any case (`packageFileTypes`): none for any other. */
export const assetTypeOf = (file: string): PackageAssetType | undefined => {
  const extension = extensionOf(file)?.toLowerCase();
  return extension !== undefined && isPackageAssetType(extension)
    ? extension
    : undefined;
};

/** What each kind of file is called in a refusal. */
const kindOf = (type: string): string => {
  if (type === "css") {
    return "a stylesheet";
  }
  if (type === "wasm") {
    return "WebAssembly";
  }
  if (/^(?:woff2?|ttf|otf)$/u.test(type)) {
    return "a font";
  }
  if (/^(?:mp3|wav|ogg)$/u.test(type)) {
    return "a sound";
  }
  return /^(?:mp4|webm)$/u.test(type) ? "a video" : "an image";
};

/**
 * Why a package's `file` can't be imported for `target`, by its
 * extension: Rolldown builds JavaScript (and TypeScript), and makes a
 * module of JSON and text; a page also takes a stylesheet and the files
 * `packageFileTypes` names. Anything else, a native Node.js addon or a
 * document (HTML, XML) above all, is refused, and so is a stylesheet or
 * such a file on an App's server. One sentence, `who` being what imports
 * it (an entry, or a package's file).
 */
export const fileRefusal = (
  who: string,
  file: string,
  target: BuildTarget
): string | undefined => {
  // As Rolldown tells them, by case: `UPPER.JSON` isn't JSON to it.
  const extension = extensionOf(file);
  if (
    extension === undefined ||
    /^(?:[cm]?[jt]sx?|json|txt)$/u.test(extension)
  ) {
    return undefined;
  }
  const type = assetTypeOf(file);
  if (type === undefined) {
    const kind =
      extension.toLowerCase() === "node"
        ? "a native Node.js addon"
        : `a .${extension} file`;
    return `${who} is ${kind}, which an App can't import from a package.`;
  }
  return target === "worker"
    ? `${who} is ${kindOf(type)}, which only a page loads, never an App's server: import it in a page.`
    : undefined;
};

const sha256Of = (bytes: Uint8Array | string): string =>
  createHash("sha256").update(bytes).digest("hex");

/**
 * Whether `url` names no file of the package: one with a scheme,
 * protocol-relative, or a fragment alone, read as a URL parser reads it,
 * its tabs and line breaks dropped and the space around it trimmed.
 */
const isElsewhere = (url: string): boolean =>
  /^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/iu.test(
    url.replaceAll(/[\t\n\r]/gu, "").trim()
  );

/**
 * What an `@import` of a stylesheet elsewhere resolves to: a stylesheet
 * of nothing, so it is dropped wherever it stands, and never fetched.
 */
const nothingElsewhere = "\0grasp-elsewhere";

/**
 * The file `url` names, relative to `from`, as a URL is resolved: its
 * escapes read, its query dropped; with its fragment, which names a part
 * of it. None for a URL that names no file of the package (`isElsewhere`).
 */
const fileOfUrl = (
  url: string,
  from: string
): { file: string; fragment: string } | undefined => {
  if (isElsewhere(url)) {
    return undefined;
  }
  try {
    const resolved = new URL(url, pathToFileURL(from));
    return resolved.protocol === "file:"
      ? { file: fileURLToPath(resolved), fragment: resolved.hash }
      : undefined;
  } catch {
    return undefined;
  }
};

/** `text` as a CSS string (CSS Syntax 3, 4.3.5's inverse): quoted, its quotes, backslashes and line breaks escaped. */
const cssString = (text: string): string =>
  `"${text.replaceAll(/["\\]/gu, String.raw`\$&`).replaceAll(/[\n\r\f]/gu, (found) => `\\${found.codePointAt(0)?.toString(16) ?? ""} `)}"`;

/** A `url()` of a stylesheet, as Lightning CSS left a placeholder for it: what it becomes. */
interface PointedAt {
  placeholder: string;
  /** The emitted file it points at, and the fragment after it; none to leave it as written. */
  file?: { ref: string; fragment: string };
  written: string;
}

/**
 * `code`, a stylesheet Lightning CSS bundled, each `url()` placeholder it
 * left, quoted as it writes one, replaced by its URL in `urls` as a CSS
 * string (`cssString`): in one pass, so nothing put in place is read
 * again, and never a placeholder's letters standing elsewhere (a class's
 * name, a string, a `data:` URL).
 */
export const withUrls = (
  code: string,
  urls: ReadonlyMap<string, string>
): string =>
  code.replaceAll(
    /"(?<placeholder>[\w-]+)"/gu,
    (found, placeholder: string) => {
      const url = urls.get(placeholder);
      return url === undefined ? found : cssString(url);
    }
  );

/** A stylesheet bundled: its code, with a placeholder for each `url()`. */
interface Bundled {
  code: string;
  urls: PointedAt[];
}

/** `value[key]` where `value` is an object, else undefined. */
const field = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null
    ? Reflect.get(value, key)
    : undefined;

/** The text a string literal or a template without expressions holds: none for any other node. */
const literalText = (node: unknown): string | undefined => {
  const value = field(node, "value");
  if (field(node, "type") === "Literal") {
    return typeof value === "string" ? value : undefined;
  }
  const quasis = field(node, "quasis");
  const expressions = field(node, "expressions");
  if (
    field(node, "type") !== "TemplateLiteral" ||
    !Array.isArray(quasis) ||
    quasis.length !== 1 ||
    !Array.isArray(expressions) ||
    expressions.length > 0
  ) {
    return undefined;
  }
  const cooked = field(field(quasis[0], "value"), "cooked");
  return typeof cooked === "string" ? cooked : undefined;
};

/** Whether `node` is `import.meta.url`. */
const isImportMetaUrl = (node: unknown): boolean =>
  field(node, "type") === "MemberExpression" &&
  field(node, "computed") === false &&
  field(field(node, "property"), "name") === "url" &&
  field(field(node, "object"), "type") === "MetaProperty" &&
  field(field(field(node, "object"), "meta"), "name") === "import" &&
  field(field(field(node, "object"), "property"), "name") === "meta";

/** Where `code` makes `new URL(<text>, import.meta.url)`: each text's span and value, in order. */
const newUrlSites = (
  code: string,
  file: string
): { start: number; end: number; url: string }[] => {
  const sites: { start: number; end: number; url: string }[] = [];
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const each of node) {
        visit(each);
      }
      return;
    }
    if (typeof node !== "object" || node === null) {
      return;
    }
    const args = field(node, "arguments");
    if (
      field(node, "type") === "NewExpression" &&
      field(field(node, "callee"), "type") === "Identifier" &&
      field(field(node, "callee"), "name") === "URL" &&
      Array.isArray(args) &&
      args.length === 2 &&
      isImportMetaUrl(args[1])
    ) {
      const url = literalText(args[0]);
      const start = field(args[0], "start");
      const end = field(args[0], "end");
      if (
        url !== undefined &&
        typeof start === "number" &&
        typeof end === "number"
      ) {
        sites.push({ start, end, url });
      }
    }
    for (const value of Object.values(node)) {
      visit(value);
    }
  };
  visit(parseSync(file, code).program);
  return sites.toSorted((a, b) => a.start - b.start);
};

/**
 * The plugin for a build for `target`, reading files through `grasp`
 * (plugin.ts), keeping each refusal in `refusals` before the build stops
 * with it, as plugin.ts does, `shown` naming a package's file in it; and
 * each chunk's stylesheet once the build is made, by the chunk's file
 * name (`stylesheetOf`).
 */
export const assetsPlugin = (
  grasp: Pick<ReturnType<typeof graspPlugin>, "resolvedFile" | "filesSeenBy">,
  target: BuildTarget,
  refusals: string[],
  shown: (file: string) => string
): { plugin: Plugin; stylesheetOf: (chunk: string) => string | undefined } => {
  /** Each stylesheet module, bundled, by its id. */
  const stylesheets = new Map<string, Bundled>();
  /** Each file emitted, by its path: its reference. */
  const emitted = new Map<string, string>();
  /** Each chunk's stylesheet, by its file name. */
  const chunkStylesheets = new Map<string, string>();
  const refuse = (context: PluginContext, text: string): never => {
    refusals.push(text);
    return context.error(text);
  };
  /** `file`'s reference, emitted once, of `bytes`, its type told by its extension. */
  const emit = (
    context: PluginContext,
    file: string,
    bytes: Uint8Array
  ): string => {
    let ref = emitted.get(file);
    if (ref === undefined) {
      ref = context.emitFile({
        type: "asset",
        name: path.basename(file),
        source: bytes,
      });
      emitted.set(file, ref);
    }
    return ref;
  };
  /**
   * The file `url` names relative to `from` that a page loads, emitted:
   * none where it names no file `from` may reach, a stylesheet, or one of
   * no type a page loads.
   */
  const emittedAt = (
    context: PluginContext,
    url: string,
    from: string
  ): { ref: string; fragment: string } | undefined => {
    const found = fileOfUrl(url, from);
    const type = found === undefined ? undefined : assetTypeOf(found.file);
    const bytes =
      found === undefined || type === undefined || type === "css"
        ? undefined
        : grasp.filesSeenBy(from).bytes(found.file);
    return found === undefined || bytes === undefined
      ? undefined
      : { ref: emit(context, found.file, bytes), fragment: found.fragment };
  };
  /**
   * `at`, what `specifier`, an `@import` of the stylesheet `from`, names:
   * a stylesheet, or a file a browser field maps to nothing. Anything else
   * is refused, kept in `refusals` before it throws (a document or a
   * native addon as any import of one is, `fileRefusal`), never read as
   * CSS.
   */
  const stylesheetAt = (
    from: string,
    specifier: string,
    at: string
  ): string => {
    if (at.startsWith(emptyPrefix)) {
      return at;
    }
    const refusal =
      fileRefusal(shown(at), at, target) ??
      (assetTypeOf(at) === "css"
        ? undefined
        : `${shown(from)} imports ${specifier}, which isn't a stylesheet.`);
    if (refusal !== undefined) {
      refusals.push(refusal);
      throw new Error(refusal);
    }
    return at;
  };
  /** The stylesheet at `file` bundled, its `@import`s inlined, each `url()` a file emitted or as written. */
  const bundledStylesheet = async (
    context: PluginContext,
    file: string
  ): Promise<Bundled> => {
    /** Each file an `@import` named by its path: the stylesheet it is read as seen by. */
    const seenBy = new Map<string, string>();
    const refused = refusals.length;
    let bundled: Awaited<ReturnType<typeof bundleAsync>>;
    try {
      bundled = await bundleAsync({
        filename: file,
        minify: true,
        analyzeDependencies: true,
        resolver: {
          read: (at) => {
            // Dropped, as one elsewhere, or a file a browser field maps
            // to nothing: a stylesheet of nothing.
            if (at === nothingElsewhere || at.startsWith(emptyPrefix)) {
              return "";
            }
            const by = seenBy.get(at);
            const text =
              by === undefined
                ? grasp.resolvedFile(at)?.text()
                : grasp.filesSeenBy(by).text(at);
            if (text === undefined) {
              throw new Error(`${shown(at)} can't be read.`);
            }
            return text;
          },
          resolve: async (specifier, from) => {
            if (isElsewhere(specifier)) {
              return nothingElsewhere;
            }
            // A path, as a URL is, relative to the stylesheet importing
            // it; else a package's, as a bundler resolves one.
            const relative = fileOfUrl(specifier, from)?.file;
            if (
              relative !== undefined &&
              grasp.filesSeenBy(from).text(relative) !== undefined
            ) {
              seenBy.set(relative, from);
              return stylesheetAt(from, specifier, relative);
            }
            const resolved = await context.resolve(specifier, from, {
              kind: "import-statement",
            });
            if (resolved === null) {
              throw new Error(
                `${shown(from)} imports ${specifier}, which isn't in its package or the packages it depends on.`
              );
            }
            return stylesheetAt(from, specifier, resolved.id);
          },
        },
      });
    } catch (error) {
      // Refused already, as an import of it was (plugin.ts).
      if (refusals.length > refused) {
        throw error;
      }
      const said = field(error, "message");
      return refuse(
        context,
        `${shown(file)} isn't a stylesheet a page can load: ${typeof said === "string" ? said.replace(/\.$/u, "") : "it doesn't parse"}.`
      );
    }
    const urls: PointedAt[] = [];
    for (const dependency of bundled.dependencies ?? []) {
      if (dependency.type === "url") {
        const at = emittedAt(context, dependency.url, dependency.loc.filePath);
        urls.push({
          placeholder: dependency.placeholder,
          written: dependency.url,
          ...(at === undefined ? {} : { file: at }),
        });
      }
    }
    return { code: bundled.code.toString(), urls };
  };
  /** `sheet`'s code, each `url()` pointing at its file by its name beside it, or as written. */
  const finished = (context: PluginContext, sheet: Bundled): string =>
    withUrls(
      sheet.code,
      new Map(
        sheet.urls.map(({ placeholder, file, written }) => [
          placeholder,
          file === undefined
            ? written
            : `./${context.getFileName(file.ref)}${file.fragment}`,
        ])
      )
    );
  const plugin: Plugin = {
    name: "grasp-assets",
    load: {
      async handler(id) {
        if (!path.isAbsolute(id)) {
          return null;
        }
        const refusal = fileRefusal(shown(id), id, target);
        if (refusal !== undefined) {
          return refuse(this, refusal);
        }
        const type = assetTypeOf(id);
        if (type === undefined) {
          return null;
        }
        if (type === "css") {
          stylesheets.set(id, await bundledStylesheet(this, id));
          // Nothing of it runs: what imports it keeps its place (`stylesheetOf`).
          return { code: "", moduleType: "js", moduleSideEffects: true };
        }
        const bytes = grasp.filesSeenBy(id).bytes(id);
        if (bytes === undefined) {
          return this.error(`${shown(id)} can't be read.`);
        }
        return {
          code: `export default import.meta.ROLLUP_FILE_URL_${emit(this, id, bytes)};`,
          moduleType: "js",
        };
      },
    },
    transform: {
      handler(code, id) {
        // A module of JSON or text holds no code of the package's own.
        if (
          target !== "browser" ||
          !path.isAbsolute(id) ||
          /\.(?:json|txt)$/u.test(id) ||
          !code.includes("import.meta.url")
        ) {
          return null;
        }
        let text = "";
        let at = 0;
        for (const { start, end, url } of newUrlSites(code, id)) {
          const file = emittedAt(this, url, id);
          if (file !== undefined) {
            // Its own address, which `new URL` takes as it is.
            text += `${code.slice(at, start)}import.meta.ROLLUP_FILE_URL_${file.ref}`;
            text +=
              file.fragment === "" ? "" : ` + ${JSON.stringify(file.fragment)}`;
            at = end;
          }
        }
        return at === 0 ? null : { code: text + code.slice(at) };
      },
    },
    generateBundle(_, bundle) {
      for (const output of Object.values(bundle)) {
        if (output.type === "chunk") {
          // The stylesheets its modules are, or import, in their order.
          const sheets = new Set<string>();
          for (const id of output.moduleIds) {
            for (const each of [
              id,
              ...(this.getModuleInfo(id)?.importedIds ?? []),
            ]) {
              if (stylesheets.has(each)) {
                sheets.add(each);
              }
            }
          }
          const code = [...sheets]
            .flatMap((id) => {
              const sheet = stylesheets.get(id);
              return sheet === undefined || sheet.code === ""
                ? []
                : [finished(this, sheet)];
            })
            .join("\n");
          // A chunk whose stylesheets minify to nothing loads none.
          if (code !== "") {
            chunkStylesheets.set(output.fileName, code);
          }
        }
      }
    },
  };
  return {
    plugin,
    stylesheetOf: (chunk) => chunkStylesheets.get(chunk),
  };
};

/** The name of an asset Rolldown emits (`assetFileNames`): the SHA-256 of its bytes, its type by its extension. */
export const assetFileName = ({
  names,
  source,
}: {
  names: readonly string[];
  source: Uint8Array | string;
}): string => {
  const type = assetTypeOf(names[0] ?? "");
  if (type === undefined) {
    throw new Error(`${names[0] ?? "A file"} is of no type a page loads.`);
  }
  return packageAssetOf(sha256Of(source), type);
};

/** Adds to `found` the name of every class selector in `node`, part of a selector, at any depth (`:not(.b)`, `:nth-child(2n of .c)`). */
const addClasses = (node: unknown, found: Set<string>): void => {
  if (Array.isArray(node)) {
    for (const each of node) {
      addClasses(each, found);
    }
    return;
  }
  if (typeof node !== "object" || node === null) {
    return;
  }
  const name = field(node, "name");
  if (field(node, "type") === "class" && typeof name === "string") {
    found.add(name);
    return;
  }
  for (const value of Object.values(node)) {
    addClasses(value, found);
  }
};

/**
 * The classes `code`, a stylesheet Lightning CSS bundled, declares, as
 * its parser reads every selector (in `@media`, `@supports`, `@layer`
 * and nested rules too): each class selector's name, escapes undone
 * (`.x\:y` is `x:y`), anywhere in it (`.a:not(.b)` declares both), each
 * once in the order it first comes. Never a comment's or a string's
 * text, nor an attribute selector's (`[class~="c"]`). A name a page can't
 * write as one class (one with white space in it) or longer than
 * `stylesheetClassChars` is left out. None of a stylesheet Lightning CSS
 * can't read again: its classes are no class the page has, never a
 * refusal of the build.
 */
export const stylesheetClasses = (code: string): string[] => {
  const found = new Set<string>();
  try {
    transform({
      filename: "style.css",
      code: new TextEncoder().encode(code),
      visitor: {
        Selector(selector) {
          addClasses(selector, found);
        },
      },
    });
  } catch {
    return [];
  }
  return [...found].filter(
    (name) =>
      name.length > 0 &&
      name.length <= stylesheetClassChars &&
      !/\s/u.test(name)
  );
};

/** A stylesheet's name, as an asset's (`assetFileName`): the SHA-256 of its code. */
export const stylesheetFileName = (code: string): string =>
  packageAssetOf(sha256Of(code), "css");
