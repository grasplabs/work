import * as stylex from "@stylexjs/stylex";

import calendarShadow from "../first-run-pictures/home/calendar-shadow.webp";
import calendar from "../first-run-pictures/home/calendar.webp";
import ground from "../first-run-pictures/home/ground.webp";
import left from "../first-run-pictures/home/left.webp";
import line1 from "../first-run-pictures/home/line-1.webp";
import line2 from "../first-run-pictures/home/line-2.webp";
import line3 from "../first-run-pictures/home/line-3.webp";
import mail from "../first-run-pictures/home/mail.webp";
import replyArrow from "../first-run-pictures/home/reply-arrow.webp";
import reply from "../first-run-pictures/home/reply.webp";
import right from "../first-run-pictures/home/right.webp";
import sideShadow from "../first-run-pictures/home/side-shadow.webp";
import sorted from "../first-run-pictures/home/sorted.webp";
import tick from "../first-run-pictures/home/tick.webp";
import today from "../first-run-pictures/home/today.webp";
import { SceneOrb, sceneStyles, useScenePlay } from "../first-run-scene.tsx";

// Home's first run: a blank reply card, Evergreen rising behind it, an
// envelope and the calendar arriving from the left onto one baseline, the
// day marked, the reply written and sealed with a tick. Every layer ends at
// rest, so a finished play holds them; the plate, the same scene flattened
// without the Orb, which stays live behind it, is for a return visit in
// this tab and reduced motion.
const visit = "grasp.home.sorted";

const playMs = 4860;

const styles = stylex.create({
  moving: { animationDuration: `${playMs}ms` },
});

// From the 920 × 504 Blender export, front to back. Positions are relative
// to the scene, pivots and translations to each crop; the Orb's frame is
// placed by its centre, at rest.
const layers = [
  { name: "tick", width: 99, height: 99 },
  { name: "left", width: 62, height: 76 },
  { name: "right", width: 62, height: 76 },
  { name: "line-1", width: 163, height: 30 },
  { name: "line-2", width: 251, height: 27 },
  { name: "line-3", width: 180, height: 27 },
  { name: "reply-arrow", width: 122, height: 104 },
  { name: "reply", width: 378, height: 241 },
  { name: "today", width: 55, height: 54 },
  { name: "mail", width: 297, height: 224 },
  { name: "calendar", width: 239, height: 249 },
  { name: "calendar-shadow", width: 320, height: 44 },
  { name: "side-shadow", width: 350, height: 44 },
  { name: "ground", width: 832, height: 64 },
] as const;

// Each layer's picture, by its name.
const homePictures = {
  tick,
  left,
  right,
  "line-1": line1,
  "line-2": line2,
  "line-3": line3,
  "reply-arrow": replyArrow,
  reply,
  today,
  mail,
  calendar,
  "calendar-shadow": calendarShadow,
  "side-shadow": sideShadow,
  ground,
} satisfies Record<(typeof layers)[number]["name"], string>;

