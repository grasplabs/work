import { colors, media } from "@grasp-os/ui/lib/tokens.stylex";
import { nothing } from "@grasp-os/ui/lib/utils";
import { motionVars } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

import { whenDecoded } from "./first-run-pictures.ts";
import badge from "./first-run-pictures/badge.webp";
import bell from "./first-run-pictures/bell.webp";
import calendar from "./first-run-pictures/calendar.webp";
import chart from "./first-run-pictures/chart.webp";
import chat from "./first-run-pictures/chat.webp";
import envelope from "./first-run-pictures/envelope.webp";
import files from "./first-run-pictures/files.webp";
import { useTabShown } from "./use-tab-shown.ts";

// Each layer drifts about its own resting place. The tilt is in the render.
// Pausing leaves each object on its own path.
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
    // Decoration: never part of a selection, the page's Select all too.
    userSelect: "none",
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
    translate: "-50% -50%",
    filter: `drop-shadow(0 2px 1px ${colors.shadowColorSoft}) drop-shadow(0 7px 6px ${colors.shadowColorSoft})`,
  },
  near: { zIndex: 1 },
  far: { zIndex: -1 },
  wideOnly: { display: { default: "block", [media.maxSm]: "none" } },
  drift: {
    animationTimingFunction: "ease-in-out",
    animationIterationCount: "infinite",
    animationDirection: "alternate",
    animationPlayState: { default: "running", [media.reducedMotion]: "paused" },
  },
  paused: { animationPlayState: "paused" },
  // The objects come in together once every one shown has decoded, or
  // the wait is over, never one by one as each arrives.
  arriving: { opacity: 0 },
  arrived: {
    opacity: 1,
    transitionProperty: "opacity",
    transitionDuration: motionVars.ui,
  },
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
    left: { default: "13.8%", [media.maxSm]: "16%" },
    top: "70.5%",
    width: 69,
    animationName: lift,
    animationDuration: "4.4s",
    animationDelay: "-1.6s",
  },
  chat: {
    left: "22.7%",
    top: "19.4%",
    width: 50,
    animationName: sway,
    animationDuration: "5.1s",
    animationDelay: "-3.8s",
  },
  bell: {
    left: "73.6%",
    top: "19.4%",
    width: 64,
    animationName: bob,
    animationDuration: "3.7s",
    animationDelay: "-4.9s",
  },
  person: {
    left: "88.9%",
    top: "57.8%",
    width: 58,
    animationName: lift,
    animationDuration: "5.6s",
    animationDelay: "-4.3s",
  },
  mail: {
    left: { default: "72.3%", [media.maxSm]: "80%" },
    top: { default: "82%", [media.maxSm]: "74%" },
    width: 75,
    animationName: sway,
    animationDuration: "4.8s",
    animationDelay: "-6.2s",
  },
  report: {
    left: "32%",
    top: "83.8%",
    width: 47,
    animationName: bob,
    animationDuration: "4.2s",
    animationDelay: "-0.8s",
  },
  art: { display: "block", width: "100%", height: "100%" },
});

// Each rendered work object's picture, by what it stands for.
const workPictures = {
  calendar,
  mail: envelope,
  report: chart,
  bell,
  person: badge,
  chat,
  files,
};

export type MarkKind = keyof typeof workPictures;

// The objects that drift round the figure, each on its own path. The
// document takes the upper left spot when there is no chat bubble. On
// phones the outer four keep their size and leave the face clear.
const objects = {
  calendar: { near: true, path: styles.calendar },
  mail: { near: true, path: styles.mail },
  report: { near: false, path: styles.report },
  bell: { near: true, path: styles.bell },
  person: { near: false, path: styles.person },
  chat: { near: false, path: styles.chat },
};

export type ObjectKind = keyof typeof objects;

/** A rendered work object: decoration, never selected or dragged away as an image. */
export const WorkMark = ({ kind }: { kind: MarkKind }) => (
  <img
    alt=""
    aria-hidden="true"
    draggable={false}
    src={workPictures[kind]}
    width={256}
    height={256}
    {...stylex.props(styles.art)}
  />
);

export const WorkObjects = ({
  items,
  children,
}: {
  items: readonly ObjectKind[];
  children: ReactNode;
}) => {
  const hero = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [decoded, setDecoded] = useState(false);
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
  useEffect(() => {
    const element = hero.current;
    if (element === null) {
      return nothing;
    }
    const leave = new AbortController();
    // Only the pictures shown: a phone hides two. One that can't decode,
    // or hasn't by the deadline, shows as it is; the rest still come in.
    whenDecoded(
      [...element.querySelectorAll("img")].filter((image) =>
        image.checkVisibility()
      ),
      leave.signal,
      () => {
        setDecoded(true);
      }
    );
    return () => {
      leave.abort();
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
          const topLeft = kind === "report" && !items.includes("chat");
          const extra = kind === "person" || (kind === "report" && !topLeft);
          return (
            <div
              key={kind}
              {...stylex.props(
                styles.object,
                near ? styles.near : styles.far,
                topLeft ? styles.chat : path,
                extra && styles.wideOnly,
                styles.drift,
                (!visible || !shown) && styles.paused,
                decoded ? styles.arrived : styles.arriving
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
