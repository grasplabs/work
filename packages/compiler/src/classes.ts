/**
 * The design system's checks of an App's classes, in the build's Tailwind
 * step: every class a page or a component writes, read as Tailwind reads
 * it, against the kit's theme and components (`Kit.components`), each
 * refusal naming what to use instead.
 *
 * - `design/no-unknown-classes`: a class Tailwind makes no CSS of, nor any
 *   stylesheet of the App's packages declares (`ClassCheck`).
 * - `design/no-restyle`: a class on one of the kit's components that sets
 *   its look (colour, type, spacing, shape, effects, motion), or an
 *   inline `style` on one: a component owns its look, its variants pick
 *   it, and a page only places it.
 *
 * Everything else is the page's own: on its own elements and components,
 * and a package's, any class Tailwind makes, a value of its own (`[…]`)
 * or a colour of Tailwind's palette, and an inline style.
 *
 * Classes are read where the source writes them: a `className`, and what
 * a class helper (`cn`, `clsx`, `cva`, …) takes as classes; a `style`
 * where it is written on a kit component. A class built at run time
 * can't be read, nor a `style` a spread passes (`<Button {...props} />`,
 * most often a component of the page's own handing its props on), and
 * the frame's CSP holds what the page does with them.
 */
import { __unstable__loadDesignSystem } from "tailwindcss";

import kit from "#kit";

import type { Diagnostic } from "./diagnostic.ts";
import { kitStylesheet, ownEntry } from "./kit.ts";
import { child, children, walk } from "./syntax.ts";
import type { Node, Parsed } from "./syntax.ts";

/** Added to every refusal of a restyle: an App uses the kit as it is. */
const designNote =
  "Pages can't change the kit (@grasp-os/app-kit): use what it has, or build the look from plain elements.";

/** Helpers whose string arguments are class lists. */
const classHelpers = new Set([
  "cn",
  "clsx",
  "cva",
  "twMerge",
  "twJoin",
  "classNames",
]);

/** cva's keys whose string values are classes in a compound variant. */
const cvaClassKeys = new Set(["class", "className"]);

/** A string of classes in the source: its text, and where it starts. */
interface ClassText {
  text: string;
  /** The offset of the text's first unit in the file. */
  start: number;
}

/** A string literal's or a template's text, where its first unit is. */
const textOf = (node: Node): ClassText[] => {
  if (node.type === "Literal" && typeof node.value === "string") {
    return [{ text: node.value, start: node.start + 1 }];
  }
  if (node.type === "TemplateElement") {
    // Its value is `{ raw, cooked }`, not a node.
    const { value } = node;
    const cooked: unknown =
      typeof value === "object" && value !== null
        ? Reflect.get(value, "cooked")
        : undefined;
    return typeof cooked === "string"
      ? [{ text: cooked, start: node.start }]
      : [];
  }
  return [];
};

/** A property's key as written: an identifier's name or a string's text. */
const keyName = (property: Node): string | undefined => {
  const key = child(property, "key");
  if (property.computed === true || key === undefined) {
    return undefined;
  }
  const name = key.type === "Identifier" ? key.name : key.value;
  return typeof name === "string" ? name : undefined;
};

/** A property's key as clsx reads it, a class: its text, where it starts. */
const keyText = (property: Node): ClassText[] => {
  const key = child(property, "key");
  if (property.computed === true || key === undefined) {
    return [];
  }
  if (key.type === "Literal") {
    return textOf(key);
  }
  return key.type === "Identifier" && typeof key.name === "string"
    ? [{ text: key.name, start: key.start }]
    : [];
};

/** Reads an expression's class texts (`classesIn`), as clsx reads it with `keys`. */
type Read = (node: Node | undefined, keys: boolean) => ClassText[];

/** What a helper call takes as classes: each argument, by the helper's rules. */
const helperClasses = (call: Node, read: Read): ClassText[] => {
  const callee = child(call, "callee");
  const helper = callee?.type === "Identifier" ? callee.name : undefined;
  const [first, options] = children(call, "arguments");
  if (helper !== "cva") {
    return children(call, "arguments").flatMap((each) => read(each, true));
  }
  // cva: its base, each variant's value and a compound variant's class.
  const variants = children(options, "properties").flatMap((property) => {
    const name = keyName(property);
    const value = child(property, "value");
    if (name === "variants") {
      return children(value, "properties").flatMap((group) =>
        children(child(group, "value"), "properties").flatMap((each) =>
          read(child(each, "value"), false)
        )
      );
    }
    if (name === "compoundVariants") {
      return children(value, "elements").flatMap((compound) =>
        children(compound, "properties")
          .filter((each) => cvaClassKeys.has(keyName(each) ?? ""))
          .flatMap((each) => read(child(each, "value"), false))
      );
    }
    return [];
  });
  return [...read(first, false), ...variants];
};

