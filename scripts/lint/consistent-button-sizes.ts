/**
 * consistent-button-sizes (apps/web, apps/admin): sibling buttons in the
 * same row or layer footer stand at the same height tier.
 *
 * Damsko's Button shrinks an unsized direct child of a layer footer
 * (`DialogFooter`, `AlertDialogFooter`, `SheetFooter`, `DrawerFooter`) to
 * `sm` (32px) via CSS (`[data-slot=*-footer] > *`), matching `DialogClose`,
 * `AlertDialogCancel`, `AlertDialogAction`, `SheetClose` and `DrawerClose`
 * (which all default to `sm`). Passing an explicit non-`sm` size or wrapping
 * an unsized Button in a DOM element (`<div>`, `<span>`, `<form>`) or a
 * non-`asChild` box (`ButtonGroup`, `Collapsible`) breaks that and puts a
 * 36px button beside a 32px button.
 *
 * The rule enforces two checks:
 * 1. Layer footers: every button inside a layer footer (stopping at nested
 *    `*Content`) must be in the `sm` tier (`sm` / `icon-sm`), and an unsized
 *    `Button` / `HoldButton` must not be wrapped in a DOM element,
 *    `ButtonGroup`, or non-`asChild` `Collapsible` that breaks `> *`.
 * 2. Sibling buttons: simultaneous sibling buttons in the same container
 *    (peering through transparent wrappers like `Fragment` / `React.Fragment`,
 *    `Tooltip`, `*Trigger`, `*Close asChild`, and `Collapsible asChild`,
 *    stopping at `*Content`, and keeping mutually exclusive ternary branches
 *    separate) must share one static height tier. Intentional vertical stacks
 *    (StyleX `flexDirection: "column"` or single-column `display: "grid"`, in
 *    the file or in a relative styles module) and borderless `variant="link"`
 *    buttons are left alone.
 *
 * Known static-analysis limits:
 * - Components are matched by JSX tag name; aliased imports (`Button as Btn`)
 *   are not resolved across bindings.
 * - Dynamic lists (`items.map(...)`) are not unrolled into the enclosing
 *   container; each callback's returned JSX container is checked on its own.
 * - Custom wrapper components rendered as siblings (such as `<GapActions />`)
 *   are opaque to the caller; their own returned rows or fragments are checked
 *   where they are defined.
 */
import { readFileSync, statSync } from "node:fs";
import nodePath from "node:path";

import { parseSync } from "oxc-parser";

interface Node {
  type: string;
  name?: Node | string;
  value?: unknown;
  quasis?: { value: { raw: string; cooked?: string | null } }[];
  expressions?: Node[];
  expression?: Node;
  openingElement?: Node;
  attributes?: Node[];
  children?: Node[];
  argument?: Node;
  arguments?: Node[];
  callee?: Node;
  object?: Node;
  property?: Node;
  computed?: boolean;
  properties?: Node[];
  key?: Node;
  elements?: (Node | null)[];
  consequent?: Node;
  alternate?: Node;
  left?: Node;
  right?: Node;
  operator?: string;
  declarations?: Node[];
  declaration?: Node | null;
  id?: Node | null;
  init?: Node | null;
  body?: Node | Node[];
  source?: Node | null;
  specifiers?: Node[];
  local?: Node;
  imported?: Node;
  importKind?: string;
  parent?: Node;
}

interface Context {
  filename?: string;
  report: (report: {
    node: Node;
    messageId: string;
    data?: Record<string, string>;
  }) => void;
}

type Tier = "xs" | "sm" | "default" | "lg";

type Orientation = "vertical" | "horizontal";

type OrientationMap = Map<string, Map<string, Orientation>>;

type SizeAttr =
  | { readonly kind: "absent" }
  | { readonly kind: "static"; readonly size: string; readonly tier: Tier }
  | { readonly kind: "dynamic" };

interface ButtonEntry {
  readonly node: Node;
  readonly component: string;
  readonly tier: Tier;
  readonly sizeLabel: string;
}

const SIZE_TO_TIER: Readonly<Record<string, Tier>> = {
  xs: "xs",
  "icon-xs": "xs",
  sm: "sm",
  "icon-sm": "sm",
  default: "default",
  icon: "default",
  lg: "lg",
  "icon-lg": "lg",
};