const boxes = stylex.create({
  tick: {
    left: "58.0435%",
    top: "63.8889%",
    width: "10.7609%",
    zIndex: 23,
    transformOrigin: "46.4646% 45.4545%",
  },
  left: {
    left: "28.3696%",
    top: "53.1746%",
    width: "6.7391%",
    zIndex: 22,
    transformOrigin: "45.1613% 44.7368%",
  },
  right: {
    left: "65.5435%",
    top: "53.1746%",
    width: "6.7391%",
    zIndex: 21,
    transformOrigin: "45.1613% 44.7368%",
  },
  "line-1": {
    left: "46.3043%",
    top: "49.0079%",
    width: "17.7174%",
    zIndex: 20,
    transformOrigin: "49.1939% 39.06%",
  },
  "line-2": {
    left: "35%",
    top: "61.7063%",
    width: "27.2826%",
    zIndex: 19,
    transformOrigin: "49.3968% 37.9222%",
  },
  "line-3": {
    left: "35%",
    top: "69.6429%",
    width: "19.5652%",
    zIndex: 18,
    transformOrigin: "49.5378% 38.3407%",
  },
  "reply-arrow": {
    left: "32.5%",
    top: "42.4603%",
    width: "13.2609%",
    zIndex: 17,
    transformOrigin: "48.1631% 48.9202%",
  },
  reply: {
    left: "29.6739%",
    top: "38.8889%",
    width: "41.087%",
    zIndex: 16,
    transformOrigin: "49.4709% 47.7178%",
  },
  today: {
    left: "76.9565%",
    top: "64.0873%",
    width: "5.9783%",
    zIndex: 15,
    transformOrigin: "44.2273% 41.1593%",
  },
  mail: {
    left: "11.9565%",
    top: "40.6746%",
    width: "32.2826%",
    zIndex: 14,
    transformOrigin: "49.8316% 48.6348%",
  },
  calendar: {
    left: "59.8913%",
    top: "34.127%",
    width: "25.9783%",
    zIndex: 13,
    transformOrigin: "49.3724% 54.1141%",
  },
  "calendar-shadow": {
    left: "58.1522%",
    top: "82.1429%",
    width: "34.7826%",
    zIndex: 12,
    transformOrigin: "50% 50%",
  },
  "side-shadow": {
    left: "4.6739%",
    top: "82.1429%",
    width: "38.0435%",
    zIndex: 11,
    transformOrigin: "50% 50%",
  },
  ground: {
    left: "4.7826%",
    top: "81.746%",
    width: "90.4348%",
    zIndex: 10,
    transformOrigin: "50% 45.3125%",
  },
  orb: {
    left: "50%",
    top: "28.9683%",
    width: "38.9099%",
    zIndex: 1,
    transform: "rotate(-2deg)",
  },
});