/** Whether `node` calls a class helper (`classHelpers`). */
const isHelperCall = (node: Node): boolean => {
  const callee = child(node, "callee");
  return (
    node.type === "CallExpression" &&
    callee?.type === "Identifier" &&
    typeof callee.name === "string" &&
    classHelpers.has(callee.name)
  );
};

/** Expressions a class text passes through unchanged. */
const wrappers = new Set([
  "JSXExpressionContainer",
  "ParenthesizedExpression",
  "TSAsExpression",
  "TSSatisfiesExpression",
]);

/**
 * The class texts an expression can give: its strings, both sides of a
 * condition, what a class helper takes (each helper call read added to
 * `seen`); with `keys`, as clsx reads an object, its keys. Nothing it
 * can't read: a variable, any other call.
 */
const classesIn = (
  node: Node | undefined,
  seen: Set<Node>,
  keys: boolean
): ClassText[] => {
  const read: Read = (each, asKeys) => classesIn(each, seen, asKeys);
  if (node === undefined) {
    return [];
  }
  if (wrappers.has(node.type)) {
    return read(child(node, "expression"), keys);
  }
  if (isHelperCall(node)) {
    seen.add(node);
    return helperClasses(node, read);
  }
  switch (node.type) {
    case "Literal": {
      return textOf(node);
    }
    case "TemplateLiteral": {
      return [
        ...children(node, "quasis").flatMap(textOf),
        ...children(node, "expressions").flatMap((each) => read(each, keys)),
      ];
    }
    case "ConditionalExpression": {
      return [
        ...read(child(node, "consequent"), keys),
        ...read(child(node, "alternate"), keys),
      ];
    }
    // `a && "x"` gives `a` only when it's falsy: never a class.
    case "LogicalExpression": {
      return [
        ...(node.operator === "&&" ? [] : read(child(node, "left"), keys)),
        ...read(child(node, "right"), keys),
      ];
    }
    case "ArrayExpression": {
      return children(node, "elements").flatMap((each) => read(each, keys));
    }
    case "ObjectExpression": {
      return keys ? children(node, "properties").flatMap(keyText) : [];
    }
    default: {
      return [];
    }
  }
};

/** A kit component as a page writes it: its name, and its module. */
export interface KitComponent {
  readonly name: string;
  readonly module: string;
}

/** A class as written, where it is, and the kit component it is on, if any. */
export interface ClassSite {
  readonly name: string;
  readonly line: number;
  readonly column: number;
  /** The kit component it is on. */
  readonly component?: KitComponent;
}

/** An inline `style` written on a kit component, where it is. */
export interface StyleSite {
  readonly line: number;
  readonly column: number;
  readonly component: KitComponent;
}

/** What a file writes that the design checks read: its classes, and its inline styles on kit components. */
export interface DesignSites {
  classes: ClassSite[];
  styles: StyleSite[];
}

const whitespace = /\S+/gu;

/** What a JSX element is named, as written: `Button`, or `Card` of `Card.Title`. */
const elementName = (opening: Node): string | undefined => {
  let name = child(opening, "name");
  while (name?.type === "JSXMemberExpression") {
    name = child(name, "object");
  }
  return name?.type === "JSXIdentifier" && typeof name.name === "string"
    ? name.name
    : undefined;
};

/** The kit's component modules a file imports, by the local name of each import. */
const kitImports = (program: Node): Map<string, string> => {
  const imported = new Map<string, string>();
  for (const statement of children(program, "body")) {
    const source = child(statement, "source")?.value;
    if (
      statement.type !== "ImportDeclaration" ||
      typeof source !== "string" ||
      ownEntry(kit.components, source) === undefined
    ) {
      continue;
    }
    for (const specifier of children(statement, "specifiers")) {
      const local = child(specifier, "local")?.name;
      if (typeof local === "string") {
        imported.set(local, source);
      }
    }
  }
  return imported;
};

/**
 * Every class a page or a component (`tree`) writes where a class goes,
 * where it is, and the kit component it is on; and every `style` it
 * writes on a kit component. None of a file that doesn't parse: its
 * compile says why.
 */