const LAYER_FOOTERS = new Set([
  "DialogFooter",
  "AlertDialogFooter",
  "SheetFooter",
  "DrawerFooter",
]);

/** Containers whose layout is unconditionally horizontal (never skipped as vertical). */
const HORIZONTAL_CONTAINERS = new Set([
  "DialogFooter",
  "AlertDialogFooter",
  "SheetFooter",
  "DrawerFooter",
  "CardFooter",
  "CardAction",
  "ItemActions",
  "PopoverFooter",
  "ButtonGroup",
  "PromptInputFooter",
  "PromptInputTools",
]);

/** Buttons that default to `default` (36px), or `sm` (32px) as direct layer-footer children. */
const DEFAULT_BUTTONS = new Set(["Button", "HoldButton"]);

/** Buttons that always default to `sm` / `icon-sm` (32px). */
const SMALL_BUTTONS = new Set([
  "CopyButton",
  "DropdownMenuMore",
  "AlertDialogCancel",
  "AlertDialogAction",
]);

/** Layer close buttons: `sm` buttons on their own, transparent wrappers with `asChild`. */
const AS_CHILD_SMALL_BUTTONS = new Set([
  "DialogClose",
  "SheetClose",
  "DrawerClose",
]);

/** Wrappers that render no extra DOM box around their trigger/child. */
const ALWAYS_TRANSPARENT_WRAPPERS = new Set([
  "Fragment",
  "Tooltip",
  "TooltipTrigger",
  "Dialog",
  "DialogTrigger",
  "AlertDialog",
  "AlertDialogTrigger",
  "Sheet",
  "SheetTrigger",
  "Drawer",
  "DrawerTrigger",
  "Popover",
  "PopoverTrigger",
  "PopoverClose",
  "DropdownMenu",
  "DropdownMenuTrigger",
  "CollapsibleTrigger",
]);

const VALUE_WRAPPERS = new Set([
  "TSAsExpression",
  "TSSatisfiesExpression",
  "TSNonNullExpression",
  "TSTypeAssertion",
  "TSInstantiationExpression",
  "ParenthesizedExpression",
]);

const isNode = (value: unknown): value is Node =>
  typeof value === "object" &&
  value !== null &&
  typeof Reflect.get(value, "type") === "string";

const unwrap = (node: Node | null | undefined): Node | undefined => {
  let current = node ?? undefined;
  while (current !== undefined && VALUE_WRAPPERS.has(current.type)) {
    current = current.expression;
  }
  return current;
};

const identifierName = (
  node: Node | string | undefined
): string | undefined => {
  if (typeof node === "string") {
    return node;
  }
  if (
    node !== undefined &&
    (node.type === "Identifier" || node.type === "JSXIdentifier") &&
    typeof node.name === "string"
  ) {
    return node.name;
  }
  return undefined;
};

const tagNameOf = (element: Node): string | undefined => {
  const name = element.openingElement?.name;
  if (
    isNode(name) &&
    name.type === "JSXMemberExpression" &&
    identifierName(name.property) === "Fragment"
  ) {
    return "Fragment";
  }
  return identifierName(name);
};

const isLowercaseTag = (name: string): boolean => /^[a-z]/u.test(name);

const staticString = (node: Node | null | undefined): string | undefined => {
  const inner = unwrap(node);
  if (inner === undefined) {
    return undefined;
  }
  if (inner.type === "Literal" && typeof inner.value === "string") {
    return inner.value;
  }
  if (
    inner.type === "TemplateLiteral" &&
    (inner.expressions?.length ?? 0) === 0 &&
    (inner.quasis?.length ?? 0) === 1
  ) {
    const [quasi] = inner.quasis ?? [];
    return quasi?.value.cooked ?? quasi?.value.raw;
  }
  return undefined;
};

const findAttr = (opening: Node | undefined, name: string): Node | undefined =>
  (opening?.attributes ?? []).find(
    (attr) => attr.type === "JSXAttribute" && identifierName(attr.name) === name
  );

const attrStaticString = (
  opening: Node | undefined,
  name: string
): string | undefined => {
  const attr = findAttr(opening, name);
  if (attr === undefined || !isNode(attr.value)) {
    return undefined;
  }
  if (attr.value.type === "JSXExpressionContainer") {
    return staticString(attr.value.expression);
  }
  return staticString(attr.value);
};

