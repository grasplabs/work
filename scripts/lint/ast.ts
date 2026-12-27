/**
 * What the lint rules share of the syntax tree: a node as they read one,
 * and the module a relative import leads to, found and parsed one way.
 */
import { readFileSync, statSync } from "node:fs";
import nodePath from "node:path";

import { parseSync } from "oxc-parser";

/** The lines a node, token or comment starts and ends on. */
export interface Lines {
  start: { line: number };
  end: { line: number };
}

/** A node of the syntax tree, with what the rules read of one. */
export interface Node {
  type: string;
  name?: Node | string;
  value?: unknown;
  kind?: string;
  operator?: string;
  async?: boolean;
  computed?: boolean;
  static?: boolean;
  accessibility?: string;
  importKind?: string;
  exportKind?: string;
  quasis?: { value: { raw: string; cooked?: string | null } }[];
  source?: Node | null;
  specifiers?: Node[];
  local?: Node;
  imported?: Node;
  exported?: Node | null;
  declaration?: Node | null;
  declarations?: Node[];
  id?: Node | null;
  init?: Node | null;
  superClass?: Node | null;
  body?: Node | Node[];
  params?: Node[];
  expression?: Node;
  expressions?: Node[];
  object?: Node;
  property?: Node;
  properties?: Node[];
  key?: Node;
  elements?: (Node | null)[];
  callee?: Node;
  argument?: Node;
  arguments?: Node[];
  consequent?: Node;
  alternate?: Node;
  left?: Node;
  right?: Node;
  openingElement?: Node;
  attributes?: Node[];
  children?: Node[];
  typeAnnotation?: Node | null;
  typeName?: Node;
  typeArguments?: Node | null;
  types?: Node[];
  members?: Node[];
  parent?: Node;
  loc?: Lines;
}

/** Whether `value` is a node of the syntax tree. */
export const isNode = (value: unknown): value is Node =>
  typeof value === "object" &&
  value !== null &&
  typeof Reflect.get(value, "type") === "string";

/** The modules parsed so far, by file, as of when they last changed. */
const parsed = new Map<string, { mtimeMs: number; body: Node[] }>();

/** The TypeScript files a JavaScript extension of an import stands for. */
const typedExtensions: Record<string, readonly string[]> = {
  ".js": [".ts", ".tsx"],
  ".jsx": [".tsx"],
  ".mjs": [".mts"],
  ".cjs": [".cts"],
};

/**
 * The file a relative import names, as TypeScript finds it: a `.js` path
 * as `.ts` or `.tsx` (`.jsx` as `.tsx`, `.mjs` as `.mts`, `.cjs` as
 * `.cts`), as written, or with `.ts` or `.tsx`, or its folder's `index`.
 * Undefined if none is.
 */
export const moduleFile = (
  from: string,
  specifier: string
): string | undefined => {
  const base = nodePath.resolve(nodePath.dirname(from), specifier);
  const extension = nodePath.extname(base);
  const stem = base.slice(0, base.length - extension.length);
  const typed = (typedExtensions[extension] ?? []).map(
    (typedExtension) => `${stem}${typedExtension}`
  );
  return [
    ...typed,
    base,
    `${base}.ts`,
    `${base}.tsx`,
    nodePath.join(base, "index.ts"),
    nodePath.join(base, "index.tsx"),
  ].find(
    (file) => statSync(file, { throwIfNoEntry: false })?.isFile() === true
  );
};

/** A module's top-level statements, parsed again only once it changes. */
export const statementsOf = (file: string): Node[] => {
  const { mtimeMs } = statSync(file);
  const cached = parsed.get(file);
  if (cached?.mtimeMs === mtimeMs) {
    return cached.body;
  }
  const { program } = parseSync(file, readFileSync(file, "utf-8"));
  const body: unknown[] = program.body;
  const statements = body.filter(isNode);
  parsed.set(file, { mtimeMs, body: statements });
  return statements;
};
