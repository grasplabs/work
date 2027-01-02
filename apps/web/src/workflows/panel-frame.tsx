import type { DiagramTask } from "@grasp-os/shared/workflow-diagrams";
import type { WorkflowDraft } from "@grasp-os/shared/workflow-resources";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@grasp-os/ui/components/alert";
import { Button } from "@grasp-os/ui/components/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@grasp-os/ui/components/collapsible";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@grasp-os/ui/components/dropdown-menu";
import type { DropdownMenuMoreItem } from "@grasp-os/ui/components/dropdown-menu";
import { InlineEdit } from "@grasp-os/ui/components/inline-edit";
import { SidePanel } from "@grasp-os/ui/components/side-panel";
import { Text } from "@grasp-os/ui/components/text";
import { useScrollEdges } from "@grasp-os/ui/hooks/use-scroll-edges";
import { EllipsisIcon, Icon, XIcon } from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { scrollbarHidden } from "@grasp-os/ui/lib/styles";
import {
  colors,
  font,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

import type { StepApp } from "./canvas/step-app.tsx";
import { Mark, kindIconOf, toneOf } from "./canvas/step-mark.tsx";
import type { StepTone } from "./canvas/step-mark.tsx";
import { corners } from "./corners.stylex.ts";
import { followOpening } from "./follow-opening.ts";
import { panelStyles } from "./panel.styles.ts";
import { ownKind } from "./step-fields.tsx";

// The panels of the canvas, for a workflow's builders: a step's, what
// starts it, and its End. Every one is built the same, no larger than what
// it holds:
//
// 1. Its head, one block as its card has it: its mark on a tile of its
//    kind's tone, its title, renamed where it stands, and its kind under
//    it (what it does in an app, by both names); its actions and Close at
//    the end.
// 2. The one or two fields a person decides it by (step-fields.tsx): what
//    the AI is told, who is asked and what, a branch's rules.
// 3. Rows that open, a line each, for the rest of what defines it (what the
//    AI reads and answers) and then More options: when it runs, its limits.
//    Closed, each says at its end what is set there; one that waits for its
//    builder starts open, and one that holds a field that doesn't read opens
//    by itself, so a problem never hides.
//
// Each change saves by itself, as its field is left, on Enter, as a choice
// is made or as the panel closes; one that didn't go through stays typed
// and says so (autosave.tsx). A value keeps its form: words stay words, an expression an expression, JSON JSON.

/** How far the end of a panel's body fades while there is more under it. */
const BODY_FADE = space["8"];

/** A trigger's form in it, whose buttons stay at its foot (trigger-add.tsx). */
const HAS_FOOT = ":has([data-slot='trigger-foot'])";

const styles = stylex.create({
  // No taller than what it holds, and scrolling past the room it has. Its
  // corner is a block's on the canvas; what stands in it takes that less the
  // room between them (`corners`), so the two run round one middle.
  frame: {
    "--damsko-radius-xl": corners.panel,
    // On a touch screen every field and default-size button in it a
    // finger's 44px, its words in the middle: one rhythm, a one-line
    // Textarea's, never 36px boxes beside 44px ones.
    "--damsko-control-default": {
      default: null,
      [media.pointerCoarse]: size.tapTarget,
    },
    // Its edges never nearer what it holds than its fields are to each other.
    "--damsko-side-panel-pad": space["4"],
    "--damsko-side-panel-gap": space["4"],
    height: "auto",
    maxHeight: "100%",
  },
  // What scrolls, with room inside its edges for a ring round what has focus.
  // More under its end fades out there (`useScrollEdges`), as no scrollbar shows:
  // not where a form's buttons stay there, which part themselves from it.
  body: {
    "--damsko-radius-xl": corners.field,
    minWidth: 0,
    flexShrink: 1,
    minHeight: 0,
    overflowX: "hidden",
    overflowY: "auto",
    scrollPaddingBlockStart: space["2"],
    scrollPaddingBlockEnd: {
      default: BODY_FADE,
      // Clear of the buttons and the room round them.
      [HAS_FOOT]: `calc(${size.controlDefault} + ${space["10"]})`,
    },
    maskImage: {
      default: null,
      ":is([data-under-end])": {
        default: `linear-gradient(to bottom, black calc(100% - ${BODY_FADE}), transparent)`,
        [media.forcedColors]: "none",
      },
      [HAS_FOOT]: "none",
    },
  },
  content: {
    display: "grid",
    gap: space.sidePanelGap,
    minWidth: 0,
    alignContent: "start",
    paddingBlockStart: space["2"],
    paddingBlockEnd: space.sidePanelPad,
    paddingInline: space.sidePanelPad,
  },
  // Its head over what scrolls, never in it: a field that takes focus is
  // brought into the room under it, and nothing passes behind it. A line
  // parts the two once something has scrolled up to it, as at a form's foot.
  parts: {
    display: "flex",
    flexDirection: "column",
    flexShrink: 1,
    minWidth: 0,
    minHeight: 0,
  },
  // What opens from its head (the actions menu, a tooltip) stands over the
  // panel, not in it: Damsko's own corners (10px round 6px items), not the
  // panel's.
  top: {
    "--damsko-radius-xl": "var(--damsko-radius)",
    flexShrink: 0,
    paddingBlockStart: space.sidePanelPad,
    paddingBlockEnd: space["2"],
    paddingInline: space.sidePanelPad,
    boxShadow: {
      default: null,
      ":has(+ [data-under-start])": `inset 0 calc(-1 * ${size.hairline}) ${colors.border}`,
    },
  },
  head: {
    display: "flex",
    alignItems: "flex-start",
    gap: space["3"],
    minWidth: 0,
  },
  // What it is called over what kind of thing it is, beside its mark.
  called: {
    display: "flex",
    flexDirection: "column",
    justifyContent: "center",
    flexGrow: 1,
    minWidth: 0,
    // As tall as its mark and its close button, so one line sits level with them.
    minHeight: size.controlXs,
  },
  tools: {
    // The 28px faces share the gap so each still has a 32px target.
    "--tap-rest-inline": `calc(-1 * ${space["1"]} / 2)`,
    "--tap-rest-block": `calc(-1 * ${space["1"]} / 2)`,
    "--tap-room-inline": `calc(${space["1"]} / 2)`,
    display: "flex",
    alignItems: "center",
    gap: space["1"],
    flexShrink: 0,
  },
  // The panel's title in the ink of the names of its fields, never fainter.
  // A flex box, so a title renamed where it stands (InlineEdit) sits on its
  // line exactly as one that is only read: no line box round it to grow.
  title: {
    display: "flex",
    margin: 0,
    minWidth: 0,
    fontSize: font.textBase,
    lineHeight: font.textBaseTightLine,
    fontWeight: font.weightMedium,
    color: colors.foreground,
    overflowWrap: "anywhere",
  },
  // The hover and ring of a row that opens, round as the panel is inside
  // its edge (the body's corner), never a pill across the panel.
  rowTrigger: {
    "--damsko-radius-lg": radius.xl,
    minWidth: 0,
    // A finger's 44px on a touch screen, as the fields in it.
    minHeight: {
      default: size.collapsibleTrigger,
      [media.pointerCoarse]: size.tapTarget,
    },
  },
  shape: {
    display: "flex",
    flexDirection: "column",
    margin: 0,
    paddingInline: space["3"],
    paddingBlock: space["1"],
    borderWidth: size.hairline,
    borderStyle: "solid",
    borderColor: colors.border,
    borderRadius: radius.xl,
    cornerShape: radius.shape,
    listStyle: "none",
  },
  shapeRow: {
    display: "flex",
    alignItems: "baseline",
    justifyContent: "space-between",
    gap: space["3"],
    paddingBlock: space["1"],
    minWidth: 0,
  },
  name: { minWidth: 0, overflowWrap: "anywhere" },
  // Set off from what decides the step by a single hairline.
  later: {
    paddingBlockStart: space["2"],
    borderBlockStartWidth: size.hairline,
    borderBlockStartStyle: "solid",
    borderBlockStartColor: colors.border,
  },
  row: { paddingBlock: `calc(${space["1"]} / 2)` },
  // Its trigger: its name at the start, what is set at its end.
  rowHead: {
    display: "flex",
    alignItems: "baseline",
    justifyContent: "space-between",
    gap: space["3"],
    minWidth: 0,
  },
  // Its name whole; what is set gives way.
  rowName: { flexShrink: 0, maxWidth: "70%" },
  rowSummary: { minWidth: 0, flexShrink: 1, marginInlineEnd: space["1"] },
  // What a row holds, set in under its name behind a hairline, so it reads
  // as the row's and not as another row.
  rowBody: {
    display: "flex",
    flexDirection: "column",
    gap: space["4"],
    marginInlineStart: space["1"],
    paddingInlineStart: space["3"],
    paddingBlockStart: space["2"],
    paddingBlockEnd: space["3"],
    borderInlineStartWidth: size.hairline,
    borderInlineStartStyle: "solid",
    borderInlineStartColor: colors.border,
  },
  // The last row's runs to the panel's own foot, which has room enough:
  // only a focus ring's, as what opens clips what stands past it.
  lastBody: { paddingBlockEnd: space["1"] },
});

/** A problem of the draft, as core says it. */
export type Problem = WorkflowDraft["problems"][number];

/** The problems at `pointer` or inside it: what keeps the draft from passing there. */
export const problemsAt = (
  problems: readonly Problem[],
  pointers: readonly string[]
): Problem[] =>
  problems.filter(({ pointer }) =>
    pointers.some((at) => pointer === at || pointer.startsWith(`${at}/`))
  );

/** What keeps it from passing, as core says it (its own words: not translated). */
export const Problems = ({ problems }: { problems: readonly Problem[] }) => {
  const { t } = useLingui();
  if (problems.length === 0) {
    return null;
  }
  return (
    <Alert variant="destructive">
      <AlertTitle>{t`This doesn't pass yet`}</AlertTitle>
      <AlertDescription>
        {problems.map(({ code, pointer, message, remedy }) => (
          <span key={`${code} ${pointer}`}>
            {message} {remedy}
          </span>
        ))}
      </AlertDescription>
    </Alert>
  );
};

/** What kind of thing a panel shows: a step's kind (or its app's name) with its mark, on a tile of its tone. */
export interface PanelKind {
  icon: IconData;
  /** None where its title says as much. */
  label: string | undefined;
  app?: StepApp;
  tone: StepTone;
}

/** A step's kind, as its panel's head names it: the app it acts in, else its kind's word. */
export const useStepKind = (): ((
  task: DiagramTask,
  app: StepApp | undefined
) => PanelKind) => {
  const { t } = useLingui();
  const words: Record<string, string> = {
    call: t({ message: "Do", context: "a workflow step that acts in an app" }),
    generate: t({ message: "Ask AI", context: "a workflow step" }),
    decide: t({ message: "Ask a person", context: "a workflow step" }),
    if: t({
      message: "Branch",
      context: "a workflow step that goes one way or another",
    }),
    repeat: t`Repeat until done`,
    forEach: t({ message: "Loop", context: "a workflow step that repeats" }),
    wait: t({ message: "Wait", context: "a workflow step" }),
    waitForEvent: t({ message: "Wait for event", context: "a workflow step" }),
    try: t({
      message: "Try",
      context: "a workflow step with a way when it fails",
    }),
    raise: t({ message: "Stop", context: "a workflow step that ends it" }),
    end: t({
      message: "Finish",
      context: "a workflow step that ends it successfully",
    }),
    value: t({ message: "Prepare data", context: "a workflow step" }),
  };
  return (task, app) => ({
    icon: kindIconOf(task),
    label:
      app === undefined ? (ownKind(words, task.kind) ?? task.kind) : app.name,
    app,
    tone: toneOf(task, app),
  });
};

/**
 * A panel's menu: its actions in groups, a line between each two (what is
 * done with the step, its formulas, then what deletes it), so an everyday
 * action never stands beside a destructive one.
 */
const ActionsMenu = ({
  groups,
}: {
  groups: readonly (readonly DropdownMenuMoreItem[])[];
}) => {
  const { t } = useLingui();
  const shown = groups.filter((group) => group.length > 0);
  if (shown.length === 0) {
    return null;
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button aria-label={t`More actions`} size="icon-xs" variant="ghost">
          <Icon icon={EllipsisIcon} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {shown.map((group, at) => [
          at === 0 ? null : <DropdownMenuSeparator key={`line ${at}`} />,
          // The items have no id of their own: their place is it.
          ...group.map((item, index) => (
            <DropdownMenuItem
              disabled={item.disabled}
              icon={item.icon}
              key={`${at} ${index}`}
              onSelect={() => {
                item.onSelect?.();
              }}
              variant={item.variant}
            >
              {item.label}
            </DropdownMenuItem>
          )),
        ])}
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

/**
 * A panel's head: its mark, its title over what kind of thing it is,
 * quietly, and its actions (a menu) and Close at the end.
 */
export const PanelHead = ({
  kind,
  title,
  actions,
  extra,
  onClose,
}: {
  kind: PanelKind;
  /** Its title (`PanelTitle`), over its kind; none where it stands under the head. */
  title?: ReactNode;
  /** What its menu offers, in groups: none for a panel that is only read. */
  actions?: readonly (readonly DropdownMenuMoreItem[])[];
  /** Before the actions: a state, as a badge. */
  extra?: ReactNode;
  onClose: () => void;
}) => {
  const { t } = useLingui();
  return (
    <div {...stylex.props(styles.head)}>
      <Mark app={kind.app} icon={kind.icon} tone={kind.tone} />
      <div {...stylex.props(styles.called)}>
        {title}
        {kind.label === undefined ? null : (
          <Text as="span" color="muted" size="sm" truncate>
            {kind.label}
          </Text>
        )}
      </div>
      <span {...stylex.props(styles.tools)}>
        {extra}
        {actions === undefined ? null : <ActionsMenu groups={actions} />}
        <Button
          aria-label={t`Close`}
          onClick={onClose}
          size="icon-xs"
          variant="ghost"
        >
          <Icon icon={XIcon} />
        </Button>
      </span>
    </div>
  );
};

/** A panel's title: renamed where it stands, unless it is only read. */
export const PanelTitle = ({
  title,
  label,
  onRename,
}: {
  title: string;
  /** What the title names, for a screen reader ("Title"). */
  label?: string;
  /** Renames it: rejects when the new name didn't go through. None while it can't be renamed. */
  onRename?: (next: string) => Promise<void>;
}) => (
  <h2 {...stylex.props(styles.title)}>
    {onRename === undefined ? (
      title
    ) : (
      <InlineEdit aria-label={label ?? title} onSubmit={onRename} value={title}>
        {title}
      </InlineEdit>
    )}
  </h2>
);

/**
 * A row of a panel that opens: its name, and what is set in it at its end.
 * Closed as the panel opens, unless it waits for its builder (`opens`) or
 * holds what doesn't read (`flagged`), which it then shows. It opens too as
 * one more of its fields is to be seen (`shows`): asked for as its text, or
 * changed by someone else while it was typed in. Opened by a press, what it
 * holds comes into view; opened any other way, nothing moves. The panel's
 * `last` row runs to its foot.
 */
export const PanelRow = ({
  label,
  summary,
  opens = false,
  flagged = false,
  shows = 0,
  last = false,
  children,
}: {
  label: string;
  summary: string;
  opens?: boolean;
  flagged?: boolean;
  shows?: number;
  last?: boolean;
  children: ReactNode;
}) => {
  const row = useRef<HTMLDivElement>(null);
  // Following it as it opens stops as it closes again, or goes.
  const following = useRef<() => void>(undefined);
  useEffect(
    () => () => {
      following.current?.();
    },
    []
  );
  const [open, setOpen] = useState(opens || shows > 0);
  const [shown, setShown] = useState(shows);
  if (shows !== shown) {
    setShown(shows);
    if (shows > shown) {
      setOpen(true);
    }
  }
  return (
    <div data-slot="panel-row" ref={row} {...stylex.props(styles.row)}>
      <Collapsible
        onOpenChange={(next) => {
          setOpen(next);
          following.current?.();
          following.current =
            next && row.current !== null
              ? followOpening(row.current)
              : undefined;
        }}
        open={open || flagged}
      >
        <CollapsibleTrigger
          style={styles.rowTrigger}
          weight={open || flagged ? "medium" : "normal"}
        >
          <span {...stylex.props(styles.rowHead)}>
            <span {...stylex.props(styles.rowName)}>{label}</span>
            {/* Open, what it holds says it. */}
            {open || flagged ? null : (
              <Text
                as="span"
                color="muted"
                size="sm"
                style={styles.rowSummary}
                truncate
                weight="normal"
              >
                {summary}
              </Text>
            )}
          </span>
        </CollapsibleTrigger>
        <CollapsibleContent asChild>
          <div>
            <div {...stylex.props(styles.rowBody, last && styles.lastBody)}>
              {children}
            </div>
          </div>
        </CollapsibleContent>
      </Collapsible>
    </div>
  );
};

/**
 * A panel of the canvas, every one built alike: its head, what keeps it
 * from passing, what it is decided by, then its rows that open.
 */
export const InspectorFrame = ({
  label,
  head,
  alerts,
  children,
  rows,
}: {
  label: string;
  head: ReactNode;
  alerts?: ReactNode;
  children?: ReactNode;
  rows?: ReactNode;
}) => {
  const edges = useScrollEdges({ axis: "block" });
  return (
    <SidePanel aria-label={label} framed style={styles.frame}>
      <div {...stylex.props(styles.parts)}>
        <div {...stylex.props(styles.top)}>{head}</div>
        <div
          data-slot="panel-body"
          ref={edges}
          {...stylex.props(styles.body, scrollbarHidden)}
        >
          <div {...stylex.props(styles.content)}>
            {alerts}
            {children}
            {rows === undefined ? null : (
              <div {...stylex.props(panelStyles.rows, styles.later)}>
                {rows}
              </div>
            )}
          </div>
        </div>
      </div>
    </SidePanel>
  );
};

/** Names, each with what is said of it at its end, a row each. */
export const NamedRows = ({
  rows,
}: {
  rows: readonly { name: string; says: string }[];
}) => (
  <ul {...stylex.props(styles.shape)}>
    {rows.map(({ name, says }) => (
      <li key={name} {...stylex.props(styles.shapeRow)}>
        <span {...stylex.props(styles.name)}>{name}</span>
        <Text as="span" color="muted" size="sm">
          {says}
        </Text>
      </li>
    ))}
  </ul>
);