const isAsChildTrue = (opening: Node | undefined): boolean => {
  const attr = findAttr(opening, "asChild");
  if (attr === undefined) {
    return false;
  }
  if (attr.value === null || attr.value === undefined) {
    return true;
  }
  if (isNode(attr.value) && attr.value.type === "JSXExpressionContainer") {
    const inner = unwrap(attr.value.expression);
    return inner?.type === "Literal" && inner.value === true;
  }
  return false;
};

const hasJsxChildren = (element: Node): boolean => {
  const attr = findAttr(element.openingElement, "children");
  if (attr !== undefined) {
    if (isNode(attr.value) && attr.value.type === "JSXExpressionContainer") {
      const expr = unwrap(attr.value.expression);
      if (expr?.type === "Identifier" && expr.name === "undefined") {
        return false;
      }
    }
    return true;
  }
  return (element.children ?? []).some((child) => {
    if (child.type === "JSXText") {
      return typeof child.value === "string" && child.value.trim() !== "";
    }
    if (child.type === "JSXExpressionContainer") {
      return child.expression?.type !== "JSXEmptyExpression";
    }
    return true;
  });
};

const readSizeAttr = (opening: Node | undefined): SizeAttr => {
  const attr = findAttr(opening, "size");
  if (attr === undefined) {
    return { kind: "absent" };
  }
  if (!isNode(attr.value)) {
    return { kind: "dynamic" };
  }
  const expr =
    attr.value.type === "JSXExpressionContainer"
      ? unwrap(attr.value.expression)
      : unwrap(attr.value);
  if (expr === undefined) {
    return { kind: "dynamic" };
  }
  if (expr.type === "Identifier" && expr.name === "undefined") {
    return { kind: "absent" };
  }
  const text = staticString(expr);
  if (text === undefined) {
    return { kind: "dynamic" };
  }
  const tier = SIZE_TO_TIER[text];
  return tier === undefined
    ? { kind: "dynamic" }
    : { kind: "static", size: text, tier };
};

/**
 * Resolves the effective static size for `element`. Matches Damsko's
 * `CopyButton` fallback: icon-only `CopyButton` ignores non-icon sizes and
 * renders at `"icon-sm"`, while `CopyButton` with text children ignores icon
 * sizes and renders at `"sm"`.
 */
const effectiveSizeAttr = (element: Node, tagName: string): SizeAttr => {
  const sizeAttr = readSizeAttr(element.openingElement);
  if (tagName !== "CopyButton" || sizeAttr.kind !== "static") {
    return sizeAttr;
  }
  const isIcon = sizeAttr.size.startsWith("icon");
  const withText = hasJsxChildren(element);
  if (withText ? isIcon : !isIcon) {
    return { kind: "static", size: withText ? "sm" : "icon-sm", tier: "sm" };
  }
  return sizeAttr;
};

const isTransparentWrapper = (
  tagName: string,
  opening: Node | undefined
): boolean =>
  ALWAYS_TRANSPARENT_WRAPPERS.has(tagName) ||
  ((AS_CHILD_SMALL_BUTTONS.has(tagName) || tagName === "Collapsible") &&
    isAsChildTrue(opening));

const isSmallButtonTag = (
  tagName: string,
  opening: Node | undefined
): boolean =>
  SMALL_BUTTONS.has(tagName) ||
  (AS_CHILD_SMALL_BUTTONS.has(tagName) && !isAsChildTrue(opening));

const isButtonTag = (tagName: string, opening: Node | undefined): boolean =>
  DEFAULT_BUTTONS.has(tagName) || isSmallButtonTag(tagName, opening);

const isLinkVariant = (opening: Node | undefined): boolean =>
  attrStaticString(opening, "variant") === "link";

/**
 * Whether a CSS `grid-template-columns` value declares multiple columns.
 * Counts top-level whitespace-separated track tokens outside parentheses and
 * treats `repeat(N, ...)` as multi-column unless `N` is `1`.
 */
