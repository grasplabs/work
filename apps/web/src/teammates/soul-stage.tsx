import type { BlueprintId } from "@grasp-os/shared/ids";
import type { Profile as OpenTeammate } from "@grasp-os/shared/teammates";
import { designOf } from "@grasp-os/souls/design";
import type { SoulDesign } from "@grasp-os/souls/draw";
import { appShellVars } from "@grasp-os/ui/blocks/app-shell-01/app-shell-01.stylex";
import { SidebarTrigger } from "@grasp-os/ui/components/sidebar";
import { ArrowLeftIcon, Icon, InfoIcon } from "@grasp-os/ui/lib/icons";
import { tapTargetAfter } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { motionVars } from "@grasp-os/ui/lib/vars.stylex";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";

import { useChatWith } from "../chat/chat-soul.ts";
import { useSidebarAway } from "../frame/back-pill.tsx";
import { useOwnSidebarTrigger } from "../frame/header-presence.tsx";
import { usePagePanelShown } from "../frame/page-panel.tsx";
import { SoulFigure } from "../souls/soul-figure.tsx";
import { GetSoul, WhiteButton } from "./get-soul.tsx";
import { look } from "./look-styles.ts";
import { DetailsToggle, PageBar } from "./page-bar.tsx";
import type { Back } from "./page-bar.tsx";
import { useArrival } from "./use-arrival.tsx";

// The top of a Soul's own page, from edge to edge: the Soul whole in a night
// of its own colours, the same in light and dark, with its name, what it does
// and what it can be asked for. It comes up from behind the stage's own edge, once.

const PHONE = "@container agents (width < 40rem)";
/** Where the page's column begins, and how wide it is. */
const COLUMN = `max(${size.appShellPageInline}, (100cqw - 1080px) / 2)`;
const WIDE = `(100cqw - 2 * ${COLUMN})`;
/** Where across the stage the Soul stands. */
const HOME = `calc(${COLUMN} + ${WIDE} * 0.7)`;
/** How wide the words beside it may be. */
const WORDS = `min(544px, ${WIDE} * 0.7 - 120px)`;

const rise = stylex.keyframes({
  from: { transform: "translate(-50%, 60%)" },
  to: { transform: "translate(-50%, 0)" },
});

