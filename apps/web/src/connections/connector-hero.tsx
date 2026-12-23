import { BrandIcon } from "@grasp-os/ui/components/brand-icon";
import { ArrowRightIcon, Icon } from "@grasp-os/ui/lib/icons";
import {
  colors,
  duration,
  font,
  media,
  radius,
  size as sizes,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { motionVars } from "@grasp-os/ui/lib/vars.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { useAskInChat } from "../chat/global-chat.tsx";
import { useMarkTint } from "./app/mark-tint.ts";
import { brands, isBrand } from "./brands.ts";
import { promptsOf } from "./connector-prompts.ts";
import { isTurnedOff } from "./integration-facts.ts";
import type { Integration } from "./integrations.ts";
import { logoGround } from "./logo-ground.ts";

// The light at the top of a connector's page: three questions to ask of it, each a pane of frosted
// glass on a wash of the connector's own colour that shines through it, the connector's mark and
// name a chip at its start. A press starts the question in Grasp's chat, after the connector's name
// as a mention token, as the chip was, to finish and send; where the chat isn't on the page
// the questions stand as words. The colour is the one its served logo shows (useMarkTint); for the
// marks the product draws itself, which no canvas reads, the brand's own; else Grasp's pine.

/** The colour of each mark the product draws itself (brands.ts), by its id. */
const brandTints: Readonly<Record<string, string>> = {
  microsoft: "#2563eb",
  google: "#4285f4",
  linear: "#5e6ad2",
  notion: "#1f5e3b",
  sentry: "#6c5fc7",
  canva: "#00c4cc",
  blitz: "#0055fe",
  lemlist: "#316bff",
  hubspot: "#ff7a59",
};

/** The quiet grey useMarkTint gives a mark with no colour of its own: a wash of it would be flat. */
const neutral: string = colors.mutedForeground;

/** The glass at rest and under the pointer: the card's colour, thinner in dark, where the wash is deeper. */
const glassRest = `light-dark(color-mix(in oklch, ${colors.card} 68%, transparent), color-mix(in oklch, ${colors.card} 58%, transparent))`;
const glassLit = `light-dark(color-mix(in oklch, ${colors.card} 82%, transparent), color-mix(in oklch, ${colors.card} 72%, transparent))`;

/** How far a question lifts under the pointer: one crisp pixel. */
const lift = "-1px";

const styles = stylex.create({
  hero: {
    position: "relative",
    isolation: "isolate",
    overflow: "hidden",
    display: "grid",
    justifyItems: "center",
    paddingBlock: { default: space["8"], [media.maxSm]: space["6"] },
    paddingInline: { default: space["6"], [media.maxSm]: space["4"] },
    borderRadius: radius.lg,
    cornerShape: radius.shape,
    forcedColorAdjust: "none",
  },
  // Three blooms on a faint ground of the colour: white light from the top start, the colour itself
  // at the top end, and its neighbour on the colour wheel low down, each fading to nothing. In dark
  // the light is a breath, and the colour comes up to a lightness that shows on a dark ground.
  wash: (tint: string) => ({
    backgroundColor: `color-mix(in oklch, light-dark(${tint}, oklch(from ${tint} 0.6 c h)) 12%, ${colors.card})`,
    backgroundImage: [
      `radial-gradient(55% 75% at 14% 8%, light-dark(rgb(255 255 255 / 0.85), rgb(255 255 255 / 0.07)), transparent 72%)`,
      `radial-gradient(65% 85% at 88% 12%, color-mix(in oklch, light-dark(${tint}, oklch(from ${tint} 0.62 c h)) 26%, transparent), transparent 70%)`,
      `radial-gradient(70% 90% at 32% 104%, color-mix(in oklch, light-dark(oklch(from ${tint} 0.82 calc(c * 0.8) calc(h + 40)), oklch(from ${tint} 0.5 calc(c * 0.8) calc(h + 40))) 22%, transparent), transparent 72%)`,
      `radial-gradient(45% 60% at 96% 96%, light-dark(rgb(255 255 255 / 0.55), rgb(255 255 255 / 0.04)), transparent 70%)`,
    ].join(", "),
    boxShadow: `inset 0 0 0 ${sizes.hairline} color-mix(in oklch, ${tint} 18%, ${colors.border})`,
  }),
  list: {
    display: "grid",
    gap: space["3"],
    width: "100%",
    maxWidth: "34rem",
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  // A question: a pane of frosted glass on the light, crisp at its corners (twice the small
  // radius, about 12px), thin enough that the wash shines through it, a sheen across its top and a
  // bright edge where the light catches it; its words in ink, the arrow in its own soft circle.
  pill: {
    display: "flex",
    alignItems: "center",
    gap: space["3"],
    width: "100%",
    margin: 0,
    paddingBlock: space["3"],
    paddingInlineStart: space["4"],
    paddingInlineEnd: space["3"],
    borderWidth: sizes.hairline,
    borderStyle: "solid",
    borderColor: "light-dark(rgb(255 255 255 / 0.82), rgb(255 255 255 / 0.14))",
    borderRadius: `calc(${radius.sm} * 2)`,
    cornerShape: radius.shape,
    backgroundColor: glassRest,
    backgroundImage:
      "linear-gradient(to bottom, light-dark(rgb(255 255 255 / 0.45), rgb(255 255 255 / 0.06)), transparent 55%)",
    backdropFilter: "blur(18px) saturate(1.4)",
    boxShadow:
      "inset 0 1px 0 light-dark(rgb(255 255 255 / 0.92), rgb(255 255 255 / 0.14)), 0 1px 2px light-dark(rgb(15 23 42 / 0.06), rgb(0 0 0 / 0.3)), 0 6px 16px -8px light-dark(rgb(15 23 42 / 0.14), rgb(0 0 0 / 0.45))",
    color: colors.foreground,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    textAlign: "start",
  },
  // Under the pointer the glass brightens and lifts a pixel.
  pressable: {
    cursor: "pointer",
    backgroundColor: {
      default: glassRest,
      ":hover": {
        default: glassRest,
        [media.hover]: glassLit,
      },
    },
    transform: {
      default: "none",
      ":hover": {
        default: "none",
        [media.hover]: `translateY(${lift})`,
        [media.reducedMotion]: "none",
      },
    },
    outline: {
      default: "none",
      ":focus-visible": `${sizes.ringWidth} solid ${colors.ring}`,
    },
    outlineOffset: sizes.ringOffset,
    transitionProperty: "background-color, transform",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
  words: {
    flexGrow: 1,
    minWidth: 0,
    display: "-webkit-box",
    WebkitBoxOrient: "vertical",
    WebkitLineClamp: 3,
    overflow: "hidden",
    textWrap: "pretty",
  },
  // The connector's mark and name before the question: a chip on a breath of its colour, its edge
  // a hairline of it, the name in the pine accent, on the question's line.
  name: (tint: string) => ({
    display: "inline-flex",
    alignItems: "center",
    gap: `calc(${space["1"]} * 1.5)`,
    marginInlineEnd: `calc(${space["1"]} * 1.5)`,
    paddingBlock: "2px",
    paddingInline: space["2"],
    borderRadius: radius.full,
    backgroundColor: `color-mix(in oklch, ${tint} 11%, ${colors.card})`,
    boxShadow: `inset 0 0 0 ${sizes.hairline} color-mix(in oklch, ${tint} 20%, ${colors.border})`,
    verticalAlign: "top",
    color: colors.pine,
    fontWeight: font.weightMedium,
  }),
  mini: {
    display: "inline-grid",
    placeItems: "center",
    flexShrink: 0,
    width: "18px",
    height: "18px",
    borderRadius: radius.xs,
    overflow: "hidden",
  },
  miniLogo: { width: "100%", height: "100%", objectFit: "contain" },
  arrow: {
    display: "inline-grid",
    placeItems: "center",
    flexShrink: 0,
    width: "28px",
    height: "28px",
    borderRadius: radius.full,
    color: colors.mutedForeground,
    backgroundColor: `color-mix(in oklch, ${colors.foreground} 6%, transparent)`,
    transitionProperty: "background-color, color, transform",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
  // Under the pointer the circle darkens and the arrow leans on, two pixels, toward the line's end.
  arrowLit: {
    color: colors.foreground,
    backgroundColor: `color-mix(in oklch, ${colors.foreground} 12%, transparent)`,
    transform: {
      default: "translateX(2px)",
      ":dir(rtl)": "translateX(-2px)",
      [media.reducedMotion]: "none",
    },
  },
});

/** The connector's mark at 18px, beside its name in a question: its served logo, its brand's, or its first letter. */
const MiniMark = ({
  integration,
}: {
  integration: Pick<Integration, "id" | "name" | "logo">;
}) => {
  // The address that didn't load, not that one didn't: a question of the
  // same words stays mounted from one connector's page to the next.
  const [missing, setMissing] = useState<string>();
  const { logo } = integration;
  if (logo !== null && logo !== missing) {
    return (
      <span aria-hidden="true" {...stylex.props(styles.mini)}>
        <img
          alt=""
          decoding="async"
          onError={() => {
            setMissing(logo);
          }}
          src={logo}
          {...stylex.props(styles.miniLogo, logoGround.bare)}
        />
      </span>
    );
  }
  return (
    <BrandIcon
      decorative
      {...(isBrand(integration.id)
        ? { logo: brands[integration.id].logo }
        : {})}
      name={integration.name}
      size="xs"
      tile={false}
    />
  );
};

/** One question: a pill that starts it in the chat, or its words where there is no chat to start it in. */
const Question = ({
  integration,
  question,
  tint,
  ask,
}: {
  integration: Pick<Integration, "id" | "name" | "logo">;
  question: string;
  /** The wash's colour, which the chip takes a breath of. */
  tint: string;
  ask: ((question: string) => void) | undefined;
}) => {
  const [lit, setLit] = useState(false);
  const app = integration.name;
  const words = (
    <span {...stylex.props(styles.words)}>
      <span {...stylex.props(styles.name(tint))}>
        <MiniMark integration={integration} />
        {app}
      </span>
      {question}
    </span>
  );
  if (ask === undefined) {
    return <div {...stylex.props(styles.pill)}>{words}</div>;
  }
  return (
    <button
      onBlur={() => {
        setLit(false);
      }}
      onClick={() => {
        ask(question);
      }}
      onFocus={() => {
        setLit(true);
      }}
      onPointerEnter={() => {
        setLit(true);
      }}
      onPointerLeave={() => {
        setLit(false);
      }}
      type="button"
      {...stylex.props(styles.pill, styles.pressable)}
    >
      {words}
      <span
        aria-hidden="true"
        {...stylex.props(styles.arrow, lit && styles.arrowLit)}
      >
        <Icon icon={ArrowRightIcon} />
      </span>
    </button>
  );
};

/**
 * Starts a question about a connector in Grasp's chat, after its name as a mention token, to finish
 * and send (an empty question leaves the name alone, to go on from); none where the chat isn't on
 * the page. Core resolves the connector key against the person's catalog when sent.
 */
const useAskAbout = (
  integration: Pick<Integration, "key" | "name" | "logo">
): ((question: string) => void) | undefined => {
  const ask = useAskInChat();
  if (ask === undefined) {
    return undefined;
  }
  const { key, name } = integration;
  return (question) => {
    ask(`@${name} ${question}`, question, [
      {
        kind: "connector",
        id: key,
        label: name,
        trigger: "@",
        hasLogo: integration.logo !== null,
      },
    ]);
  };
};

/** The colour of a connector's wash: its brand's, else its logo's, else Grasp's pine. */
const useTintOf = (integration: Pick<Integration, "id" | "logo">): string => {
  const brand = Object.hasOwn(brandTints, integration.id)
    ? brandTints[integration.id]
    : undefined;
  const read = useMarkTint(
    brand === undefined && integration.logo !== null
      ? integration.logo
      : undefined
  );
  if (brand !== undefined) {
    return brand;
  }
  return read === undefined || read === neutral ? colors.pine : read;
};

/**
 * The hero of a connector's page: three questions to ask of it on a wash of its colour, words
 * alone while it is turned off, as no chat could use it.
 */
export const ConnectorHero = ({
  integration,
}: {
  integration: Integration;
}) => {
  const { t, i18n } = useLingui();
  const ask = useAskAbout(integration);
  const tint = useTintOf(integration);
  const questions = promptsOf(integration).map((each) => i18n._(each));
  const app = integration.name;
  return (
    <section
      aria-label={t`Ask Grasp with ${app}`}
      {...stylex.props(styles.hero, styles.wash(tint))}
    >
      <ul {...stylex.props(styles.list)}>
        {questions.map((question) => (
          <li key={question}>
            <Question
              ask={isTurnedOff(integration) ? undefined : ask}
              integration={integration}
              question={question}
              tint={tint}
            />
          </li>
        ))}
      </ul>
    </section>
  );
};
