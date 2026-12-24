import nodePath from "node:path";

import { RuleTester } from "oxlint/plugins-dev";
import { describe, it } from "vite-plus/test";

import grasp from "./grasp-plugin.ts";

// grasp/consistent-button-sizes as oxlint runs it, over layer footers and
// sibling button rows: what it refuses and what it lets through.

// Its cases as Vitest's own: RuleTester takes them through its static
// `describe` and `it`.
Object.assign(RuleTester, { describe, it });

const tester = new RuleTester({
  languageOptions: { parserOptions: { ecmaFeatures: { jsx: true } } },
});

/**
 * Whether `value` is a rule as RuleTester takes it. The plugin is written
 * to oxlint's rule API, but its own types name only the parts of a node and
 * a context it reads, so they don't line up with oxlint's.
 */
const isRule = (value: unknown): value is Parameters<RuleTester["run"]>[1] =>
  typeof value === "object" && value !== null && "create" in value;

const rule = grasp.rules["consistent-button-sizes"];
if (!isRule(rule)) {
  throw new Error("grasp/consistent-button-sizes isn't a rule");
}

const fixtureFile = nodePath.join(
  import.meta.dirname,
  "../testdata/consistent-button-sizes/view.tsx"
);

const ok = (name: string, code: string, filename = "view.tsx") => ({
  name,
  code,
  filename,
});

const bad = (
  name: string,
  code: string,
  errors: { messageId: string; data?: Record<string, string> }[],
  filename = "view.tsx"
) => ({
  name,
  code,
  filename,
  errors,
});

