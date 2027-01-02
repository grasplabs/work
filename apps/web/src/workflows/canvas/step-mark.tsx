import type { DiagramTask } from "@grasp-os/shared/workflow-diagrams";
import {
  BellIcon,
  BrainIcon,
  CircleCheckIcon,
  ClockIcon,
  FileIcon,
  RepeatIcon,
  ShieldAlertIcon,
  SplitIcon,
  WandSparklesIcon,
  ZapIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { size } from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import {
  CalculatorIcon,
  CancelCircleIcon,
  UserCheck01Icon,
} from "@hugeicons/core-free-icons";
import * as stylex from "@stylexjs/stylex";

import { SoulIcon } from "../../souls/soul-icon.ts";
import { corners } from "../corners.stylex.ts";
import { StepMark } from "./step-app.tsx";
import type { StepApp } from "./step-app.tsx";
import { stepTones } from "./step-tones.styles.ts";

// The mark of a kind of step, on a small tile in the colour of the group it
// is added from: the same in that list, on the canvas's cards, at the head
// of its panel and in a test.

const styles = stylex.create({
  // With a plain round corner wherever it stands, as everything on the
  // canvas has: a field's, as it stands 16px inside a panel's corner and
  // 8px inside a card's.
  mark: {
    [iconVars.size]: "18px",
    [iconVars.stroke]: size.iconStroke,
    display: "grid",
    placeItems: "center",
    flexShrink: 0,
    width: size.controlXs,
    height: size.controlXs,
    borderRadius: corners.field,
    cornerShape: "round",
  },
});

/** What a step's mark is drawn in (step-tones.styles.ts). */
export type StepTone = keyof typeof stepTones;

/** The groups of steps the list adds from: what is done in an app, the workflow's own work, and what chooses its way. */
export type StepGroup = Extract<StepTone, "apps" | "work" | "next">;

/** Each kind of step's icon, and the group it is added from, which gives it its tone. */
const kinds = {
  call: { icon: ZapIcon, group: "apps" },
  generate: { icon: WandSparklesIcon, group: "work" },
  decide: { icon: UserCheck01Icon, group: "work" },
  recall: { icon: BrainIcon, group: "work" },
  value: { icon: CalculatorIcon, group: "work" },
  files: { icon: FileIcon, group: "work" },
  teammate: { icon: SoulIcon, group: "work" },
  if: { icon: SplitIcon, group: "next" },
  forEach: { icon: RepeatIcon, group: "next" },
  repeat: { icon: RepeatIcon, group: "next" },
  try: { icon: ShieldAlertIcon, group: "next" },
  wait: { icon: ClockIcon, group: "next" },
  waitForEvent: { icon: BellIcon, group: "next" },
  end: { icon: CircleCheckIcon, group: "next" },
  raise: { icon: CancelCircleIcon, group: "next" },
} satisfies Record<string, { icon: IconData; group: StepGroup }>;

const isKind = (kind: string): kind is keyof typeof kinds =>
  Object.hasOwn(kinds, kind);

/** A step as its diagram has it, or a kind the list adds. */
type Marked = string | Pick<DiagramTask, "kind" | "builtin">;

/** What a call to Grasp's own is added as. */
const builtins = {
  brain: "recall",
  files: "files",
  teammate: "teammate",
} as const satisfies Record<
  NonNullable<DiagramTask["builtin"]>,
  keyof typeof kinds
>;

/** What `step` is added as: a call to the Brain, the run's files or a Soul is a kind of its own. */
const addedAs = (step: Marked) => {
  if (typeof step !== "string" && step.builtin !== undefined) {
    return kinds[builtins[step.builtin]];
  }
  const kind = typeof step === "string" ? step : step.kind;
  return kinds[isKind(kind) ? kind : "call"];
};

/** The group of the list a step is added from. */
export const groupOf = (step: Marked): StepGroup => addedAs(step).group;

/** A step's own icon, on its card and its panel. */
export const kindIconOf = (step: Marked): IconData => addedAs(step).icon;

/** The tone of a step: its group's, but `logo` where it shows its app's, and `skipped` where a test's run skipped it. */
export const toneOf = (
  step: Marked,
  app?: StepApp,
  skipped = false
): StepTone => {
  if (skipped) {
    return "skipped";
  }
  return app?.logo === undefined ? groupOf(step) : "logo";
};

/**
 * A row's mark in its group's tone: the logo of the app it acts
 * in, else its kind's icon; what such a step does under the pointer.
 */
export const Mark = ({
  icon,
  hint,
  app,
  tone,
}: {
  icon: IconData;
  hint?: string;
  app?: StepApp;
  tone: StepTone;
}) => (
  // What such a step does shows under the pointer as the browser's own
  // hint; a screen reader hears it with the step (its description). The
  // mark itself is for the eye: no control, no name in the step's name.
  // The app's name is in the quiet line.
  <span
    aria-hidden="true"
    title={hint}
    {...stylex.props(styles.mark, stepTones[tone])}
  >
    <StepMark app={app} icon={icon} />
  </span>
);