export const designSitesOf = (tree: Parsed | undefined): DesignSites => {
  if (tree === undefined) {
    return { classes: [], styles: [] };
  }
  const fromKit = kitImports(tree.program);
  const seen = new Set<Node>();
  const found: ClassSite[] = [];
  const styles: StyleSite[] = [];
  const add = (
    texts: ClassText[],
    component: KitComponent | undefined
  ): void => {
    for (const { text, start } of texts) {
      for (const match of text.matchAll(whitespace)) {
        found.push({
          name: match[0],
          ...tree.at(start + match.index),
          ...(component === undefined ? {} : { component }),
        });
      }
    }
  };
  walk(tree.program, (node) => {
    if (node.type === "JSXOpeningElement") {
      const name = elementName(node);
      const module = name === undefined ? undefined : fromKit.get(name);
      const component =
        name === undefined || module === undefined
          ? undefined
          : { name, module };
      // A spread is no `JSXAttribute`, so has no name: never read.
      for (const attribute of children(node, "attributes")) {
        const attributeName = child(attribute, "name")?.name;
        if (attributeName === "className" || attributeName === "class") {
          add(classesIn(child(attribute, "value"), seen, false), component);
        } else if (attributeName === "style" && component !== undefined) {
          styles.push({ ...tree.at(attribute.start), component });
        }
      }
    }
  });
  // Class helpers outside a `className`: a component's own `cva`, a
  // `cn(…)` kept in a variable.
  walk(tree.program, (node) => {
    if (isHelperCall(node) && !seen.has(node)) {
      add(classesIn(node, seen, false), undefined);
    }
  });
  return { classes: found, styles };
};

/**
 * The look a CSS property sets, which a kit component owns: its colour,
 * spacing (padding and gaps), type, shape, effects and motion, as
 * shadcn's lint sorts properties. Anything else places it (margin, size,
 * position, display, flex and grid placement, text alignment): a page's.
 */
const looks: readonly [RegExp, string][] = [
  [
    /(?:^|-)color$|^(?:background|fill|stroke|--tw-(?:gradient-(?:from|via|to)|shadow-color|ring-color|inset-ring-color|inset-shadow-color)$|--tw-.*-color$)/u,
    "colour",
  ],
  [/^(?:padding|gap$|row-gap$|column-gap$)/u, "spacing"],
  [
    /^(?:font|letter-spacing$|line-height$|text-decoration|text-transform$|text-indent$|text-underline|word-spacing$|list-style|--tw-(?:font|leading|tracking))/u,
    "type",
  ],
  [
    /^(?:border(?:-(?:top|right|bottom|left|inline|block)(?:-(?:start|end))?)?(?:-(?:width|style|radius))?$|border-.*-radius$|outline|--tw-ring-width$|--tw-ring-inset$|--tw-border-style$)/u,
    "shape",
  ],
  [
    /^(?:box-shadow|text-shadow|opacity|filter|backdrop-filter|mix-blend-mode|background-blend-mode|--tw-(?:shadow|inset-shadow|drop-shadow|blur|brightness|contrast|grayscale|hue-rotate|invert|saturate|sepia|backdrop-.*)$)/u,
    "effects",
  ],
  [/^(?:transition|animation|--tw-(?:duration|ease|delay)$)/u, "motion"],
];

/** A class as Tailwind reads it against the kit's theme. */
interface Reading {
  /** Whether Tailwind makes CSS of it. */
  known: boolean;
  /** The looks it sets (`looks`), none for a layout class. */
  looks: string[];
}

type DesignSystem = Awaited<ReturnType<typeof __unstable__loadDesignSystem>>;

let designSystem: Promise<DesignSystem> | undefined;

/** Tailwind's design system of the kit's theme, loaded once per isolate. */
const kitDesignSystem = async (): Promise<DesignSystem> => {
  designSystem ??= __unstable__loadDesignSystem(
    kit.stylesheets[kitStylesheet] ?? "",
    {
      // oxlint-disable-next-line require-await -- Tailwind expects a promise
      loadStylesheet: async (id: string) => {
        const content = ownEntry(kit.stylesheets, id);
        if (content === undefined) {
          throw new Error(`The stylesheet "${id}" is not in the kit`);
        }
        return { path: id, base: "/", content };
      },
    }
  );
  return await designSystem;
};

