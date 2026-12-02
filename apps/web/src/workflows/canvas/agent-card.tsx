import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import {
  FileIcon,
  Icon,
  ListIcon,
  PlayIcon,
  SlidersHorizontalIcon,
  WrenchIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import {
  colors,
  duration,
  font,
  media,
  radius,
  shadow,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

import { MistralLogo } from "../../connections/brand-logos.ts";
import { AppMark } from "./app-mark.tsx";
import type { App } from "./app-mark.tsx";
import { Orb } from "./orbs.tsx";
import type { OrbHue, OrbId } from "./orbs.tsx";

// The agent card (concept/workflow-canvas only): an AI step or an agent, as
// clean as a card can be. Its orb, its name and what kind of step it is, its
// status at the title row's end; one line of what it does; and its three
// facts (model, sources, fields or tools) spread evenly in a quiet panel at
// its foot. Under the pointer or chosen, that panel shows Test and Set up
// instead, in the same room, so the card never changes height. Two looks:
// Referentie (white, raised) and Inkt (deep ink with a light along its top).
//
// Concentric: the orb and the panel stand the padding (space-5) in from a
// corner of lg + space-5, so their corners (lg) follow the card's.

/** How a step stands now. */
export type State = "active" | "running" | "waiting";

/** An AI step or an agent, as the board draws it. */
export interface AgentSpec {
  id: string;
  kind: "ai" | "agent";
  orb: OrbId;
  hue: OrbHue;
  name: string;
  /** What kind of step it is, in a few words ("AI-stap", "Agent"). */
  subtitle: string;
  purpose: string;
  state: State;
  model: { name: string; app: App };
  sources: number;
  /** Fields an AI step returns, or tools an agent may use. */
  outputs: number;
}

const styles = stylex.create({
  card: {
    position: "relative",
    display: "flex",
    flexDirection: "column",
    gap: space["4"],
    boxSizing: "border-box",
    width: "100%",
    minWidth: 0,
    padding: space["5"],
    color: colors.foreground,
    backgroundColor: colors.card,
    borderRadius: `calc(${radius.lg} + ${space["5"]})`,
    cornerShape: radius.shape,
    boxShadow: `${shadow.md}, inset 0 0 0 ${size.hairline} color-mix(in oklab, ${colors.foreground} 6%, transparent)`,
  },
  ink: {
    // The ink is a dark ground: Damsko's parts on it (the buttons) take their dark look.
    colorScheme: "dark",
    color: colors.brandPaper,
    backgroundColor: colors.brandInk,
    backgroundImage: `radial-gradient(90% 55% at 0% 0%, color-mix(in oklab, ${colors.brandMint} 18%, transparent), transparent 72%)`,
    boxShadow: `inset 0 ${size.hairline} 0 color-mix(in oklab, ${colors.brandPaper} 16%, transparent), 0 0 0 ${size.hairline} color-mix(in oklab, ${colors.brandMint} 24%, transparent), 0 ${space["3"]} ${space["10"]} calc(-1 * ${space["2"]}) color-mix(in oklab, ${colors.brandMint} 26%, transparent), ${shadow.lg}`,
  },
  head: {
    display: "flex",
    alignItems: "flex-start",
    gap: space["3"],
    minWidth: 0,
  },
  words: {
    display: "flex",
    flexDirection: "column",
    minWidth: 0,
    flexGrow: 1,
    // Level with the orb's middle when the name is one line.
    paddingBlockStart: space["1"],
  },
  name: {
    fontSize: font.textLg,
    lineHeight: font.textLgLine,
    fontWeight: font.weightSemibold,
    letterSpacing: font.trackingUiTitle,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  open: {
    appearance: "none",
    padding: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    color: "inherit",
    font: "inherit",
    fontSize: font.textLg,
    lineHeight: font.textLgLine,
    fontWeight: font.weightSemibold,
    letterSpacing: font.trackingUiTitle,
    textAlign: "start",
    cursor: "pointer",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    "::after": { content: '""', position: "absolute", inset: 0, zIndex: 0 },
    ":focus-visible": { outline: "none" },
  },
  subtitle: {
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
  },
  status: { flexShrink: 0, paddingBlockStart: space["1"] },
  purpose: {
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
    textWrap: "pretty",
  },
  mutedInk: {
    color: `color-mix(in oklab, ${colors.brandPaper} 72%, transparent)`,
  },
  // The foot: one room, the facts at rest, the two buttons under the pointer.
  foot: {
    position: "relative",
    zIndex: 1,
    display: "grid",
    height: space["16"],
    borderRadius: radius.lg,
    cornerShape: radius.shape,
    backgroundColor: `color-mix(in oklab, ${colors.foreground} 4%, transparent)`,
  },
  footInk: {
    backgroundColor: `color-mix(in oklab, ${colors.brandPaper} 7%, transparent)`,
  },
  layer: {
    gridArea: "1 / 1",
    display: "grid",
    gridAutoColumns: "minmax(0, 1fr)",
    gridAutoFlow: "column",
    alignItems: "center",
    transitionProperty: "opacity, translate",
    transitionDuration: {
      default: duration.hover,
      [media.reducedMotion]: "0s",
    },
    transitionTimingFunction: duration.ease,
  },
  facts: {
    opacity: {
      default: 1,
      ":is(article:hover *)": 0,
      ":is(article:focus-within *)": 0,
    },
  },
  factsHidden: { opacity: 0 },
  actions: {
    gap: space["2"],
    paddingInline: space["2"],
    opacity: {
      default: 0,
      ":is(article:hover *)": 1,
      ":is(article:focus-within *)": 1,
    },
    translate: {
      default: `0 ${space["1"]}`,
      ":is(article:hover *)": "0 0",
      ":is(article:focus-within *)": "0 0",
    },
    pointerEvents: {
      default: "none",
      ":is(article:hover *)": "auto",
      ":is(article:focus-within *)": "auto",
    },
  },
  actionsShown: { opacity: 1, translate: "0 0", pointerEvents: "auto" },
  fact: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: space["1"],
    minWidth: 0,
    paddingInline: space["2"],
    borderInlineStartWidth: { default: 0, ":not(:first-child)": size.hairline },
    borderInlineStartStyle: "solid",
    borderInlineStartColor: colors.border,
  },
  factInk: {
    borderInlineStartColor: `color-mix(in oklab, ${colors.brandPaper} 14%, transparent)`,
  },
  factIcon: {
    display: "grid",
    placeItems: "center",
    height: size.iconDefault,
    color: colors.foreground,
    // As large as the model's mark beside it (AppMark xs).
    [iconVars.size]: size.iconSm,
  },
  factIconInk: { color: colors.brandPaper },
  factText: {
    maxWidth: "100%",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
  },
  grow: { flexGrow: 1 },
});

/** The status at the title row's end. */
const Status = ({ state }: { state: State }) => {
  const { t } = useLingui();
  if (state === "running") {
    return (
      <Badge loading size="sm" variant="info">
        {t({ message: "Running", context: "a workflow step's status" })}
      </Badge>
    );
  }
  if (state === "waiting") {
    return (
      <Badge size="sm" variant="warning">
        {t({ message: "Waiting", context: "a workflow step's status" })}
      </Badge>
    );
  }
  return (
    <Badge size="sm" variant="success">
      {t({ message: "Active", context: "a workflow step's status" })}
    </Badge>
  );
};

/** One fact: its mark above its words. */
const Fact = ({
  mark,
  text,
  dark,
}: {
  mark: ReactNode;
  text: string;
  dark: boolean;
}) => (
  <span {...stylex.props(styles.fact, dark && styles.factInk)}>
    <span {...stylex.props(styles.factIcon, dark && styles.factIconInk)}>
      {mark}
    </span>
    <span
      title={text}
      {...stylex.props(styles.factText, dark && styles.mutedInk)}
    >
      {text}
    </span>
  </span>
);

/** The facts' icon for sources and for outputs. */
const factIcons: Record<"sources" | "fields" | "tools", IconData> = {
  sources: FileIcon,
  fields: ListIcon,
  tools: WrenchIcon,
};

/** The agent card. A press on its name opens it (the step editor). */
export const AgentCard = ({
  spec,
  dark = false,
  running = false,
  chosen = false,
  step,
  onOpen,
}: {
  spec: AgentSpec;
  /** Inkt: deep ink. */
  dark?: boolean;
  /** It runs now: its orb drifts and its status says so. */
  running?: boolean;
  /** Chosen on the canvas: Test and Set up show. */
  chosen?: boolean;
  /** Its step's id on a canvas (`data-step`), so lines find it. */
  step?: string;
  onOpen?: () => void;
}) => {
  const { t } = useLingui();
  const { sources, outputs } = spec;
  return (
    <article
      data-agent={spec.id}
      data-step={step}
      {...stylex.props(styles.card, dark && styles.ink)}
    >
      <div {...stylex.props(styles.head)}>
        <Orb dark={dark} hue={spec.hue} orb={spec.orb} running={running} />
        <div {...stylex.props(styles.words)}>
          {onOpen === undefined ? (
            <span {...stylex.props(styles.name)}>{spec.name}</span>
          ) : (
            <button
              onClick={onOpen}
              type="button"
              {...stylex.props(styles.open)}
            >
              {spec.name}
            </button>
          )}
          <span {...stylex.props(styles.subtitle, dark && styles.mutedInk)}>
            {spec.subtitle}
          </span>
        </div>
        <span {...stylex.props(styles.status)}>
          <Status state={running ? "running" : spec.state} />
        </span>
      </div>
      <span {...stylex.props(styles.purpose, dark && styles.mutedInk)}>
        {spec.purpose}
      </span>
      <div {...stylex.props(styles.foot, dark && styles.footInk)}>
        <div
          {...stylex.props(
            styles.layer,
            styles.facts,
            chosen && styles.factsHidden
          )}
        >
          <Fact
            dark={dark}
            mark={<AppMark app={spec.model.app} size="xs" />}
            text={spec.model.name}
          />
          <Fact
            dark={dark}
            mark={<Icon icon={factIcons.sources} />}
            text={plural(sources, { one: "# source", other: "# sources" })}
          />
          <Fact
            dark={dark}
            mark={
              <Icon
                icon={spec.kind === "ai" ? factIcons.fields : factIcons.tools}
              />
            }
            text={
              spec.kind === "ai"
                ? plural(outputs, { one: "# field", other: "# fields" })
                : plural(outputs, { one: "# tool", other: "# tools" })
            }
          />
        </div>
        <div
          {...stylex.props(
            styles.layer,
            styles.actions,
            chosen && styles.actionsShown
          )}
        >
          <Button size="sm" variant="ghost">
            <Icon icon={PlayIcon} />
            {t({ message: "Test", context: "run a workflow step once" })}
          </Button>
          <Button onClick={onOpen} size="sm" variant="secondary">
            <Icon icon={SlidersHorizontalIcon} />
            {t({
              message: "Set up",
              context: "open a workflow step's settings",
            })}
          </Button>
        </div>
      </div>
    </article>
  );
};

/** The models' providers. */
export const mistral: App = { name: "Mistral", logo: MistralLogo };