const isMultiColumnGrid = (value: string): boolean => {
  const cleaned = value.replaceAll(/\[[^\]]*\]/gu, " ").trim();
  if (cleaned === "" || cleaned === "none") {
    return false;
  }
  const tokens: string[] = [];
  let depth = 0;
  let current = "";
  for (const ch of cleaned) {
    if (ch === "(") {
      depth += 1;
      current += ch;
    } else if (ch === ")") {
      depth = Math.max(0, depth - 1);
      current += ch;
    } else if (/\s/u.test(ch) && depth === 0) {
      if (current !== "") {
        tokens.push(current);
        current = "";
      }
    } else {
      current += ch;
    }
  }
  if (current !== "") {
    tokens.push(current);
  }
  if (tokens.length > 1) {
    return true;
  }
  const [only] = tokens;
  if (only === undefined) {
    return false;
  }
  const repeat = /^repeat\(\s*(?<count>[^,\s]+)\s*,/u.exec(only);
  return repeat !== null && repeat.groups?.count !== "1";
};

const propertyNameOf = (prop: Node): string | undefined => {
  if (prop.computed === true) {
    return undefined;
  }
  return (
    identifierName(prop.key) ??
    (prop.key?.type === "Literal" && typeof prop.key.value === "string"
      ? prop.key.value
      : undefined)
  );
};

/** Reads a StyleX property's default string value (`"column"` or `{ default: "column", ... }`). */
const stylexStringProp = (object: Node, key: string): string | undefined => {
  for (const prop of object.properties ?? []) {
    if (prop.type !== "Property" || propertyNameOf(prop) !== key) {
      continue;
    }
    const val = isNode(prop.value) ? unwrap(prop.value) : undefined;
    const direct = staticString(val);
    if (direct !== undefined) {
      return direct;
    }
    if (val?.type === "ObjectExpression") {
      for (const inner of val.properties ?? []) {
        if (
          inner.type === "Property" &&
          propertyNameOf(inner) === "default" &&
          isNode(inner.value)
        ) {
          return staticString(inner.value);
        }
      }
    }
  }
  return undefined;
};

const orientationOfStyleObject = (object: Node): Orientation | undefined => {
  const flexDirection = stylexStringProp(object, "flexDirection");
  if (flexDirection === "column" || flexDirection === "column-reverse") {
    return "vertical";
  }
  if (flexDirection === "row" || flexDirection === "row-reverse") {
    return "horizontal";
  }
  const display = stylexStringProp(object, "display");
  if (display === "grid" || display === "inline-grid") {
    const autoFlow = stylexStringProp(object, "gridAutoFlow");
    if (autoFlow !== undefined && autoFlow.startsWith("column")) {
      return "horizontal";
    }
    const columns = stylexStringProp(object, "gridTemplateColumns");
    if (columns !== undefined && isMultiColumnGrid(columns)) {
      return "horizontal";
    }
    return "vertical";
  }
  if (display === "flex" || display === "inline-flex") {
    return "horizontal";
  }
  return undefined;
};

const isStylexCreateCall = (node: Node | undefined): boolean => {
  if (node?.type !== "CallExpression") {
    return false;
  }
  const { callee } = node;
  if (callee?.type === "Identifier") {
    return callee.name === "create";
  }
  return (
    callee?.type === "MemberExpression" &&
    callee.computed !== true &&
    identifierName(callee.property) === "create"
  );
};

const isStylexPropsCall = (node: Node | undefined): boolean => {
  if (node?.type !== "CallExpression") {
    return false;
  }
  const { callee } = node;
  if (callee?.type === "Identifier") {
    return callee.name === "props";
  }
  return (
    callee?.type === "MemberExpression" &&
    callee.computed !== true &&
    identifierName(callee.property) === "props"
  );
};

/** Extracts `{ styleKey -> orientation }` from the object passed to `stylex.create(...)`. */
const extractStylexEntries = (stylesObj: Node): Map<string, Orientation> => {
  const entries = new Map<string, Orientation>();
  for (const prop of stylesObj.properties ?? []) {
    if (prop.type !== "Property") {
      continue;
    }
    const key = propertyNameOf(prop);
    if (key === undefined || !isNode(prop.value)) {
      continue;
    }
    const raw = unwrap(prop.value);
    const body =
      raw?.type === "ArrowFunctionExpression" && isNode(raw.body)
        ? unwrap(raw.body)
        : raw;
    if (body?.type === "ObjectExpression") {
      const orientation = orientationOfStyleObject(body);
      if (orientation !== undefined) {
        entries.set(key, orientation);
      }
    }
  }
  return entries;
};