/** Classes that mark an element for others' variants, and make no CSS. */
const markers = /^(?:group|peer)(?:\/[\w-]+)?$/u;

const readings = new Map<string, Reading>();

/** The property of every declaration under `nodes` of Tailwind's AST. */
const declarations = (nodes: readonly unknown[]): string[] =>
  nodes.flatMap((node): string[] => {
    if (typeof node !== "object" || node === null) {
      return [];
    }
    const kind: unknown = Reflect.get(node, "kind");
    if (kind === "declaration") {
      const property: unknown = Reflect.get(node, "property");
      return typeof property === "string" ? [property] : [];
    }
    const inner: unknown = Reflect.get(node, "nodes");
    return Array.isArray(inner) ? declarations(inner) : [];
  });

/** `name` as Tailwind reads it (`Reading`), kept for the isolate's later builds. */
const readingOf = (design: DesignSystem, name: string): Reading => {
  const kept = readings.get(name);
  if (kept !== undefined) {
    return kept;
  }
  const [ast = []] = design.candidatesToAst([name]);
  const declared = declarations(ast);
  const reading: Reading = {
    known: declared.length > 0 || markers.test(name),
    looks: [
      ...new Set(
        declared.flatMap((property) =>
          looks
            .filter(([pattern]) => pattern.test(property))
            .map(([, look]) => look)
        )
      ),
    ],
  };
  if (readings.size > 50_000) {
    readings.clear();
  }
  readings.set(name, reading);
  return reading;
};

/** The edit distance of two strings, for the nearest known class. */
const distance = (a: string, b: string): number => {
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const row = [i];
    for (let j = 1; j <= b.length; j += 1) {
      row[j] = Math.min(
        (previous[j] ?? 0) + 1,
        (row[j - 1] ?? 0) + 1,
        (previous[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1)
      );
    }
    previous = row;
  }
  return previous[b.length] ?? 0;
};

/** The variants before a class's utility (`md:hover:`), and the utility. */
const variantsOf = (name: string): [string, string] => {
  let depth = 0;
  let split = 0;
  for (let index = 0; index < name.length; index += 1) {
    const char = name.charAt(index);
    if (char === "[" || char === "(") {
      depth += 1;
    } else if (char === "]" || char === ")") {
      depth -= 1;
    } else if (char === ":" && depth === 0) {
      split = index + 1;
    }
  }
  return [name.slice(0, split), name.slice(split)];
};

/** The known class nearest `name`, close enough to be a slip, if there is one. */
const nearestOf = (design: DesignSystem, name: string): string | undefined => {
  const [variants, utility] = variantsOf(name);
  let best: string | undefined;
  let bestDistance = Math.max(2, Math.floor(utility.length / 4)) + 1;
  for (const [known] of design.getClassList()) {
    if (Math.abs(known.length - utility.length) >= bestDistance) {
      continue;
    }
    const found = distance(utility, known);
    if (found < bestDistance) {
      best = known;
      bestDistance = found;
    }
  }
  return best === undefined ? undefined : `${variants}${best}`;
};

/**
 * How many unknown classes one build looks for the nearest known class
 * of: each look reads every class Tailwind knows (some 23,000), so past
 * these the rest are refused without a suggestion, and a page of many
 * stays within the call's CPU time.
 */
const suggestedPerBuild = 20;

/** The nearest known class of each unknown one looked for, kept for the isolate's later builds. */
const suggestions = new Map<string, string | undefined>();

/**
 * The nearest known class of `name` (`nearestOf`), kept by name; none once
 * `looked` (this build's names looked for) holds `suggestedPerBuild`,
 * whether or not an earlier build looked for it: a build's answer is the
 * same whatever builds ran before it in this isolate.
 */
const nearest = (
  design: DesignSystem,
  name: string,
  looked: Set<string>
): string | undefined => {
  if (!looked.has(name) && looked.size >= suggestedPerBuild) {
    return undefined;
  }
  looked.add(name);
  if (suggestions.has(name)) {
    return suggestions.get(name);
  }
  const found = nearestOf(design, name);
  if (suggestions.size > 50_000) {
    suggestions.clear();
  }
  suggestions.set(name, found);
  return found;
};

/** How many unknown classes a file's findings name, each where it is, before a count. */
const unknownPerFile = 100;