const paths = stylex.create({
  tick: {
    animationName: stylex.keyframes({
      "0%": {
        transform: "translate(0%,0%) rotate(0deg) scale(0.1)",
        opacity: 0,
        animationTimingFunction: "cubic-bezier(.36,0,.24,1)",
      },
      "82.4%": {
        transform: "translate(2.02%,-13.13%) rotate(-15deg) scale(0.36)",
        opacity: 0,
        animationTimingFunction: "cubic-bezier(.18,.68,.23,1)",
      },
      "87.9%": {
        transform: "translate(0%,0%) rotate(4deg) scale(1.102)",
        opacity: 1,
        animationTimingFunction: "cubic-bezier(.36,0,.24,1)",
      },
      "91.7%": {
        transform: "translate(0%,0%) rotate(-1deg) scale(0.969)",
        opacity: 1,
        animationTimingFunction: "cubic-bezier(.36,0,.24,1)",
      },
      "95.8%": {
        transform: "translate(0%,0%) rotate(0deg) scale(1)",
        opacity: 1,
        animationTimingFunction: "cubic-bezier(.36,0,.24,1)",
      },
      "100%": {
        transform: "translate(0%,0%) rotate(0deg) scale(1)",
        opacity: 1,
        animationTimingFunction: "cubic-bezier(.36,0,.24,1)",
      },
    }),
  },
  left: {
    animationName: stylex.keyframes({
      "0%": {
        transform: "translate(49.77%,64.79%) rotate(-2deg) scale(0.6475)",
        animationTimingFunction: "cubic-bezier(.42,0,.58,1)",
      },
      "6.5%": {
        transform: "translate(50.87%,68.75%) rotate(-2deg) scale(0.6447)",
        animationTimingFunction: "cubic-bezier(.18,.68,.23,1)",
      },
      "18.5%": {
        transform: "translate(18.95%,-5.67%) rotate(1deg) scale(0.944)",
        animationTimingFunction: "cubic-bezier(.36,0,.24,1)",
      },
      "24.9%": {
        transform: "translate(19.62%,16.29%) rotate(-1deg) scale(0.934)",
        animationTimingFunction: "cubic-bezier(.42,0,.58,1)",
      },
      "50%": {
        transform: "translate(17.73%,18.92%) rotate(-1deg) scale(0.935)",
        animationTimingFunction: "cubic-bezier(.36,0,.24,1)",
      },
      "59%": {
        transform: "translate(-6.75%,-11.52%) rotate(0.5deg) scale(1.025)",
        animationTimingFunction: "cubic-bezier(.36,0,.24,1)",
      },
      "64.3%": {
        transform: "translate(0%,0%) rotate(0deg) scale(1)",
        animationTimingFunction: "cubic-bezier(.36,0,.24,1)",
      },
      "100%": {
        transform: "translate(0%,0%) rotate(0deg) scale(1)",
        animationTimingFunction: "cubic-bezier(.36,0,.24,1)",
      },
    }),
  },
  right: {
    animationName: stylex.keyframes({
      "0%": {
        transform: "translate(-21.66%,50.47%) rotate(-2deg) scale(0.6475)",
        animationTimingFunction: "cubic-bezier(.42,0,.58,1)",
      },
      "6.5%": {
        transform: "translate(-22.76%,54.49%) rotate(-2deg) scale(0.6447)",
        animationTimingFunction: "cubic-bezier(.18,.68,.23,1)",
      },
      "18.5%": {
        transform: "translate(-12.02%,1.74%) rotate(1deg) scale(0.944)",
        animationTimingFunction: "cubic-bezier(.36,0,.24,1)",
      },
      "24.9%": {
        transform: "translate(-16.87%,8.96%) rotate(-1deg) scale(0.934)",
        animationTimingFunction: "cubic-bezier(.42,0,.58,1)",
      },
      "50%": {
        transform: "translate(-18.2%,11.57%) rotate(-1deg) scale(0.935)",
        animationTimingFunction: "cubic-bezier(.36,0,.24,1)",
      },
      "59%": {
        transform: "translate(7.01%,-7.49%) rotate(0.5deg) scale(1.025)",
        animationTimingFunction: "cubic-bezier(.36,0,.24,1)",
      },
      "64.3%": {
        transform: "translate(0%,0%) rotate(0deg) scale(1)",
        animationTimingFunction: "cubic-bezier(.36,0,.24,1)",
      },
      "100%": {
        transform: "translate(0%,0%) rotate(0deg) scale(1)",
        animationTimingFunction: "cubic-bezier(.36,0,.24,1)",
      },
    }),
  },
  "line-1": {
    animationName: stylex.keyframes({
      "0%": {
        transform: "translate(-45.55%,0%) rotate(0deg) scale(1) scaleX(0.01)",
        opacity: 0,
        animationTimingFunction: "cubic-bezier(.21,.5,.5,1)",
      },
      "62.6%": {
        transform: "translate(-45.55%,0%) rotate(0deg) scale(1) scaleX(0.01)",
        opacity: 0,
        animationTimingFunction: "cubic-bezier(.21,.5,.5,1)",
      },
      "63.5%": {
        transform: "translate(-39.8%,0%) rotate(0deg) scale(1) scaleX(0.135)",
        opacity: 1,
        animationTimingFunction: "cubic-bezier(.21,.5,.5,1)",
      },
      "69.4%": {
        transform: "translate(0%,0%) rotate(0deg) scale(1) scaleX(1)",
        opacity: 1,
        animationTimingFunction: "cubic-bezier(.21,.5,.5,1)",
      },
      "100%": {
        transform: "translate(0%,0%) rotate(0deg) scale(1) scaleX(1)",
        opacity: 1,
        animationTimingFunction: "cubic-bezier(.21,.5,.5,1)",
      },
    }),
  },
  "line-2": {
    animationName: stylex.keyframes({
      "0%": {
        transform: "translate(-47.13%,0%) rotate(0deg) scale(1) scaleX(0.01)",
        opacity: 0,
        animationTimingFunction: "cubic-bezier(.21,.5,.5,1)",
      },
      "69.2%": {
        transform: "translate(-47.13%,0%) rotate(0deg) scale(1) scaleX(0.01)",
        opacity: 0,
        animationTimingFunction: "cubic-bezier(.21,.5,.5,1)",
      },
      "70.1%": {
        transform: "translate(-41.18%,0%) rotate(0deg) scale(1) scaleX(0.135)",
        opacity: 1,
        animationTimingFunction: "cubic-bezier(.21,.5,.5,1)",
      },
      "76.8%": {
        transform: "translate(0%,0%) rotate(0deg) scale(1) scaleX(1)",
        opacity: 1,
        animationTimingFunction: "cubic-bezier(.21,.5,.5,1)",
      },
      "100%": {
        transform: "translate(0%,0%) rotate(0deg) scale(1) scaleX(1)",
        opacity: 1,
        animationTimingFunction: "cubic-bezier(.21,.5,.5,1)",
      },
    }),
  },
  "line-3": {
    animationName: stylex.keyframes({
      "0%": {
        transform: "translate(-46.2%,0%) rotate(0deg) scale(1) scaleX(0.01)",
        opacity: 0,
        animationTimingFunction: "cubic-bezier(.21,.5,.5,1)",
      },
      "74.9%": {
        transform: "translate(-46.2%,0%) rotate(0deg) scale(1) scaleX(0.01)",
        opacity: 0,
        animationTimingFunction: "cubic-bezier(.21,.5,.5,1)",
      },
      "75.8%": {
        transform: "translate(-40.37%,0%) rotate(0deg) scale(1) scaleX(0.135)",
        opacity: 1,
        animationTimingFunction: "cubic-bezier(.21,.5,.5,1)",
      },
      "81.3%": {
        transform: "translate(0%,0%) rotate(0deg) scale(1) scaleX(1)",
        opacity: 1,
        animationTimingFunction: "cubic-bezier(.21,.5,.5,1)",
      },
      "100%": {
        transform: "translate(0%,0%) rotate(0deg) scale(1) scaleX(1)",
        opacity: 1,
        animationTimingFunction: "cubic-bezier(.21,.5,.5,1)",
      },
    }),
  },
  "reply-arrow": {
    animationName: stylex.keyframes({
      "0%": {
        transform: "translate(13.6%,29.17%) rotate(-2deg) scale(0.912)",
        animationTimingFunction: "cubic-bezier(.42,0,.58,1)",
      },
      "6.5%": {
        transform: "translate(13.94%,32.22%) rotate(-2deg) scale(0.908)",
        animationTimingFunction: "cubic-bezier(.18,.68,.23,1)",
      },
      "18.5%": {
        transform: "translate(6.97%,-1.05%) rotate(1deg) scale(0.944)",
        animationTimingFunction: "cubic-bezier(.36,0,.24,1)",
      },
      "24.9%": {
        transform: "translate(5.75%,13.19%) rotate(-1deg) scale(0.934)",
        animationTimingFunction: "cubic-bezier(.42,0,.58,1)",
      },
      "50%": {
        transform: "translate(4.84%,15.07%) rotate(-1deg) scale(0.935)",
        animationTimingFunction: "cubic-bezier(.36,0,.24,1)",
      },
      "59%": {
        transform: "translate(-1.75%,-8.72%) rotate(0.5deg) scale(1.025)",
        animationTimingFunction: "cubic-bezier(.36,0,.24,1)",
      },
      "64.3%": {
        transform: "translate(0%,0%) rotate(0deg) scale(1)",
        animationTimingFunction: "cubic-bezier(.36,0,.24,1)",
      },
      "100%": {
        transform: "translate(0%,0%) rotate(0deg) scale(1)",
        animationTimingFunction: "cubic-bezier(.36,0,.24,1)",
      },
    }),
  },
  reply: {
    animationName: stylex.keyframes({
      "0%": {
        transform: "translate(2.38%,9.54%) rotate(-2deg) scale(0.912)",
        animationTimingFunction: "cubic-bezier(.42,0,.58,1)",
      },
      "6.5%": {
        transform: "translate(2.38%,10.79%) rotate(-2deg) scale(0.908)",
        animationTimingFunction: "cubic-bezier(.18,.68,.23,1)",
      },
      "18.5%": {
        transform: "translate(0.53%,-0.83%) rotate(1deg) scale(0.944)",
        animationTimingFunction: "cubic-bezier(.36,0,.24,1)",
      },
      "24.9%": {
        transform: "translate(0.26%,3.73%) rotate(-1deg) scale(0.934)",
        animationTimingFunction: "cubic-bezier(.42,0,.58,1)",
      },
      "50%": {
        transform: "translate(0%,4.56%) rotate(-1deg) scale(0.935)",
        animationTimingFunction: "cubic-bezier(.36,0,.24,1)",
      },
      "59%": {
        transform: "translate(0%,-2.9%) rotate(0.5deg) scale(1.025)",
        animationTimingFunction: "cubic-bezier(.36,0,.24,1)",
      },
      "64.3%": {
        transform: "translate(0%,0%) rotate(0deg) scale(1)",
        animationTimingFunction: "cubic-bezier(.36,0,.24,1)",
      },
      "100%": {
        transform: "translate(0%,0%) rotate(0deg) scale(1)",
        animationTimingFunction: "cubic-bezier(.36,0,.24,1)",
      },
    }),
  },
  today: {
    animationName: stylex.keyframes({
      "0%": {
        transform: "translate(0%,0%) rotate(0deg) scale(0.1)",
        opacity: 0,
        animationTimingFunction: "cubic-bezier(.36,0,.24,1)",
      },
      "46%": {
        transform: "translate(0%,-11.11%) rotate(0deg) scale(0.25)",
        opacity: 0,
        animationTimingFunction: "cubic-bezier(.18,.68,.23,1)",
      },
      "50.5%": {
        transform: "translate(0%,0%) rotate(0deg) scale(1.29)",
        opacity: 1,
        animationTimingFunction: "cubic-bezier(.36,0,.24,1)",
      },
      "53.3%": {
        transform: "translate(0%,0%) rotate(0deg) scale(0.92)",
        opacity: 1,
        animationTimingFunction: "cubic-bezier(.36,0,.24,1)",
      },
      "56.8%": {
        transform: "translate(0%,0%) rotate(0deg) scale(1)",
        opacity: 1,
        animationTimingFunction: "cubic-bezier(.36,0,.24,1)",
      },
      "100%": {
        transform: "translate(0%,0%) rotate(0deg) scale(1)",
        opacity: 1,
        animationTimingFunction: "cubic-bezier(.36,0,.24,1)",
      },
    }),
  },
  mail: {
    animationName: stylex.keyframes({
      "0%": {
        transform: "translate(-42.76%,19.67%) rotate(-16deg) scale(0.694)",
        animationTimingFunction: "cubic-bezier(.36,0,.24,1)",
      },
      "15%": {
        transform: "translate(-39.39%,17.44%) rotate(-11deg) scale(0.7)",
        animationTimingFunction: "cubic-bezier(.36,0,.24,1)",
      },
      "20%": {
        transform: "translate(-42.09%,22.79%) rotate(-18deg) scale(0.683)",
        animationTimingFunction: "cubic-bezier(.36,0,.24,1)",
      },
      "31.3%": {
        transform: "translate(2.02%,-1.34%) rotate(-3deg) scale(1.02)",
        animationTimingFunction: "cubic-bezier(.36,0,.24,1)",
      },
      "36.5%": {
        transform: "translate(0%,0%) rotate(0deg) scale(1)",
        animationTimingFunction: "cubic-bezier(.36,0,.24,1)",
      },
      "100%": {
        transform: "translate(0%,0%) rotate(0deg) scale(1)",
        animationTimingFunction: "cubic-bezier(.36,0,.24,1)",
      },
    }),
  },
  calendar: {
    animationName: stylex.keyframes({
      "0%": {
        transform: "translate(-205.44%,-63.75%) rotate(14deg) scale(0.725)",
        animationTimingFunction: "cubic-bezier(.36,0,.24,1)",
      },
      "13.5%": {
        transform: "translate(-204.6%,-59.74%) rotate(20deg) scale(0.62)",
        animationTimingFunction: "cubic-bezier(.36,0,.24,1)",
      },
      "25.1%": {
        transform: "translate(-210.04%,-60.94%) rotate(14deg) scale(0.67)",
        animationTimingFunction: "cubic-bezier(.41,0,.7,.5)",
      },
      "32.6%": {
        transform: "translate(-134.31%,12.15%) rotate(-17deg) scale(0.65)",
        animationTimingFunction: "linear",
      },
      "35.4%": {
        transform: "translate(-59%,10.54%) rotate(-11deg) scale(0.714)",
        animationTimingFunction: "cubic-bezier(.27,.55,.49,1)",
      },
      "41.5%": {
        transform: "translate(3.77%,1.2%) rotate(3deg) scale(1.014)",
        animationTimingFunction: "cubic-bezier(.36,0,.24,1)",
      },
      "45.1%": {
        transform: "translate(0%,0%) rotate(0deg) scale(1)",
        animationTimingFunction: "cubic-bezier(.36,0,.24,1)",
      },
      "100%": {
        transform: "translate(0%,0%) rotate(0deg) scale(1)",
        animationTimingFunction: "cubic-bezier(.36,0,.24,1)",
      },
    }),
  },
  "calendar-shadow": {
    animationName: stylex.keyframes({
      "0%": {
        transform: "translate(-165.94%,0%) rotate(0deg) scale(0.4)",
        opacity: 0,
        animationTimingFunction: "cubic-bezier(.36,0,.24,1)",
      },
      "29%": {
        transform: "translate(-67.81%,0%) rotate(0deg) scale(0.56)",
        opacity: 0,
        animationTimingFunction: "cubic-bezier(.36,0,.24,1)",
      },
      "38%": {
        transform: "translate(0%,0%) rotate(0deg) scale(1.14)",
        opacity: 0.6,
        animationTimingFunction: "cubic-bezier(.36,0,.24,1)",
      },
      "46%": {
        transform: "translate(0%,0%) rotate(0deg) scale(1)",
        opacity: 1,
        animationTimingFunction: "cubic-bezier(.36,0,.24,1)",
      },
      "100%": {
        transform: "translate(0%,0%) rotate(0deg) scale(1)",
        opacity: 1,
        animationTimingFunction: "cubic-bezier(.36,0,.24,1)",
      },
    }),
  },
  "side-shadow": {
    animationName: stylex.keyframes({
      "0%": {
        transform: "translate(-24%,15.91%) rotate(0deg) scale(0.65)",
        opacity: 0.31,
        animationTimingFunction: "cubic-bezier(.36,0,.24,1)",
      },
      "30%": {
        transform: "translate(-13.43%,6.82%) rotate(0deg) scale(0.8)",
        opacity: 0.42,
        animationTimingFunction: "cubic-bezier(.36,0,.24,1)",
      },
      "56%": {
        transform: "translate(0%,0%) rotate(0deg) scale(1)",
        opacity: 1,
        animationTimingFunction: "cubic-bezier(.36,0,.24,1)",
      },
      "100%": {
        transform: "translate(0%,0%) rotate(0deg) scale(1)",
        opacity: 1,
        animationTimingFunction: "cubic-bezier(.36,0,.24,1)",
      },
    }),
  },
  ground: {
    animationName: stylex.keyframes({
      "0%": {
        transform: "translate(2.4%,7.81%) rotate(0deg) scale(0.71)",
        opacity: 0.55,
        animationTimingFunction: "cubic-bezier(.36,0,.24,1)",
      },
      "19%": {
        transform: "translate(0.72%,1.56%) rotate(0deg) scale(0.78)",
        opacity: 0.7,
        animationTimingFunction: "cubic-bezier(.36,0,.24,1)",
      },
      "54%": {
        transform: "translate(-1.32%,1.56%) rotate(0deg) scale(0.9)",
        opacity: 0.8,
        animationTimingFunction: "cubic-bezier(.36,0,.24,1)",
      },
      "73.5%": {
        transform: "translate(0%,0%) rotate(0deg) scale(1)",
        opacity: 1,
        animationTimingFunction: "cubic-bezier(.36,0,.24,1)",
      },
      "100%": {
        transform: "translate(0%,0%) rotate(0deg) scale(1)",
        opacity: 1,
        animationTimingFunction: "cubic-bezier(.36,0,.24,1)",
      },
    }),
  },
  orb: {
    animationName: stylex.keyframes({
      "0%": {
        transform: "translate(2.51%,52.24%) rotate(-8deg) scale(0.61)",
        animationTimingFunction: "cubic-bezier(.42,0,.58,1)",
      },
      "4.7%": {
        transform: "translate(2.51%,53.36%) rotate(-8deg) scale(0.61)",
        animationTimingFunction: "cubic-bezier(.28,.04,.16,1)",
      },
      "14.8%": {
        transform: "translate(0%,-2.79%) rotate(-7deg) scale(1.025)",
        animationTimingFunction: "cubic-bezier(.36,0,.24,1)",
      },
      "20.6%": {
        transform: "translate(0%,1.12%) rotate(-3deg) scale(0.99)",
        animationTimingFunction: "cubic-bezier(.42,0,.58,1)",
      },
      "25.9%": {
        transform: "translate(-1.96%,0.28%) rotate(-5deg) scale(1)",
        animationTimingFunction: "cubic-bezier(.42,0,.58,1)",
      },
      "38.4%": {
        transform: "translate(1.96%,-0.56%) rotate(4deg) scale(1)",
        animationTimingFunction: "cubic-bezier(.42,0,.58,1)",
      },
      "47%": {
        transform: "translate(1.96%,0.84%) rotate(3deg) scale(1)",
        animationTimingFunction: "cubic-bezier(.42,0,.58,1)",
      },
      "56%": {
        transform: "translate(1.12%,-2.23%) rotate(4deg) scale(1)",
        animationTimingFunction: "cubic-bezier(.42,0,.58,1)",
      },
      "64.5%": {
        transform: "translate(0%,-1.96%) rotate(-2deg) scale(1)",
        animationTimingFunction: "cubic-bezier(.42,0,.58,1)",
      },
      "78%": {
        transform: "translate(0.28%,-0.84%) rotate(1deg) scale(1)",
        animationTimingFunction: "cubic-bezier(.42,0,.58,1)",
      },
      "87.9%": {
        transform: "translate(0%,-0.84%) rotate(3deg) scale(1)",
        animationTimingFunction: "cubic-bezier(.42,0,.58,1)",
      },
      "91.7%": {
        transform: "translate(0%,0%) rotate(0deg) scale(1)",
        animationTimingFunction: "cubic-bezier(.42,0,.58,1)",
      },
      "96.3%": {
        transform: "translate(0%,0%) rotate(-2deg) scale(1)",
        animationTimingFunction: "cubic-bezier(.42,0,.58,1)",
      },
      "100%": {
        transform: "translate(0%,0%) rotate(-2deg) scale(1)",
        animationTimingFunction: "cubic-bezier(.42,0,.58,1)",
      },
    }),
  },
});