/** Collects `const styles = stylex.create({ ... })` orientations declared in a module body. */
const collectStylexFromStatements = (
  statements: readonly Node[]
): OrientationMap => {
  const result: OrientationMap = new Map();
  for (const statement of statements) {
    const decl =
      statement.type === "ExportNamedDeclaration" && statement.declaration
        ? statement.declaration
        : statement;
    if (decl.type !== "VariableDeclaration") {
      continue;
    }
    for (const declarator of decl.declarations ?? []) {
      const varName = identifierName(declarator.id ?? undefined);
      const init = unwrap(declarator.init);
      if (varName === undefined || !isStylexCreateCall(init)) {
        continue;
      }
      const [arg] = init?.arguments ?? [];
      const stylesObj = unwrap(arg);
      if (stylesObj?.type !== "ObjectExpression") {
        continue;
      }
      const entries = extractStylexEntries(stylesObj);
      if (entries.size > 0) {
        result.set(varName, entries);
      }
    }
  }
  return result;
};

/** Cached parsed orientations for relative styles modules, keyed by absolute file path. */
const externalStylesCache = new Map<
  string,
  { mtimeMs: number; orientations: OrientationMap }
>();

const resolveRelativeModule = (
  fromFile: string,
  specifier: string
): string | undefined => {
  try {
    const base = nodePath.resolve(nodePath.dirname(fromFile), specifier);
    return [base, `${base}.ts`, `${base}.tsx`].find(
      (candidate) =>
        statSync(candidate, { throwIfNoEntry: false })?.isFile() === true
    );
  } catch {
    return undefined;
  }
};

const orientationsOfFile = (filePath: string): OrientationMap => {
  try {
    const { mtimeMs } = statSync(filePath);
    const cached = externalStylesCache.get(filePath);
    if (cached?.mtimeMs === mtimeMs) {
      return cached.orientations;
    }
    const { program } = parseSync(filePath, readFileSync(filePath, "utf-8"));
    const body: unknown[] = program.body;
    const statements = body.filter(isNode);
    const orientations = collectStylexFromStatements(statements);
    externalStylesCache.set(filePath, { mtimeMs, orientations });
    return orientations;
  } catch {
    return new Map();
  }
};

/**
 * Collects StyleX orientations declared in `program` as well as any named
 * imports from relative styles modules (`styles.ts`, `*.styles.ts`,
 * `*-styles.ts`, and their `.tsx` equivalents).
 */
const collectStylexOrientations = (
  program: Node,
  filename: string | undefined
): OrientationMap => {
  const statements = Array.isArray(program.body) ? program.body : [];
  const result = collectStylexFromStatements(statements);
  if (filename === undefined || filename === "<input>") {
    return result;
  }
  for (const statement of statements) {
    if (
      statement.type !== "ImportDeclaration" ||
      statement.importKind === "type"
    ) {
      continue;
    }
    const source = staticString(statement.source);
    if (
      source === undefined ||
      !/^\.\.?\//u.test(source) ||
      !/(?:^|[/.-])styles(?:\.[cm]?[jt]sx?)?$/u.test(source)
    ) {
      continue;
    }
    const resolved = resolveRelativeModule(filename, source);
    if (resolved === undefined) {
      continue;
    }
    const imported = orientationsOfFile(resolved);
    for (const specifier of statement.specifiers ?? []) {
      if (
        specifier.type !== "ImportSpecifier" ||
        specifier.importKind === "type"
      ) {
        continue;
      }
      const remoteName =
        identifierName(specifier.imported) ?? staticString(specifier.imported);
      const localName = identifierName(specifier.local);
      if (remoteName === undefined || localName === undefined) {
        continue;
      }
      const entries = imported.get(remoteName);
      if (entries !== undefined) {
        result.set(localName, entries);
      }
    }
  }
  return result;
};