tester.run("grasp/consistent-button-sizes", rule, {
  valid: [
    ok(
      "matching layer footer buttons (unsized Button beside DialogClose)",
      "const View = () => (<DialogFooter><DialogClose>Cancel</DialogClose><Button>Send request</Button></DialogFooter>);"
    ),
    ok(
      "matching layer footer buttons with explicit sm and icon-sm",
      'const View = () => (<DialogFooter><DialogClose size="sm">Cancel</DialogClose><Button size="sm">Save</Button><Button size="icon-sm" aria-label="More" /></DialogFooter>);'
    ),
    ok(
      "explicit size='sm' inside a span in SheetFooter",
      'const View = () => (<SheetFooter><span><Button size="sm">Open workflow</Button></span></SheetFooter>);'
    ),
    ok(
      "explicit size='sm' inside custom wrapper and DialogClose asChild in DialogFooter",
      'const View = () => (<DialogFooter><Why><DialogClose asChild><Button size="sm">Cancel</Button></DialogClose></Why><Why><Button size="sm">Save</Button></Why></DialogFooter>);'
    ),
    ok(
      "unsized Button directly through transparent wrappers in DialogFooter",
      "const View = () => (<DialogFooter><DialogClose asChild><Button variant='outline'>Cancel</Button></DialogClose><Tooltip><TooltipTrigger asChild><Button>Save</Button></TooltipTrigger><TooltipContent><Button size='lg'>Inside popup</Button></TooltipContent></Tooltip></DialogFooter>);"
    ),
    ok(
      "unsized Button through Collapsible asChild in DialogFooter",
      "const View = () => (<DialogFooter><Collapsible asChild><Button>Save</Button></Collapsible></DialogFooter>);"
    ),
    ok(
      "non-asChild Collapsible renders its own div so inner button is not a direct sibling of outer buttons",
      'const View = () => (<div><Collapsible><CollapsibleTrigger asChild><Button size="sm">Toggle</Button></CollapsibleTrigger><CollapsibleContent>Body</CollapsibleContent></Collapsible><Button size="lg">Save</Button></div>);'
    ),
    ok(
      "matching sm and icon-sm siblings including DropdownMenuMore and CopyButton",
      'const View = () => (<div><Button size="sm">Share</Button><Button size="icon-sm" aria-label="Pin" /><DropdownMenuMore items={[]} /><CopyButton value="x" /></div>);'
    ),
    ok(
      "icon-only CopyButton with non-icon size falls back to icon-sm",
      'const View = () => (<div><Button size="sm">Share</Button><CopyButton value="x" size="default" /></div>);'
    ),
    ok(
      "icon-only CopyButton with non-icon size inside DialogFooter falls back to icon-sm",
      'const View = () => (<DialogFooter><CopyButton value="x" size="default" /><DialogClose>Close</DialogClose></DialogFooter>);'
    ),
    ok(
      "CopyButton with text children and icon size falls back to sm",
      'const View = () => (<div><Button size="sm">Share</Button><CopyButton value="x" size="icon-xs">Copy link</CopyButton></div>);'
    ),
    ok(
      "matching default tier siblings (unsized Button, size='default', size='icon')",
      'const View = () => (<div><Button>Save</Button><Button size="default">Preview</Button><Button size="icon" aria-label="Help" /></div>);'
    ),
    ok(
      "mutually exclusive ternary branches with different sizes",
      'const View = ({ editing }: { editing: boolean }) => (<div>{editing ? <Button>Save</Button> : <Button size="sm">Edit</Button>}</div>);'
    ),
    ok(
      "mutually exclusive ternary where each arm is internally consistent",
      'const View = ({ compact }: { compact: boolean }) => (<div>{compact ? <><Button size="sm">A</Button><Button size="icon-sm" aria-label="B" /></> : <Button size="lg">Continue</Button>}</div>);'
    ),
    ok(
      "vertical flex column stack (lg CTA above sm ghost Back)",
      'const styles = stylex.create({ col: { display: "flex", flexDirection: "column" } });\nconst View = () => (<div {...stylex.props(styles.col)}><Button size="lg">Continue</Button><Button size="sm" variant="ghost">Back</Button></div>);'
    ),
    ok(
      "vertical single-column grid stack",
      'const styles = stylex.create({ stack: { display: "grid", gap: "8px" } });\nconst View = () => (<div {...stylex.props(styles.stack)}><Button size="lg">Continue</Button><Button size="sm" variant="ghost">Back</Button></div>);'
    ),
    ok(
      "vertical flex column imported from a relative styles module",
      'import { cardStyles } from "./card-styles.ts";\nconst View = () => (<div {...stylex.props(cardStyles.column)}><Button size="lg">Continue</Button><Button size="sm" variant="ghost">Back</Button></div>);',
      fixtureFile
    ),
    ok(
      "vertical single-column grid imported from a cached relative styles module",
      'import { cardStyles } from "./card-styles.ts";\nconst View = () => (<div {...stylex.props(cardStyles.singleGrid)}><Button size="lg">Continue</Button><Button size="sm" variant="ghost">Back</Button></div>);',
      fixtureFile
    ),
    ok(
      "vertical flex column imported by the JavaScript extension of its file",
      'import { cardStyles } from "./card-styles.js";\nconst View = () => (<div {...stylex.props(cardStyles.column)}><Button size="lg">Continue</Button><Button size="sm" variant="ghost">Back</Button></div>);',
      fixtureFile
    ),
    ok(
      "borderless variant='link' button beside a boxed size='lg' button",
      'const View = () => (<div><Button size="lg">Continue</Button><Button size="sm" variant="link">Skip</Button></div>);'
    ),
    ok(
      "dynamic size expression skipped",
      'const View = ({ size }: { size: "sm" | "lg" }) => (<div><Button size={size}>A</Button><Button size="sm">B</Button></div>);'
    ),
    ok(
      "button inside TooltipContent does not clash with trigger siblings",
      'const View = () => (<div><Tooltip><TooltipTrigger asChild><Button size="sm">Edit</Button></TooltipTrigger><TooltipContent><Button size="xs">Learn more</Button></TooltipContent></Tooltip><Button size="sm">Delete</Button></div>);'
    ),
  ],
  invalid: [
    bad(
      "Button size='default' beside DialogClose in DialogFooter",
      'const View = () => (<DialogFooter><DialogClose>Cancel</DialogClose><Button size="default">Send request</Button></DialogFooter>);',
      [
        {
          messageId: "footerSize",
          data: {
            footer: "DialogFooter",
            component: "Button",
            size: "default",
          },
        },
      ]
    ),
    bad(
      "DialogClose asChild wrapping Button size='default' in DialogFooter",
      'const View = () => (<DialogFooter><DialogClose asChild><Button size="default">Cancel</Button></DialogClose></DialogFooter>);',
      [
        {
          messageId: "footerSize",
          data: {
            footer: "DialogFooter",
            component: "Button",
            size: "default",
          },
        },
      ]
    ),
    bad(
      "AlertDialogAction size='default' in AlertDialogFooter",
      'const View = () => (<AlertDialogFooter><AlertDialogCancel /><AlertDialogAction size="default">Delete</AlertDialogAction></AlertDialogFooter>);',
      [
        {
          messageId: "footerSize",
          data: {
            footer: "AlertDialogFooter",
            component: "AlertDialogAction",
            size: "default",
          },
        },
      ]
    ),
    bad(
      "SheetClose size='lg' in SheetFooter",
      'const View = () => (<SheetFooter><SheetClose size="lg">Close</SheetClose></SheetFooter>);',
      [
        {
          messageId: "footerSize",
          data: {
            footer: "SheetFooter",
            component: "SheetClose",
            size: "lg",
          },
        },
      ]
    ),
    bad(
      "Button size='xs' in DrawerFooter",
      'const View = () => (<DrawerFooter><DrawerClose>Cancel</DrawerClose><Button size="xs">Done</Button></DrawerFooter>);',
      [
        {
          messageId: "footerSize",
          data: {
            footer: "DrawerFooter",
            component: "Button",
            size: "xs",
          },
        },
      ]
    ),
    bad(
      "DropdownMenuMore size='icon-xs' in DialogFooter",
      'const View = () => (<DialogFooter><DropdownMenuMore items={[]} size="icon-xs" /><DialogClose>Close</DialogClose></DialogFooter>);',
      [
        {
          messageId: "footerSize",
          data: {
            footer: "DialogFooter",
            component: "DropdownMenuMore",
            size: "icon-xs",
          },
        },
      ]
    ),
    bad(
      "CopyButton with text children and size='default' in DialogFooter",
      'const View = () => (<DialogFooter><CopyButton value="x" size="default">Copy link</CopyButton><DialogClose>Close</DialogClose></DialogFooter>);',
      [
        {
          messageId: "footerSize",
          data: {
            footer: "DialogFooter",
            component: "CopyButton",
            size: "default",
          },
        },
      ]
    ),
    bad(
      "unsized Button wrapped in div inside DialogFooter",
      "const View = () => (<DialogFooter><DialogClose>Cancel</DialogClose><div><Button>Save</Button></div></DialogFooter>);",
      [
        {
          messageId: "wrappedFooterButton",
          data: {
            component: "Button",
            wrapper: "div",
            footer: "DialogFooter",
          },
        },
      ]
    ),
    bad(
      "unsized HoldButton wrapped in span inside SheetFooter",
      "const View = () => (<SheetFooter><span><HoldButton>Delete</HoldButton></span></SheetFooter>);",
      [
        {
          messageId: "wrappedFooterButton",
          data: {
            component: "HoldButton",
            wrapper: "span",
            footer: "SheetFooter",
          },
        },
      ]
    ),
    bad(
      "unsized Button wrapped in form inside DialogFooter",
      "const View = () => (<DialogFooter><form><Button type='submit'>Submit</Button></form></DialogFooter>);",
      [
        {
          messageId: "wrappedFooterButton",
          data: {
            component: "Button",
            wrapper: "form",
            footer: "DialogFooter",
          },
        },
      ]
    ),
    bad(
      "unsized Button wrapped in ButtonGroup inside DialogFooter",
      "const View = () => (<DialogFooter><ButtonGroup><Button>Save</Button></ButtonGroup></DialogFooter>);",
      [
        {
          messageId: "wrappedFooterButton",
          data: {
            component: "Button",
            wrapper: "ButtonGroup",
            footer: "DialogFooter",
          },
        },
      ]
    ),
    bad(
      "unsized Button wrapped in non-asChild Collapsible inside DialogFooter",
      "const View = () => (<DialogFooter><Collapsible><CollapsibleTrigger asChild><Button>Save</Button></CollapsibleTrigger></Collapsible></DialogFooter>);",
      [
        {
          messageId: "wrappedFooterButton",
          data: {
            component: "Button",
            wrapper: "Collapsible",
            footer: "DialogFooter",
          },
        },
      ]
    ),
    bad(
      "DropdownMenuMore size='icon-xs' beside Button size='sm' in a top-level fragment",
      'const NoteActions = () => (<><Button size="sm">Share</Button><DropdownMenuMore items={[]} size="icon-xs" /></>);',
      [
        {
          messageId: "siblingMismatch",
          data: {
            component: "DropdownMenuMore",
            tier: "xs",
            size: 'size="icon-xs"',
            otherTier: "sm",
          },
        },
      ]
    ),
    bad(
      "mismatch in top-level Fragment element form",
      'const View = () => (<Fragment><Button size="sm">A</Button><Button size="lg">B</Button></Fragment>);',
      [
        {
          messageId: "siblingMismatch",
          data: {
            component: "Button",
            tier: "lg",
            size: 'size="lg"',
            otherTier: "sm",
          },
        },
      ]
    ),
    bad(
      "mismatch in top-level React.Fragment element form",
      'const View = () => (<React.Fragment><Button size="sm">A</Button><Button size="lg">B</Button></React.Fragment>);',
      [
        {
          messageId: "siblingMismatch",
          data: {
            component: "Button",
            tier: "lg",
            size: 'size="lg"',
            otherTier: "sm",
          },
        },
      ]
    ),
    bad(
      "Button size='sm' beside Button size='lg' in a horizontal container",
      'const View = () => (<CardFooter><Button size="sm">Cancel</Button><Button size="lg">Publish</Button></CardFooter>);',
      [
        {
          messageId: "siblingMismatch",
          data: {
            component: "Button",
            tier: "lg",
            size: 'size="lg"',
            otherTier: "sm",
          },
        },
      ]
    ),
    bad(
      "HORIZONTAL_CONTAINERS component beats a vertical style",
      'const styles = stylex.create({ col: { display: "flex", flexDirection: "column" } });\nconst View = () => (<CardFooter style={styles.col}><Button size="sm">Cancel</Button><Button size="lg">Publish</Button></CardFooter>);',
      [
        {
          messageId: "siblingMismatch",
          data: {
            component: "Button",
            tier: "lg",
            size: 'size="lg"',
            otherTier: "sm",
          },
        },
      ]
    ),
    bad(
      "vertical stack with conditional horizontal style override is enforced",
      'const styles = stylex.create({ col: { display: "flex", flexDirection: "column" }, row: { display: "flex", flexDirection: "row" } });\nconst View = ({ wide }: { wide: boolean }) => (<div {...stylex.props(styles.col, wide && styles.row)}><Button size="sm">A</Button><Button size="lg">B</Button></div>);',
      [
        {
          messageId: "siblingMismatch",
          data: {
            component: "Button",
            tier: "lg",
            size: 'size="lg"',
            otherTier: "sm",
          },
        },
      ]
    ),
    bad(
      "unsized Button (default) beside CopyButton (sm) in ItemActions",
      'const View = () => (<ItemActions><Button>Open</Button><CopyButton value="x" /></ItemActions>);',
      [
        {
          messageId: "siblingMismatch",
          data: {
            component: "CopyButton",
            tier: "sm",
            size: 'default "sm"',
            otherTier: "default",
          },
        },
      ]
    ),
    bad(
      "CopyButton with text children and size='default' beside Button size='sm'",
      'const View = () => (<div><Button size="sm">Share</Button><CopyButton value="x" size="default">Copy link</CopyButton></div>);',
      [
        {
          messageId: "siblingMismatch",
          data: {
            component: "CopyButton",
            tier: "default",
            size: 'size="default"',
            otherTier: "sm",
          },
        },
      ]
    ),
    bad(
      "icon-only CopyButton with size='icon-xs' beside Button size='sm'",
      'const View = () => (<div><Button size="sm">Share</Button><CopyButton value="x" size="icon-xs" /></div>);',
      [
        {
          messageId: "siblingMismatch",
          data: {
            component: "CopyButton",
            tier: "xs",
            size: 'size="icon-xs"',
            otherTier: "sm",
          },
        },
      ]
    ),
    bad(
      "unconditional sibling beside mismatched ternary branch",
      'const View = ({ big }: { big: boolean }) => (<div><Button size="sm">Cancel</Button>{big ? <Button size="lg">Save</Button> : <Button size="sm">Save</Button>}</div>);',
      [
        {
          messageId: "siblingMismatch",
          data: {
            component: "Button",
            tier: "lg",
            size: 'size="lg"',
            otherTier: "sm",
          },
        },
      ]
    ),
    bad(
      "two logical-AND siblings with different tiers",
      'const View = ({ a, b }: { a: boolean; b: boolean }) => (<div>{a && <Button size="sm">A</Button>}{b && <Button size="lg">B</Button>}</div>);',
      [
        {
          messageId: "siblingMismatch",
          data: {
            component: "Button",
            tier: "lg",
            size: 'size="lg"',
            otherTier: "sm",
          },
        },
      ]
    ),
    bad(
      "multi-column grid container is enforced",
      'const styles = stylex.create({ twoCol: { display: "grid", gridTemplateColumns: "1fr 1fr" } });\nconst View = () => (<div {...stylex.props(styles.twoCol)}><Button size="sm">A</Button><Button size="lg">B</Button></div>);',
      [
        {
          messageId: "siblingMismatch",
          data: {
            component: "Button",
            tier: "lg",
            size: 'size="lg"',
            otherTier: "sm",
          },
        },
      ]
    ),
    bad(
      "multi-column grid imported from a relative styles module is enforced",
      'import { cardStyles } from "./card-styles.ts";\nconst View = () => (<div {...stylex.props(cardStyles.twoColumnGrid)}><Button size="sm">A</Button><Button size="lg">B</Button></div>);',
      [
        {
          messageId: "siblingMismatch",
          data: {
            component: "Button",
            tier: "lg",
            size: 'size="lg"',
            otherTier: "sm",
          },
        },
      ],
      fixtureFile
    ),
    bad(
      "missing relative styles module does not crash and still checks siblings",
      'import { missingStyles } from "./missing-styles.ts";\nconst View = () => (<div {...stylex.props(missingStyles.col)}><Button size="sm">A</Button><Button size="lg">B</Button></div>);',
      [
        {
          messageId: "siblingMismatch",
          data: {
            component: "Button",
            tier: "lg",
            size: 'size="lg"',
            otherTier: "sm",
          },
        },
      ],
      fixtureFile
    ),
    bad(
      "mismatch through transparent Tooltip wrapper",
      'const View = () => (<div><Tooltip><TooltipTrigger asChild><Button size="sm">Edit</Button></TooltipTrigger><TooltipContent>Tip</TooltipContent></Tooltip><Button size="lg">Delete</Button></div>);',
      [
        {
          messageId: "siblingMismatch",
          data: {
            component: "Button",
            tier: "lg",
            size: 'size="lg"',
            otherTier: "sm",
          },
        },
      ]
    ),
    bad(
      "mismatch through transparent Collapsible asChild wrapper",
      'const View = () => (<div><Collapsible asChild><Button size="sm">Toggle</Button></Collapsible><Button size="lg">Save</Button></div>);',
      [
        {
          messageId: "siblingMismatch",
          data: {
            component: "Button",
            tier: "lg",
            size: 'size="lg"',
            otherTier: "sm",
          },
        },
      ]
    ),
  ],
});
