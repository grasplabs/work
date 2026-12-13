import {
  BellIcon,
  CalendarIcon,
  ChartColumnIcon,
  CircleUserIcon,
  FolderIcon,
  MailIcon,
  MessageCircleIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { colors, media } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useId, useRef, useState } from "react";
import type { ReactNode } from "react";

import { useTabShown } from "./use-tab-shown.ts";

// Each layer drifts about its own resting place. Keep the tilt on the
// parent so stopping the animation leaves a composed still.
const lift = stylex.keyframes({
  from: { transform: "translate(-4px, 8px) rotate(-4deg)" },
  to: { transform: "translate(6px, -8px) rotate(4deg)" },
});
const sway = stylex.keyframes({
  from: { transform: "translate(-9px, -4px) rotate(-5deg)" },
  to: { transform: "translate(7px, 6px) rotate(3deg)" },
});
const bob = stylex.keyframes({
  from: { transform: "translate(3px, -7px) rotate(4deg)" },
  to: { transform: "translate(-2px, 9px) rotate(-3deg)" },
});

// Crossing each bob with a slower sideways motion rounds its path.
const across = stylex.keyframes({
  from: { transform: "translateX(-5px)" },
  to: { transform: "translateX(5px)" },
});

const styles = stylex.create({
  hero: {
    position: "relative",
    isolation: "isolate",
    display: "grid",
    placeItems: "center",
    width: "100%",
    height: { default: 232, [media.maxSm]: 178 },
    pointerEvents: "none",
  },
  stage: {
    display: "grid",
    placeItems: "center",
    position: "absolute",
    width: { default: "100%", [media.maxSm]: "min(120%, 432px)" },
    height: 232,
    transform: { default: "none", [media.maxSm]: "scale(.78)" },
  },
  object: {
    position: "absolute",
    aspectRatio: "1",
    filter: `drop-shadow(0 2px 1px ${colors.shadowColorSoft}) drop-shadow(0 7px 6px ${colors.shadowColorSoft})`,
  },
  near: { zIndex: 1 },
  far: { zIndex: -1, opacity: 0.78 },
  drift: {
    animationTimingFunction: "ease-in-out",
    animationIterationCount: "infinite",
    animationDirection: "alternate",
    animationPlayState: { default: "running", [media.reducedMotion]: "paused" },
  },
  paused: { animationPlayState: "paused" },
  arc: {
    display: "block",
    width: "100%",
    height: "100%",
    animationName: across,
    animationTimingFunction: "ease-in-out",
    animationIterationCount: "infinite",
    animationDirection: "alternate",
    animationDuration: "6.7s",
    animationPlayState: "inherit",
  },
  distant: { animationDuration: "8.9s", animationDelay: "-5s" },
  calendar: {
    left: "7%",
    bottom: "19%",
    width: 58,
    rotate: "-13deg",
    animationName: lift,
    animationDuration: "4.4s",
    animationDelay: "-1.6s",
  },
  chat: {
    left: "19%",
    top: "10%",
    width: 43,
    rotate: "-9deg",
    animationName: sway,
    animationDuration: "5.1s",
    animationDelay: "-3.8s",
  },
  bell: {
    right: "20%",
    top: "5%",
    width: 63,
    rotate: "19deg",
    animationName: bob,
    animationDuration: "3.7s",
    animationDelay: "-4.9s",
  },
  person: {
    right: "5%",
    top: "45%",
    width: 49,
    rotate: "12deg",
    animationName: lift,
    animationDuration: "5.6s",
    animationDelay: "-4.3s",
  },
  mail: {
    right: "22%",
    bottom: "3%",
    width: 72,
    rotate: "10deg",
    animationName: sway,
    animationDuration: "4.8s",
    animationDelay: "-6.2s",
  },
  report: {
    left: "29%",
    bottom: "5%",
    width: 39,
    rotate: "-7deg",
    animationName: bob,
    animationDuration: "4.2s",
    animationDelay: "-0.8s",
  },
  art: { display: "block", width: "100%", height: "100%", overflow: "visible" },
  gold: { color: `oklch(from ${colors.warning} .82 .16 h)` },
  coral: { color: `oklch(from ${colors.destructive} .66 c h)` },
  sky: { color: `oklch(from ${colors.info} .68 .16 h)` },
  violet: { color: `oklch(from ${colors.lavender} .67 .17 h)` },
  green: { color: colors.brandMint },
  teal: { color: colors.mintDeep },
  highlight: {
    stopColor: `color-mix(in oklab, currentColor 32%, ${colors.brandPaper})`,
  },
  shade: {
    stopColor: `color-mix(in oklab, currentColor 72%, ${colors.brandInk})`,
  },
  paper: { stopColor: colors.brandPaper },
  ink: { stroke: colors.brandInk },
  light: { stroke: colors.brandPaper },
  face: { fill: colors.brandPaper },
  metal: { fill: colors.brandInk },
});