const lookupStyleOrientation = (
  expr: Node | undefined,
  orientations: ReadonlyMap<string, ReadonlyMap<string, Orientation>>
): Orientation | undefined => {
  const inner = unwrap(expr);
  if (inner === undefined) {
    return undefined;
  }
  const member = inner.type === "CallExpression" ? unwrap(inner.callee) : inner;
  if (member?.type !== "MemberExpression" || member.computed === true) {
    return undefined;
  }
  const objName = identifierName(member.object);
  const propName = identifierName(member.property);
  if (objName === undefined || propName === undefined) {
    return undefined;
  }
  return orientations.get(objName)?.get(propName);
};

/**
 * Determines whether a container element's StyleX styles make it a vertical
 * stack (column flex or single-column grid), with no horizontal override.
 */
const isVerticalContainer = (
  opening: Node | undefined,
  orientations: ReadonlyMap<string, ReadonlyMap<string, Orientation>>
): boolean => {
  let unconditional: Orientation | undefined;
  let hasConditionalHorizontal = false;

  const inspect = (
    expr: Node | null | undefined,
    conditional: boolean
  ): void => {
    const inner = unwrap(expr);
    if (inner === undefined) {
      return;
    }
    if (inner.type === "ArrayExpression") {
      for (const el of inner.elements ?? []) {
        inspect(el, conditional);
      }
      return;
    }
    if (inner.type === "LogicalExpression") {
      if (inner.operator !== "&&") {
        inspect(inner.left, true);
      }
      inspect(inner.right, true);
      return;
    }
    if (inner.type === "ConditionalExpression") {
      inspect(inner.consequent, true);
      inspect(inner.alternate, true);
      return;
    }
    const orientation = lookupStyleOrientation(inner, orientations);
    if (orientation === undefined) {
      return;
    }
    if (conditional) {
      if (orientation === "horizontal") {
        hasConditionalHorizontal = true;
      }
    } else {
      unconditional = orientation;
    }
  };

  for (const attr of opening?.attributes ?? []) {
    if (
      attr.type === "JSXSpreadAttribute" &&
      isStylexPropsCall(unwrap(attr.argument))
    ) {
      const call = unwrap(attr.argument);
      for (const arg of call?.arguments ?? []) {
        inspect(arg, false);
      }
    } else if (
      attr.type === "JSXAttribute" &&
      identifierName(attr.name) === "style" &&
      isNode(attr.value) &&
      attr.value.type === "JSXExpressionContainer"
    ) {
      inspect(attr.value.expression, false);
    }
  }

  return unconditional === "vertical" && !hasConditionalHorizontal;
};

/**
 * Whether a JSXFragment or `<Fragment>` is top-level (not directly unfolded
 * into an enclosing JSXElement or JSXFragment that already collects its buttons).
 */
const isTopLevelFragment = (node: Node): boolean => {
  let current = node.parent;
  while (current !== undefined) {
    if (current.type === "JSXElement" || current.type === "JSXFragment") {
      return false;
    }
    if (
      current.type === "JSXExpressionContainer" ||
      current.type === "ConditionalExpression" ||
      current.type === "LogicalExpression" ||
      VALUE_WRAPPERS.has(current.type)
    ) {
      current = current.parent;
    } else {
      return true;
    }
  }
  return true;
};

/**
 * Picks the baseline tier for a non-empty list of sibling buttons: the most
 * frequent tier, breaking ties in favour of the first button's tier.
 */
const baselineTierOf = (buttons: readonly ButtonEntry[]): Tier => {
  const [first] = buttons;
  if (first === undefined) {
    return "default";
  }
  const counts = new Map<Tier, number>();
  for (const button of buttons) {
    counts.set(button.tier, (counts.get(button.tier) ?? 0) + 1);
  }
  let best = first.tier;
  let bestCount = counts.get(best) ?? 0;
  for (const [tier, count] of counts) {
    if (count > bestCount) {
      best = tier;
      bestCount = count;
    }
  }
  return best;
};

