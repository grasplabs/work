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
import { DropdownMenuMore } from "@grasp-os/ui/components/dropdown-menu";
import type { DropdownMenuMoreItem } from "@grasp-os/ui/components/dropdown-menu";
import { InlineEdit } from "@grasp-os/ui/components/inline-edit";
import { SidePanel } from "@grasp-os/ui/components/side-panel";
import { Text } from "@grasp-os/ui/components/text";
import { useScrollEdges } from "@grasp-os/ui/hooks/use-scroll-edges";
import { Icon, XIcon } from "@grasp-os/ui/lib/icons";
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
import { useRef, useState } from "react";
import type { ReactNode } from "react";

import type { StepApp } from "./canvas/step-app.tsx";
import { Mark, kindIconOf, toneOf } from "./canvas/step-mark.tsx";
import type { StepTone } from "./canvas/step-mark.tsx";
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
  // room between them, so the two run round one middle.
  frame: {
    "--damsko-radius-xl": radius["2xl"],
    "--damsko-side-panel-pad": space["3"],
    "--damsko-side-panel-gap": space["4"],
    height: "auto",
    maxHeight: "100%",
  },
  // What scrolls, with room inside its edges for a ring round what has focus.
  // More under its end fades out there (`useScrollEdges`), as no scrollbar shows:
  // not where a form's buttons stay there, which part themselves from it.
  body: {
    "--damsko-radius-xl": `calc(${radius["2xl"]} - ${space["3"]})`,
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
  top: {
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
    minHeight: size.avatarSm,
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
  title: {
    margin: 0,
    minWidth: 0,
    fontSize: font.textBase,
    lineHeight: font.textBaseTightLine,
    fontWeight: font.weightMedium,
    overflowWrap: "anywhere",
  },
  // The hover of a row that opens, round as its buttons are.
  rowTrigger: { "--damsko-radius-lg": radius.full, minWidth: 0 },
  shape: {
    display: "flex",
    flexDirection: "column",
    margin: 0,
    paddingInline: space["3"],
    paddingBlock: space["1"],
    borderWidth: size.hairline,
    borderStyle: "solid",
    borderColor: colors.border,
    borderRadius: radius.md,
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
  rowBody: {
    display: "flex",
    flexDirection: "column",
    gap: space["4"],
    paddingBlockStart: space["2"],
    paddingBlockEnd: space["3"],
  },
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
    forEach: t({ message: "Loop", context: "a workflow step that repeats" }),
    wait: t({ message: "Wait", context: "a workflow step" }),
    waitForEvent: t({ message: "Wait", context: "a workflow step" }),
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
  /** What its menu offers: none for a panel that is only read. */
  actions?: readonly DropdownMenuMoreItem[];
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
        {actions === undefined ? null : (
          <DropdownMenuMore
            aria-label={t`More actions`}
            items={actions}
            size="icon-xs"
          />
        )}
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

/** How long a row is followed as it opens: past its opening, which is over within it. */
const OPENING_MS = 300;

/**
 * Keeps all of `row` in view in its panel as it opens, its name first where
 * it has more than the panel shows. Only the panel's own body scrolls, never
 * the canvas or the page, only as far as it takes and only as either changes
 * its size.
 */
const followOpening = (row: HTMLElement): void => {
  const scroller = row.closest('[data-slot="panel-body"]');
  if (scroller === null) {
    return;
  }
  const sizes = new ResizeObserver(() => {
    const { top, bottom } = row.getBoundingClientRect();
    const box = scroller.getBoundingClientRect();
    const by = Math.min(bottom - box.bottom, top - box.top);
    if (by > 0) {
      scroller.scrollTop += by;
    }
  });
  sizes.observe(row);
  sizes.observe(scroller);
  setTimeout(() => {
    sizes.disconnect();
  }, OPENING_MS);
};

/**
 * A row of a panel that opens: its name, and what is set in it at its end.
 * Closed as the panel opens, unless it waits for its builder (`opens`) or
 * holds what doesn't read (`flagged`), which it then shows. It opens too as
 * one more of its fields is to be seen (`shows`): asked for as its text, or
 * changed by someone else while it was typed in. Opened by a press, what it
 * holds comes into view; opened any other way, nothing moves.
 */
export const PanelRow = ({
  label,
  summary,
  opens = false,
  flagged = false,
  shows = 0,
  children,
}: {
  label: string;
  summary: string;
  opens?: boolean;
  flagged?: boolean;
  shows?: number;
  children: ReactNode;
}) => {
  const row = useRef<HTMLDivElement>(null);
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
          if (next && row.current !== null) {
            followOpening(row.current);
          }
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
            <div {...stylex.props(styles.rowBody)}>{children}</div>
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