// Evergreen follows the work in, then looks out at the finished reply. Each
// cue gives the fraction of the play, yaw and pitch.
const glances = [
  [0, -21, 4],
  [0.047, -21, 4],
  [0.148, -16, -2],
  [0.206, -20, -5],
  [0.259, -18, -6],
  [0.384, 19, -7],
  [0.47, 14, -9],
  [0.56, 21, -6],
  [0.645, -12, -8],
  [0.78, 9, -8],
  [0.879, 16, -7],
  [0.917, 5, -8],
  [0.963, 0, -6],
  [1, 0, -6],
] as const;

export const FirstHomeScene = () => {
  const { scene, still, moving, running, finish } = useScenePlay(visit, playMs);
  return (
    <div
      aria-hidden="true"
      ref={scene}
      data-slot="first-run-hero"
      {...stylex.props(sceneStyles.scene, running && sceneStyles.running)}
    >
      <SceneOrb
        palette="evergreen"
        yaw={0}
        pitch={-6}
        glances={glances}
        playMs={playMs}
        place={boxes.orb}
        path={[sceneStyles.moving, styles.moving, paths.orb]}
        moving={moving}
        running={running}
      />
      {still ? (
        <img
          alt=""
          src={sorted}
          width={920}
          height={504}
          {...stylex.props(sceneStyles.plate)}
        />
      ) : (
        layers.map(({ name, width, height }) => (
          <img
            key={name}
            alt=""
            src={homePictures[name]}
            width={width}
            height={height}
            // The tick lands last.
            onAnimationEnd={name === "tick" ? finish : undefined}
            {...stylex.props(
              sceneStyles.layer,
              boxes[name],
              moving && sceneStyles.moving,
              moving && styles.moving,
              moving && paths[name]
            )}
          />
        ))
      )}
    </div>
  );
};