// A drawing, its ink, depth and path. Home has a folder where Agents
// has a conversation. Both use the same foreground mail and calendar.
const objects = {
  calendar: {
    icon: CalendarIcon,
    ink: styles.coral,
    near: true,
    path: styles.calendar,
  },
  mail: { icon: MailIcon, ink: styles.sky, near: true, path: styles.mail },
  report: {
    icon: ChartColumnIcon,
    ink: styles.teal,
    near: false,
    path: styles.report,
  },
  bell: { icon: BellIcon, ink: styles.gold, near: true, path: styles.bell },
  person: {
    icon: CircleUserIcon,
    ink: styles.violet,
    near: false,
    path: styles.person,
  },
  chat: {
    icon: MessageCircleIcon,
    ink: styles.green,
    near: false,
    path: styles.chat,
  },
  folder: {
    icon: FolderIcon,
    ink: styles.teal,
    near: false,
    path: styles.chat,
  },
};

export type ObjectKind = keyof typeof objects;

// Damsko's outline paths, painted back to front so a detail can have
// its own ink (the flap of the envelope, the rings on the calendar).
const pathOf = (icon: IconData, layer: number) => String(icon[layer]?.[1].d);

export const WorkMark = ({ kind }: { kind: ObjectKind }) => {
  const id = useId();
  const { icon, ink } = objects[kind];
  const surface = `url(#${id})`;
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
      fill="none"
      strokeLinecap="round"
      strokeLinejoin="round"
      {...stylex.props(styles.art, ink)}
    >
      <defs>
        <linearGradient
          id={id}
          x1="0"
          x2={kind === "calendar" ? "0" : "85%"}
          y1="0"
          y2="100%"
        >
          <stop {...stylex.props(styles.highlight)} />
          <stop offset="35%" stopColor="currentColor" />
          {kind === "calendar" ? (
            <>
              <stop offset="35%" {...stylex.props(styles.paper)} />
              <stop offset="100%" {...stylex.props(styles.paper)} />
            </>
          ) : (
            <stop offset="100%" {...stylex.props(styles.shade)} />
          )}
        </linearGradient>
      </defs>
      {kind === "calendar" ? (
        <>
          <path
            d={pathOf(icon, 1)}
            fill={surface}
            stroke="currentColor"
            strokeWidth=".55"
          />
          <path
            d={pathOf(icon, 0)}
            strokeWidth="1.7"
            {...stylex.props(styles.ink)}
          />
          <path
            d={pathOf(icon, 3)}
            strokeWidth="1.35"
            {...stylex.props(styles.ink)}
          />
          <circle cx="16.5" cy="18" r="1.4" fill="currentColor" />
        </>
      ) : null}
      {kind === "mail" ? (
        <>
          <path d={pathOf(icon, 1)} fill={surface} />
          <path
            d={pathOf(icon, 0)}
            transform="translate(0 1.5)"
            strokeWidth="1.25"
            {...stylex.props(styles.light)}
          />
        </>
      ) : null}
      {kind === "bell" ? (
        <>
          <path d={pathOf(icon, 0)} fill={surface} />
          <path d={pathOf(icon, 1)} fill="currentColor" />
          <path
            d={pathOf(icon, 1)}
            opacity=".4"
            transform="translate(2.4 3.7) scale(.8)"
            {...stylex.props(styles.metal)}
          />
          <path
            d={pathOf(icon, 2)}
            strokeWidth="2.7"
            {...stylex.props(styles.light)}
          />
        </>
      ) : null}
      {kind === "person" ? (
        <>
          <rect x="3" y="2" width="18" height="21" rx="4" fill={surface} />
          <path d={pathOf(icon, 1)} {...stylex.props(styles.face)} />
          <path
            d={pathOf(icon, 0)}
            strokeWidth="1.7"
            {...stylex.props(styles.light, styles.face)}
          />
          <rect x="9" y="1" width="6" height="3" rx="1.5" fill="currentColor" />
        </>
      ) : null}
      {kind === "report" || kind === "chat" || kind === "folder" ? (
        <>
          <path d={pathOf(icon, 0)} fill={surface} />
          {kind === "folder" ? (
            <rect
              x="3"
              y="9"
              width="18"
              height="10"
              rx="3"
              fill="currentColor"
            />
          ) : (
            <path
              d={pathOf(icon, 1)}
              strokeWidth="2"
              {...stylex.props(styles.light)}
            />
          )}
        </>
      ) : null}
    </svg>
  );
};

export const WorkObjects = ({
  items,
  children,
}: {
  items: readonly ObjectKind[];
  children: ReactNode;
}) => {
  const hero = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const shown = useTabShown();
  useEffect(() => {
    const element = hero.current;
    const observer = new IntersectionObserver(([entry]) => {
      setVisible(entry?.isIntersecting === true);
    });
    if (element !== null) {
      observer.observe(element);
    }
    return () => {
      observer.disconnect();
    };
  }, []);
  return (
    <div
      ref={hero}
      data-slot="first-run-hero"
      aria-hidden="true"
      {...stylex.props(styles.hero)}
    >
      <div {...stylex.props(styles.stage)}>
        {children}
        {items.map((kind) => {
          const { near, path } = objects[kind];
          return (
            <div
              key={kind}
              {...stylex.props(
                styles.object,
                near ? styles.near : styles.far,
                path,
                styles.drift,
                (!visible || !shown) && styles.paused
              )}
            >
              <span {...stylex.props(styles.arc, !near && styles.distant)}>
                <WorkMark kind={kind} />
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
};