/** A kit module's variant props, as a message offers them. */
const variantsText = (module: string): string => {
  const groups = Object.entries(ownEntry(kit.components, module) ?? {});
  return groups.length === 0
    ? "It has no variants: use it as it is, or build the look from plain elements around it."
    : `Pick one of its variants instead: ${groups
        .map(([prop, values]) => `${prop} (${values.join(", ")})`)
        .join("; ")}.`;
};

/** What `site` breaks, as `reading` reads its class. */
const problemsOf = (
  file: string,
  site: ClassSite,
  reading: Reading,
  design: DesignSystem,
  looked: Set<string>
): Diagnostic[] => {
  const at = { file, line: site.line, column: site.column };
  const error = (rule: string, message: string, fix?: string): Diagnostic => ({
    ...at,
    rule,
    severity: "error",
    message,
    ...(fix === undefined ? {} : { fix }),
  });
  const { name } = site;
  if (!reading.known) {
    const suggestion = nearest(design, name, looked);
    return [
      suggestion === undefined
        ? error(
            "design/no-unknown-classes",
            `"${name}" is not a class the kit's Tailwind knows, so no CSS is generated for it. Fix the spelling, or use a class Tailwind generates from the kit's theme, or one a stylesheet of the App's approved packages declares.`
          )
        : error(
            "design/no-unknown-classes",
            `"${name}" is not a class the kit's Tailwind knows, so no CSS is generated for it. Did you mean "${suggestion}"?`,
            `Replace with "${suggestion}".`
          ),
    ];
  }
  if (site.component !== undefined && reading.looks.length > 0) {
    const { name: component, module } = site.component;
    return [
      error(
        "design/no-restyle",
        `"${name}" is not allowed on <${component}>: <${component}> owns its ${reading.looks.join(" and ")}. ${variantsText(module)} Only layout goes on a kit component (margin, size, position, flex and grid placement); put the rest on an element around it. ${designNote}`
      ),
    ];
  }
  return [];
};

/** What one build's checks of its files' classes share. */
export interface ClassCheck {
  /**
   * The unknown classes the build looked for the nearest known class of
   * (`suggestedPerBuild`), one set for all its files.
   */
  looked: Set<string>;
  /**
   * The classes the App's approved packages' stylesheets declare
   * (kit.ts `packageClassesOf`): classes a page has, which Tailwind may
   * not know.
   */
  packageClasses: ReadonlySet<string>;
}

/**
 * What the classes and inline styles `sites` holds (one file's, `file`)
 * break, each where it is: each class read by Tailwind against the kit's
 * theme, once per class, unless the App's packages declare it, as one
 * build's checks do (`check`).
 */
export const classProblems = async (
  file: string,
  sites: DesignSites,
  check: ClassCheck
): Promise<Diagnostic[]> => {
  const found: Diagnostic[] = sites.styles.map(
    ({ line, column, component: { name, module } }) => ({
      file,
      line,
      column,
      rule: "design/no-restyle",
      severity: "error",
      message: `An inline style is not allowed on <${name}>: <${name}> owns its look. ${variantsText(module)} Place it with layout classes (margin, size, position, flex and grid placement); put an inline style on an element around it. ${designNote}`,
    })
  );
  if (sites.classes.length === 0) {
    return found;
  }
  const design = await kitDesignSystem();
  // The first unknown classes each where it is, then how many more where
  // the next is: a file within the App's limits can write 100,000 classes
  // Tailwind doesn't know, and those past the first are only counted. Each
  // is still looked up as one shown would be (`nearest`), so the build
  // suggests for the same classes in its other files.
  let unknown = 0;
  let next: ClassSite | undefined;
  for (const site of sites.classes) {
    const reading = readingOf(design, site.name);
    // A package's own class: its stylesheet makes its CSS, whatever
    // Tailwind makes of the name.
    if (!reading.known && check.packageClasses.has(site.name)) {
      continue;
    }
    if (!reading.known && unknown >= unknownPerFile) {
      nearest(design, site.name, check.looked);
      next ??= site;
      unknown += 1;
      continue;
    }
    if (!reading.known) {
      unknown += 1;
    }
    for (const problem of problemsOf(
      file,
      site,
      reading,
      design,
      check.looked
    )) {
      found.push(problem);
    }
  }
  if (next !== undefined) {
    found.push({
      file,
      line: next.line,
      column: next.column,
      rule: "design/no-unknown-classes",
      severity: "error",
      message: `And ${unknown - unknownPerFile} more classes in this file that the kit's Tailwind doesn't know, so no CSS is generated for them.`,
    });
  }
  return found;
};