const styles = stylex.create({
  stage: (sky: string) => ({
    // How high the Soul's own part of it is: on a phone its words stand over that.
    "--room": { default: "340px", [PHONE]: "228px" },
    "--home": { default: HOME, [PHONE]: "50cqw" },
    position: "relative",
    isolation: "isolate",
    display: "flex",
    flexDirection: "column",
    flexShrink: 0,
    alignItems: { default: "flex-start", [PHONE]: "center" },
    justifyContent: "center",
    boxSizing: "border-box",
    minHeight: "var(--room)",
    overflow: "hidden",
    paddingBlockStart: { default: 0, [PHONE]: 11 },
    paddingBlockEnd: { default: 0, [PHONE]: "calc(var(--room) + 8px)" },
    paddingInline: { default: COLUMN, [PHONE]: 20 },
    color: { default: "#fff", [media.forcedColors]: "CanvasText" },
    fontFamily: font.sans,
    textAlign: { default: "start", [PHONE]: "center" },
    backgroundImage: { default: sky, [media.forcedColors]: "none" },
  }),
  shadow: {
    position: "absolute",
    insetInlineStart: "var(--home)",
    insetBlockEnd: "calc(var(--room) * 0.006)",
    width: "calc(var(--room) * 0.46)",
    height: "calc(var(--room) * 0.063)",
    transform: "translateX(-50%)",
    opacity: 0.6,
    backgroundImage:
      "radial-gradient(closest-side, rgb(10 6 24 / 80%), transparent)",
  },
  figure: {
    // Not a line of text, which would lift it off its place.
    display: "grid",
    position: "absolute",
    insetInlineStart: "var(--home)",
    insetBlockEnd: "calc(var(--room) * -0.05)",
    width: "calc(var(--room) * 1.06)",
    aspectRatio: "1",
    transform: "translate(-50%, 0)",
  },
  rises: {
    animationName: { default: rise, [media.reducedMotion]: "none" },
    animationDuration: duration.open,
    animationTimingFunction: duration.ease,
  },
  // Until it arrives; what is on the stage with it then has a shadow of its own.
  unseen: { opacity: 0 },
  arrives: {
    transitionProperty: "opacity",
    transitionDuration: duration.popup,
    transitionTimingFunction: "ease-out",
  },
  // Before the Soul, however near that comes.
  before: { position: "relative", zIndex: 1 },
  name: (letters: number) => ({
    // As large as it fits on its one line.
    fontSize: {
      default: `clamp(24px, ${WORDS} / ${letters * 0.56}, 48px)`,
      [PHONE]: `clamp(20px, (100cqw - 224px) / ${letters * 0.56}, 36px)`,
    },
  }),
  title: {
    margin: 0,
    marginInlineStart: { default: -2, [PHONE]: 0 },
    maxWidth: { default: WORDS, [PHONE]: "calc(100cqw - 224px)" },
    paddingBlock: 6,
    fontFamily: font.serif,
    fontWeight: font.weightNormal,
    lineHeight: 1.05,
    letterSpacing: "-0.02em",
    whiteSpace: { default: "nowrap", [PHONE]: "normal" },
    overflowWrap: "anywhere",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  role: {
    display: "-webkit-box",
    overflow: "hidden",
    WebkitBoxOrient: "vertical",
    WebkitLineClamp: 2,
    margin: 0,
    marginBlockStart: 4,
    marginBlockEnd: { default: 20, [PHONE]: 12 },
    maxWidth: { default: WORDS, [PHONE]: "100%" },
    fontSize: "1rem",
    lineHeight: "1.5rem",
    textWrap: { default: "pretty", [PHONE]: "balance" },
    opacity: 0.85,
  },
  action: {
    display: "flex",
    flexWrap: "wrap",
    gap: 8,
    maxWidth: { default: WORDS, [PHONE]: "100%" },
  },
  // As high as the button it stands in for, so the words keep their place.
  rests: { lineHeight: "36px", opacity: 0.7 },
  corner: {
    position: "absolute",
    zIndex: 1,
    // On the line of the frame's own button, where that is there.
    insetBlockStart: {
      default: `calc(16px - 8 / 28 * ${appShellVars.barEndRoom})`,
      [PHONE]: 8,
    },
    display: "flex",
    gap: 8,
  },
  start: { insetInlineStart: { default: 16, [PHONE]: 12 } },
  // Clear of the frame's own button there.
  end: {
    insetInlineEnd: {
      default: `calc(16px + 44 / 28 * ${appShellVars.barEndRoom})`,
      [PHONE]: `calc(12px + 48 / 28 * ${appShellVars.barEndRoom})`,
    },
  },
  away: { visibility: "hidden" },
  round: {
    position: "relative",
    display: "grid",
    placeItems: "center",
    width: 40,
    height: 40,
    borderRadius: radius.full,
    backgroundColor: {
      default: "rgb(255 255 255 / 14%)",
      ":hover": { default: null, [media.hover]: "rgb(255 255 255 / 24%)" },
    },
    color: "inherit",
    outline: {
      default: "none",
      ":focus-visible": `${size.ringWidth} solid ${colors.ring}`,
    },
    outlineOffset: size.ringOffset,
    transitionProperty: "background-color",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
  // The frame's own button, in the stage's ink.
  sidebar: {
    "--damsko-sidebar-secondary-foreground": "#fff",
    "--damsko-foreground": "#fff",
    "--damsko-sidebar-hover": "transparent",
  },
  under: { paddingBlock: space["10"], paddingInline: COLUMN },
  over: {
    position: "absolute",
    insetInline: 0,
    insetBlockStart: 0,
    zIndex: 2,
    // The bar leaves the card's edge free, where the stage would show.
    backgroundColor: colors.sidebarCard,
  },
});

/** What stands on the page under the stage, in line with its words. */
export const UnderStage = ({ children }: { children: ReactNode }) => (
  <div {...stylex.props(styles.under)}>{children}</div>
);

/** How wide the piece of night is that repeats, in px, and how many stars are in it. */
const NIGHT = 1186;
const STARS = 44;

/** A few still stars, the same on every stage. */
const stars = (() => {
  let seed = 7;
  const next = () => {
    seed = (seed * 16_807) % 2_147_483_647;
    return seed / 2_147_483_647;
  };
  const dots = Array.from(
    { length: STARS },
    () =>
      `<circle cx="${(next() * NIGHT).toFixed(0)}" cy="${(next() * 400).toFixed(0)}" r="${(0.6 + next() * 0.8).toFixed(1)}" opacity="${(0.15 + next() * 0.35).toFixed(2)}"/>`
  ).join("");
  const night = `<svg xmlns="http://www.w3.org/2000/svg" width="${NIGHT}" height="400" fill="#fff">${dots}</svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(night)}")`;
})();

/** The night it stands in: dark over its head, and lit in its own colours where it stands. */
const skyOf = ([, light, middle, deep]: SoulDesign["colours"]): string =>
  [
    stars,
    `radial-gradient(calc(1.14 * var(--room)) calc(0.74 * var(--room)) at var(--home) calc(100% - 0.54 * var(--room)), color-mix(in oklab, ${middle} 62%, transparent), transparent 75%)`,
    `radial-gradient(calc(2.2 * var(--room)) calc(0.42 * var(--room)) at var(--home) calc(100% + 0.05 * var(--room)), color-mix(in oklab, ${light} 46%, transparent), transparent 70%)`,
    `linear-gradient(to top, color-mix(in oklab, ${middle}, #07060f 38%), color-mix(in oklab, ${deep}, #07060f 66%) var(--room))`,
  ].join(", ");

/** Opens and closes what is behind it, in the stage's corner. */
const Behind = () => {
  const { t } = useLingui();
  const { shown, show } = usePagePanelShown();
  return (
    <button
      aria-expanded={shown}
      aria-label={t`Details`}
      onClick={() => {
        show(!shown);
      }}
      type="button"
      {...stylex.props(look.press, styles.round, tapTargetAfter)}
    >
      <Icon icon={InfoIcon} />
    </button>
  );
};

const Stage = ({
  teammate,
  back,
  corner,
  gone,
  detailed,
  action,
}: {
  teammate: OpenTeammate;
  back: Back;
  corner: RefObject<HTMLDivElement | null>;
  /** Scrolled out of sight, with what its corners hold, which the bar has then. */
  gone: boolean;
  detailed: boolean;
  /** What it can be asked for. */
  action: ReactNode;
}) => {
  const { t } = useLingui();
  useOwnSidebarTrigger();
  const away = useSidebarAway();
  const { shown } = usePagePanelShown();
  const { teammateId, name, role, state } = teammate;
  const design = designOf(teammate);
  const asleep = state === "paused";
  const { phase, round, entrance, onDrawn } = useArrival({
    id: teammateId,
    design,
    asleep,
  });
  return (
    <section
      aria-label={t`About ${name}`}
      // What lies over its corner is on the panel while that is open.
      data-night={gone || shown ? undefined : ""}
      {...stylex.props(styles.stage(skyOf(design.colours)))}
    >
      <span
        {...stylex.props(
          styles.shadow,
          (phase === "waits" || phase === "comes") && styles.unseen
        )}
      />
      {round}
      <span
        {...stylex.props(
          styles.figure,
          phase === "rises" && styles.rises,
          phase === "waits" && styles.unseen,
          phase === "comes" && styles.arrives
        )}
      >
        <SoulFigure
          asleep={asleep}
          design={design}
          entrance={entrance}
          onDrawn={onDrawn}
          size="fill"
          still
        />
      </span>
      <h1
        title={name}
        {...stylex.props(styles.before, styles.title, styles.name(name.length))}
      >
        {name}
      </h1>
      <p {...stylex.props(styles.before, styles.role)}>{role}</p>
      {asleep ? (
        <span {...stylex.props(look.small, styles.before, styles.rests)}>
          <Trans>Paused</Trans>
        </span>
      ) : (
        <span {...stylex.props(styles.before, styles.action)}>{action}</span>
      )}
      <div
        ref={corner}
        {...stylex.props(styles.corner, styles.start, gone && styles.away)}
      >
        {away ? (
          <span {...stylex.props(styles.round, styles.sidebar)}>
            <SidebarTrigger />
          </span>
        ) : null}
        <Link
          aria-label={t`Back to Souls`}
          search={back}
          to="/teammates"
          {...stylex.props(look.press, styles.round, tapTargetAfter)}
        >
          <Icon icon={ArrowLeftIcon} />
        </Link>
      </div>
      {detailed ? (
        <div {...stylex.props(styles.corner, styles.end, gone && styles.away)}>
          <Behind />
        </div>
      ) : null}
    </section>
  );
};

/**
 * What a Soul's own page begins with: its stage, which scrolls with the page,
 * and the bar, which stands over the page once the stage's own way back has
 * gone out of sight.
 */
export const useStage = ({
  teammate,
  blueprint,
  detailed,
}: {
  teammate: OpenTeammate;
  /** What the person can get their own of, where it is shared with them. */
  blueprint: BlueprintId | undefined;
  /** There is something behind it for this person. */
  detailed: boolean;
}) => {
  const { t } = useLingui();
  const { busy, chatWith } = useChatWith();
  const corner = useRef<HTMLDivElement>(null);
  const [gone, setGone] = useState(false);
  useEffect(() => {
    const seen = new IntersectionObserver((entries) => {
      setGone(entries.at(-1)?.isIntersecting === false);
    });
    if (corner.current !== null) {
      seen.observe(corner.current);
    }
    return () => {
      seen.disconnect();
    };
  }, []);
  const { name, rights } = teammate;
  // Whoever sees its work has it among their own.
  const back: Back = rights.includes("threads") ? {} : { view: "company" };
  const action = (
    <>
      {blueprint === undefined ? null : (
        <GetSoul blueprint={blueprint} name={name} place="page" />
      )}
      {rights.includes("assign") ? (
        <WhiteButton
          busy={busy}
          label={t`Chat with ${name}`}
          onPress={() => {
            void chatWith(teammate);
          }}
          quiet={blueprint !== undefined}
        >
          {t({ message: "Chat", context: "open a chat with a Soul" })}
        </WhiteButton>
      ) : null}
    </>
  );
  return {
    stage: (
      <Stage
        action={action}
        back={back}
        corner={corner}
        detailed={detailed}
        gone={gone}
        teammate={teammate}
      />
    ),
    bar: gone ? (
      <div {...stylex.props(styles.over)}>
        <PageBar
          actions={detailed ? <DetailsToggle /> : undefined}
          back={back}
          named
          title={name}
        />
      </div>
    ) : null,
  };
};

/** So much of what is scrolled to stays clear of the bar over it, in px. */
export const BAR_ROOM = 56;