export const consistentButtonSizes = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Keep sibling buttons and layer footer actions at the same height tier.",
    },
    messages: {
      footerSize:
        'Actions in <{{footer}}> are small ("sm" / "icon-sm"): <{{component}}> sets size="{{size}}". Remove size or use "sm" / "icon-sm" so every footer action stands the same height.',
      wrappedFooterButton:
        '<{{component}}> inside <{{wrapper}}> in <{{footer}}> is no longer a direct child of the footer, so it renders at default (36px) instead of sm (32px). Pass size="sm" or place it directly inside <{{footer}}>.',
      siblingMismatch:
        'Sibling buttons must have the same height: <{{component}}> is "{{tier}}" ({{size}}), beside a "{{otherTier}}" button. Give sibling buttons the same size tier.',
    },
    schema: [],
  },
  create: (context: Context) => {
    let orientations: OrientationMap = new Map();
    const reported = new Set<Node>();

    const reportOnce = (
      node: Node,
      messageId: string,
      data: Record<string, string>
    ): void => {
      if (reported.has(node)) {
        return;
      }
      reported.add(node);
      context.report({ node, messageId, data });
    };

    const checkFooterButton = (
      inner: Node,
      tagName: string,
      footerName: string,
      wrapperTag?: string
    ): void => {
      const sizeAttr = effectiveSizeAttr(inner, tagName);
      if (sizeAttr.kind === "static" && sizeAttr.tier !== "sm") {
        reportOnce(inner, "footerSize", {
          footer: footerName,
          component: tagName,
          size: sizeAttr.size,
        });
      } else if (
        sizeAttr.kind === "absent" &&
        DEFAULT_BUTTONS.has(tagName) &&
        wrapperTag !== undefined
      ) {
        reportOnce(inner, "wrappedFooterButton", {
          component: tagName,
          wrapper: wrapperTag,
          footer: footerName,
        });
      }
    };

    /** Check 1: validate every button inside a layer footer (stopping at `*Content`). */
    const checkLayerFooter = (footer: Node, footerName: string): void => {
      const walkFooter = (
        node: Node | null | undefined,
        wrapperTag?: string
      ): void => {
        const inner = unwrap(node);
        if (inner === undefined) {
          return;
        }
        if (inner.type === "JSXFragment") {
          for (const child of inner.children ?? []) {
            walkFooter(child, wrapperTag);
          }
          return;
        }
        if (inner.type === "JSXExpressionContainer") {
          walkFooter(inner.expression, wrapperTag);
          return;
        }
        if (inner.type === "ConditionalExpression") {
          walkFooter(inner.consequent, wrapperTag);
          walkFooter(inner.alternate, wrapperTag);
          return;
        }
        if (inner.type === "LogicalExpression") {
          if (inner.operator !== "&&") {
            walkFooter(inner.left, wrapperTag);
          }
          walkFooter(inner.right, wrapperTag);
          return;
        }
        if (inner.type !== "JSXElement") {
          return;
        }
        const tagName = tagNameOf(inner);
        if (tagName === undefined || tagName.endsWith("Content")) {
          return;
        }
        const opening = inner.openingElement;
        if (isButtonTag(tagName, opening)) {
          checkFooterButton(inner, tagName, footerName, wrapperTag);
          return;
        }
        const nextWrapper =
          !isTransparentWrapper(tagName, opening) &&
          (isLowercaseTag(tagName) ||
            tagName === "ButtonGroup" ||
            tagName === "Collapsible")
            ? (wrapperTag ?? tagName)
            : wrapperTag;
        for (const child of inner.children ?? []) {
          walkFooter(child, nextWrapper);
        }
      };

      for (const child of footer.children ?? []) {
        walkFooter(child);
      }
    };

    const resolveButton = (node: Node): ButtonEntry | undefined => {
      const tagName = tagNameOf(node);
      const opening = node.openingElement;
      if (
        tagName === undefined ||
        !isButtonTag(tagName, opening) ||
        isLinkVariant(opening) ||
        reported.has(node)
      ) {
        return undefined;
      }
      const sizeAttr = effectiveSizeAttr(node, tagName);
      if (sizeAttr.kind === "dynamic") {
        return undefined;
      }
      if (sizeAttr.kind === "static") {
        return {
          node,
          component: tagName,
          tier: sizeAttr.tier,
          sizeLabel: `size="${sizeAttr.size}"`,
        };
      }
      const defaultTier: Tier = isSmallButtonTag(tagName, opening)
        ? "sm"
        : "default";
      return {
        node,
        component: tagName,
        tier: defaultTier,
        sizeLabel: `default "${defaultTier}"`,
      };
    };

    const reportMismatchedGroup = (buttons: readonly ButtonEntry[]): void => {
      const tiers = new Set(buttons.map((entry) => entry.tier));
      if (tiers.size <= 1) {
        return;
      }
      const baseline = baselineTierOf(buttons);
      for (const entry of buttons) {
        if (entry.tier !== baseline) {
          reportOnce(entry.node, "siblingMismatch", {
            component: entry.component,
            tier: entry.tier,
            size: entry.sizeLabel,
            otherTier: baseline,
          });
        }
      }
    };

    /** Reports mismatches among buttons that appear simultaneously in one slot sequence. */
    const reportSiblingButtons = (slots: readonly ButtonEntry[][][]): void => {
      for (const branches of slots) {
        for (const branch of branches) {
          if (branch.length >= 2) {
            reportMismatchedGroup(branch);
          }
        }
      }
      const nonEmptySlots = slots
        .map((branches) => branches.flat())
        .filter((buttons) => buttons.length > 0);
      if (nonEmptySlots.length >= 2) {
        reportMismatchedGroup(nonEmptySlots.flat());
      }
    };

    /** Collects the mutually exclusive branches of buttons a single child node renders. */
    const collectBranches = (
      node: Node | null | undefined
    ): ButtonEntry[][] => {
      const inner = unwrap(node);
      if (inner === undefined) {
        return [];
      }
      const fromChildren = (children: readonly Node[]): ButtonEntry[][] => {
        const slots = children
          .map(collectBranches)
          .filter((branches) => branches.length > 0);
        const [only] = slots;
        if (slots.length === 0) {
          return [];
        }
        if (slots.length === 1 && only !== undefined) {
          return only;
        }
        reportSiblingButtons(slots);
        return [slots.flat().flat()];
      };
      switch (inner.type) {
        case "JSXExpressionContainer": {
          return collectBranches(inner.expression);
        }
        case "ConditionalExpression": {
          return [
            ...collectBranches(inner.consequent),
            ...collectBranches(inner.alternate),
          ];
        }
        case "LogicalExpression": {
          if (inner.operator === "&&") {
            return collectBranches(inner.right);
          }
          return [
            ...collectBranches(inner.left),
            ...collectBranches(inner.right),
          ];
        }
        case "JSXFragment": {
          return fromChildren(inner.children ?? []);
        }
        case "JSXElement": {
          const tagName = tagNameOf(inner);
          if (tagName === undefined || tagName.endsWith("Content")) {
            return [];
          }
          const opening = inner.openingElement;
          if (isButtonTag(tagName, opening)) {
            const button = resolveButton(inner);
            return button === undefined ? [] : [[button]];
          }
          if (isTransparentWrapper(tagName, opening)) {
            return fromChildren(inner.children ?? []);
          }
          return [];
        }
        default: {
          return [];
        }
      }
    };

    /** Check 2: sibling buttons in a container. */
    const checkContainer = (children: readonly Node[]): void => {
      const slots = children
        .map(collectBranches)
        .filter((branches) => branches.length > 0);
      if (slots.length > 0) {
        reportSiblingButtons(slots);
      }
    };

    return {
      Program: (node: Node): void => {
        orientations = collectStylexOrientations(node, context.filename);
        reported.clear();
      },
      JSXElement: (node: Node): void => {
        const tagName = tagNameOf(node);
        if (tagName === undefined) {
          return;
        }
        if (LAYER_FOOTERS.has(tagName)) {
          checkLayerFooter(node, tagName);
          return;
        }
        if (tagName === "Fragment") {
          if (isTopLevelFragment(node)) {
            checkContainer(node.children ?? []);
          }
          return;
        }
        const opening = node.openingElement;
        if (
          isButtonTag(tagName, opening) ||
          isTransparentWrapper(tagName, opening)
        ) {
          return;
        }
        if (
          !HORIZONTAL_CONTAINERS.has(tagName) &&
          isVerticalContainer(opening, orientations)
        ) {
          return;
        }
        checkContainer(node.children ?? []);
      },
      JSXFragment: (node: Node): void => {
        if (!isTopLevelFragment(node)) {
          return;
        }
        checkContainer(node.children ?? []);
      },
    };
  },
};
