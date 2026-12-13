import { media } from "@grasp-os/ui/lib/tokens.stylex";
import { nothing, useReducedMotion } from "@grasp-os/ui/lib/utils";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, useState } from "react";

import { AgentOrb } from "../agents/orb/agent-orb.tsx";
import { useTabShown } from "../use-tab-shown.ts";

// The finished plate is the same scene flattened without its three builders.
// A return visit in this tab needs just that one image.
const visit = "grasp.apps.builders";
const seen = () => {
  try {
    return sessionStorage.getItem(visit) !== null;
  } catch {
    return false;
  }
};

const builders = [
  { palette: "evergreen", yaw: -6, pitch: 8 },
  { palette: "ember", yaw: 14, pitch: 3 },
  { palette: "ocean", yaw: 12, pitch: -6 },
] as const;

const layers = [
  { name: "pencil", width: 120, height: 128, temporary: false },
  { name: "row-grip", width: 35, height: 40, temporary: true },
  { name: "chart-grip", width: 38, height: 46, temporary: true },
  { name: "helmet", width: 127, height: 75, temporary: false },
  { name: "bar-3", width: 54, height: 118, temporary: false },
  { name: "bar-2", width: 50, height: 89, temporary: false },
  { name: "bar-1", width: 47, height: 60, temporary: false },
  { name: "chart", width: 185, height: 159, temporary: false },
  { name: "row", width: 209, height: 61, temporary: false },
  { name: "knob", width: 50, height: 51, temporary: false },
  { name: "track-on", width: 103, height: 62, temporary: false },
  { name: "track-off", width: 103, height: 62, temporary: true },
  { name: "pencil-shadow", width: 55, height: 49, temporary: false },
  { name: "heading", width: 155, height: 39, temporary: false },
  { name: "chart-shadow", width: 239, height: 213, temporary: false },
  { name: "row-shadow", width: 231, height: 83, temporary: false },
  { name: "socket", width: 202, height: 176, temporary: true },
  { name: "screen", width: 692, height: 385, temporary: false },
  { name: "ember-shadow", width: 183, height: 39, temporary: false },
  { name: "evergreen-shadow", width: 208, height: 50, temporary: false },
] as const;

export const firstAppBuildMs = 5200;

const styles = stylex.create({
  scene: {
    width: "100%",
    maxWidth: { default: 460, [media.maxSm]: 300 },
    aspectRatio: "920 / 504",
    position: "relative",
    isolation: "isolate",
    pointerEvents: "none",
    animationPlayState: "paused",
  },
  running: { animationPlayState: "running" },
  layer: { position: "absolute", display: "block", height: "auto" },
  plate: {
    position: "absolute",
    inset: 0,
    width: "100%",
    height: "100%",
    zIndex: 10,
  },
  frame: {
    position: "absolute",
    aspectRatio: "1",
    transformOrigin: "50% 51%",
    translate: "-50% -51%",
  },
  fill: { display: "block", width: "100%", height: "100%" },
  moving: {
    animationPlayState: "inherit",
    animationDuration: `${firstAppBuildMs}ms`,
    animationTimingFunction: "linear",
    animationFillMode: "both",
  },
});

// From the 920 × 504 Blender export. Positions are relative to the scene,
// pivots and translations to each crop. An Orb fills 69% of its solo frame.
const boxes = stylex.create({
  pencil: {
    left: "29.4565%",
    top: "3.9683%",
    width: "13.0435%",
    zIndex: 29,
    transformOrigin: "96.325% 96.8469%",
  },
  "row-grip": {
    left: "16.6304%",
    top: "72.8175%",
    width: "3.8043%",
    zIndex: 28,
    transformOrigin: "50.0657% 49.67%",
  },
  "chart-grip": {
    left: "75.1087%",
    top: "38.0952%",
    width: "4.1304%",
    zIndex: 27,
    transformOrigin: "50.0974% 50.787%",
  },
  helmet: {
    left: "5.9783%",
    top: "50.1984%",
    width: "13.8043%",
    zIndex: 26,
    transformOrigin: "50.7425% 78.492%",
  },
  "bar-3": {
    left: "63.3696%",
    top: "34.5238%",
    width: "5.8696%",
    zIndex: 25,
    transformOrigin: "44.4019% 45.5508%",
  },
  "bar-2": {
    left: "58.913%",
    top: "39.4841%",
    width: "5.4348%",
    zIndex: 24,
    transformOrigin: "44.018% 44.473%",
  },
  "bar-1": {
    left: "54.4565%",
    top: "44.6429%",
    width: "5.1087%",
    zIndex: 23,
    transformOrigin: "43.0426% 41.3817%",
  },
  chart: {
    left: "51.6304%",
    top: "30.3571%",
    width: "20.1087%",
    zIndex: 22,
    transformOrigin: "50.0459% 49.4849%",
  },
  row: {
    left: "24.0217%",
    top: "61.5079%",
    width: "22.7174%",
    zIndex: 21,
    transformOrigin: "49.7354% 49.859%",
  },
  knob: {
    left: "62.9348%",
    top: "67.8571%",
    width: "5.4348%",
    zIndex: 20,
    transformOrigin: "46.04% 43.8235%",
  },
  "track-on": {
    left: "58.0435%",
    top: "66.8651%",
    width: "11.1957%",
    zIndex: 19,
  },
  "track-off": {
    left: "58.0435%",
    top: "66.8651%",
    width: "11.1957%",
    zIndex: 18,
  },
  "pencil-shadow": {
    left: "39.1304%",
    top: "25.1984%",
    width: "5.9783%",
    zIndex: 17,
    transformOrigin: "48.3455% 34.6204%",
  },
  heading: {
    left: "25.6522%",
    top: "28.373%",
    width: "16.8478%",
    zIndex: 16,
    transformOrigin: "48.1129% 41.2436%",
  },
  "chart-shadow": {
    left: "49.7826%",
    top: "28.7698%",
    width: "25.9783%",
    zIndex: 15,
    transformOrigin: "45.8515% 40.6953%",
  },
  "row-shadow": {
    left: "23.4783%",
    top: "61.1111%",
    width: "25.1087%",
    zIndex: 14,
    transformOrigin: "47.1632% 39.053%",
  },
  socket: {
    left: "50.8696%",
    top: "29.5635%",
    width: "21.9565%",
    zIndex: 13,
  },
  screen: {
    left: "8.8043%",
    top: "21.2302%",
    width: "75.2174%",
    zIndex: 10,
  },
  "ember-shadow": {
    left: "3.0435%",
    top: "81.746%",
    width: "19.8913%",
    zIndex: 9,
    transformOrigin: "49.9689% 50.7051%",
  },
  "evergreen-shadow": {
    left: "74.0217%",
    top: "82.3413%",
    width: "22.6087%",
    zIndex: 8,
    transformOrigin: "49.9327% 50.492%",
  },
  evergreen: {
    left: "85.3533%",
    top: "46.0278%",
    width: "22.1109%",
    zIndex: 3,
    transform: "rotate(3deg)",
  },
  ember: {
    left: "12.9543%",
    top: "68.3333%",
    width: "18.3979%",
    zIndex: 2,
    transform: "rotate(4deg)",
  },
  ocean: {
    left: "28.7261%",
    top: "15.6151%",
    width: "15.1591%",
    zIndex: 1,
    transform: "rotate(0.78deg)",
  },
});

// The exported curves include their easing. Interpolate linearly between
// samples. The side builders pass in front of the rim only during the push.
const paths = stylex.create({
  pencil: {
    animationName: stylex.keyframes({
      "0%": {
        transform: "translate(-105.6%,7.5%) rotate(13.4deg) scale(0.974)",
      },
      "4.65%": {
        transform: "translate(-105.3%,7.6%) rotate(15deg) scale(0.975)",
      },
      "5.43%": {
        transform: "translate(-103.9%,7.7%) rotate(15.1deg) scale(0.975)",
      },
      "6.98%": {
        transform: "translate(-98.1%,8.1%) rotate(14.7deg) scale(0.976)",
      },
      "8.53%": {
        transform: "translate(-88.9%,8.8%) rotate(13.9deg) scale(0.977)",
      },
      "10.08%": {
        transform: "translate(-77.4%,9.7%) rotate(12.7deg) scale(0.978)",
      },
      "14.73%": {
        transform: "translate(-37.3%,12.7%) rotate(7.8deg) scale(0.982)",
      },
      "16.28%": {
        transform: "translate(-25%,13.6%) rotate(6.1deg) scale(0.983)",
      },
      "17.05%": {
        transform: "translate(-19.6%,14%) rotate(5.4deg) scale(0.984)",
      },
      "18.6%": {
        transform: "translate(-10.9%,14.7%) rotate(4.2deg) scale(0.985)",
      },
      "19.38%": {
        transform: "translate(-7.8%,14.9%) rotate(3.7deg) scale(0.986)",
      },
      "20.16%": {
        transform: "translate(-5.6%,15%) rotate(3.4deg) scale(0.986)",
      },
      "20.93%": {
        transform: "translate(-4.6%,15.1%) rotate(3.2deg) scale(0.986)",
      },
      "22.48%": {
        transform: "translate(-4.5%,15%) rotate(3.2deg) scale(0.986)",
      },
      "24.03%": {
        transform: "translate(-3.8%,13%) rotate(2.4deg) scale(0.988)",
      },
      "27.13%": {
        transform: "translate(-1.2%,4.7%) rotate(-0.4deg) scale(0.997)",
      },
      "28.68%": { transform: "translate(-0.3%,1.4%) rotate(-1deg)" },
      "34.11%": { transform: "translate(0.1%,-0.7%) rotate(0.8deg)" },
      "38.76%": { transform: "translate(0.1%,-0.7%) rotate(0.8deg)" },
      "47.29%": { transform: "translate(-0.3%,1.9%) rotate(-2.2deg)" },
      "51.16%": { transform: "translate(-0.4%,2.5%) rotate(-2.9deg)" },
      "54.26%": { transform: "translate(-0.3%,2.1%) rotate(-2.5deg)" },
      "62.02%": { transform: "translate(0.1%,-0.4%) rotate(0.4deg)" },
      "65.12%": { transform: "translate(0.1%,-0.9%) rotate(1deg)" },
      "68.99%": { transform: "translate(0.1%,-0.5%) rotate(0.6deg)" },
      "76.74%": { transform: "translate(-0.3%,2%) rotate(-2.3deg)" },
      "79.84%": { transform: "translate(-0.4%,2.5%) rotate(-2.9deg)" },
      "83.72%": { transform: "translate(-0.3%,2.1%) rotate(-2.4deg)" },
      "93.02%": { transform: "translate(0.1%,-0.7%) rotate(0.9deg)" },
      "96.12%": { transform: "translate(0.1%,-0.8%) rotate(1deg)" },
      "100%": { transform: "translate(0%,0%)" },
    }),
  },
  "row-grip": {
    animationName: stylex.keyframes({
      "0%": { opacity: 1, transform: "translate(0%,0%)" },
      "7.75%": { transform: "translate(1%,-5.4%)" },
      "17.83%": { transform: "translate(-0.6%,3.5%)" },
      "18.6%": { transform: "translate(-3.8%,5.1%)" },
      "19.38%": { transform: "translate(-12.4%,8.3%)" },
      "22.48%": { transform: "translate(-63.1%,25.1%)" },
      "23.26%": { transform: "translate(-70.4%,27.3%)" },
      "24.03%": { transform: "translate(-71.7%,27.1%)" },
      "24.81%": { transform: "translate(-67.1%,23%) rotate(0.3deg)" },
      "25.58%": { transform: "translate(-58%,15.6%) rotate(0.8deg)" },
      "26.36%": { transform: "translate(-45.2%,5.4%) rotate(1.5deg)" },
      "27.91%": { transform: "translate(-11.7%,-21.2%) rotate(3.5deg)" },
      "31.01%": { transform: "translate(65.5%,-79.2%) rotate(8.8deg)" },
      "32.56%": { transform: "translate(97%,-101%) rotate(11.7deg)" },
      "34.11%": { transform: "translate(118.8%,-115.2%) rotate(14.5deg)" },
      "36.43%": { transform: "translate(144.1%,-127.9%) rotate(17.9deg)" },
      "37.98%": { transform: "translate(154.8%,-132.6%) rotate(19.4deg)" },
      "39.53%": { transform: "translate(159%,-134.4%) rotate(20deg)" },
      "40.31%": { transform: "translate(158.2%,-137.4%) rotate(20deg)" },
      "41.09%": {
        transform: "translate(152.1%,-140.4%) rotate(20deg) scale(0.976)",
      },
      "41.86%": {
        opacity: 1,
        transform: "translate(140.6%,-135.5%) rotate(20deg) scale(0.922)",
      },
      "42.64%": {
        opacity: 0.97,
        transform: "translate(124.2%,-126.5%) rotate(20deg) scale(0.843)",
      },
      "43.41%": {
        opacity: 0.87,
        transform: "translate(103.8%,-115.8%) rotate(20deg) scale(0.745)",
      },
      "46.51%": {
        opacity: 0.26,
        transform: "translate(6.3%,-72.1%) rotate(20deg) scale(0.29)",
      },
      "47.29%": {
        opacity: 0.13,
        transform: "translate(-15.2%,-61.7%) rotate(20deg) scale(0.191)",
      },
      "48.06%": {
        opacity: 0.03,
        transform: "translate(-32.9%,-52.8%) rotate(20deg) scale(0.109)",
      },
      "48.84%": {
        opacity: 0,
        transform: "translate(-45.4%,-46%) rotate(20deg) scale(0.05)",
      },
      "100%": { opacity: 0 },
    }),
  },
  "chart-grip": {
    animationName: stylex.keyframes({
      "0%": { opacity: 1, transform: "translate(0%,0%)" },
      "4.65%": { transform: "translate(-3.5%,1.1%)" },
      "13.18%": { transform: "translate(-5.9%,13.8%)" },
      "17.05%": { transform: "translate(-3.9%,16.1%)" },
      "20.93%": { transform: "translate(-0.5%,12.6%)" },
      "30.23%": { transform: "translate(5.3%,-5.3%)" },
      "34.11%": { transform: "translate(4.1%,-5.9%)" },
      "37.98%": { transform: "translate(1.1%,-0.3%)" },
      "39.53%": { transform: "translate(3.6%,-0.9%)" },
      "43.41%": { transform: "translate(15.6%,-9.1%)" },
      "44.96%": { transform: "translate(16.9%,-9.4%)" },
      "47.29%": {
        transform: "translate(6%,-1.8%) rotate(0.7deg) scale(1.002)",
      },
      "49.61%": {
        transform: "translate(-15%,9.1%) rotate(2.1deg) scale(1.006)",
      },
      "51.94%": {
        transform: "translate(-43.7%,21.2%) rotate(3.9deg) scale(1.012)",
      },
      "54.26%": {
        transform: "translate(-77%,33.7%) rotate(5.8deg) scale(1.018)",
      },
      "56.59%": {
        transform: "translate(-109.7%,48.9%) rotate(7.8deg) scale(1.025)",
      },
      "58.14%": {
        transform: "translate(-128.6%,59.6%) rotate(8.9deg) scale(1.028)",
      },
      "59.69%": {
        transform: "translate(-143.1%,69.3%) rotate(9.9deg) scale(1.031)",
      },
      "62.02%": {
        transform: "translate(-155.3%,80.3%) rotate(10.8deg) scale(1.034)",
      },
      "63.57%": {
        transform: "translate(-156.6%,84.4%) rotate(11deg) scale(1.035)",
      },
      "65.89%": {
        transform: "translate(-155.6%,86.3%) rotate(11deg) scale(1.035)",
      },
      "66.67%": {
        transform: "translate(-154.9%,83.2%) rotate(11deg) scale(1.035)",
      },
      "67.44%": {
        opacity: 1,
        transform: "translate(-151.2%,79.6%) rotate(11deg) scale(1.023)",
      },
      "68.22%": {
        transform: "translate(-140.7%,79.9%) rotate(11deg) scale(0.981)",
      },
      "68.99%": {
        opacity: 0.98,
        transform: "translate(-124%,81%) rotate(11deg) scale(0.913)",
      },
      "69.77%": {
        opacity: 0.93,
        transform: "translate(-102.3%,81.5%) rotate(11deg) scale(0.826)",
      },
      "70.54%": {
        opacity: 0.84,
        transform: "translate(-76.7%,80.4%) rotate(11deg) scale(0.726)",
      },
      "72.87%": { transform: "translate(9.2%,71%) rotate(11deg) scale(0.393)" },
      "74.42%": {
        opacity: 0.26,
        transform: "translate(61.2%,63%) rotate(11deg) scale(0.195)",
      },
      "75.19%": {
        transform: "translate(81.8%,59%) rotate(11deg) scale(0.117)",
      },
      "75.97%": {
        opacity: 0.07,
        transform: "translate(97.2%,55.3%) rotate(11deg) scale(0.059)",
      },
      "76.74%": {
        opacity: 0.02,
        transform: "translate(105.9%,51.9%) rotate(11deg) scale(0.026)",
      },
      "78.29%": {
        opacity: 0,
        transform: "translate(107.4%,42.3%) rotate(11deg) scale(0.02)",
      },
      "100%": { opacity: 0 },
    }),
  },
  helmet: {
    animationName: stylex.keyframes({
      "0%": { transform: "translate(-3.9%,26.1%) rotate(-1deg)" },
      "4.65%": { transform: "translate(-3.6%,25.7%) rotate(-1deg)" },
      "13.95%": { transform: "translate(-3.8%,34.5%) rotate(-1deg)" },
      "17.83%": { transform: "translate(-4%,35.8%) rotate(-1deg)" },
      "18.6%": { transform: "translate(-4.9%,36.2%) rotate(-1.2deg)" },
      "19.38%": { transform: "translate(-7.3%,37.3%) rotate(-1.7deg)" },
      "22.48%": { transform: "translate(-21.3%,43.4%) rotate(-4.5deg)" },
      "23.26%": { transform: "translate(-23.3%,43.9%) rotate(-4.9deg)" },
      "24.03%": { transform: "translate(-23.6%,43.1%) rotate(-5deg)" },
      "24.81%": { transform: "translate(-22.3%,40.4%) rotate(-4.8deg)" },
      "25.58%": { transform: "translate(-19.8%,36.1%) rotate(-4.4deg)" },
      "26.36%": { transform: "translate(-16.3%,30.5%) rotate(-3.9deg)" },
      "27.91%": { transform: "translate(-7.1%,16.6%) rotate(-2.5deg)" },
      "30.23%": { transform: "translate(9.1%,-5.5%) rotate(-0.1deg)" },
      "31.78%": { transform: "translate(18.9%,-17.2%) rotate(1.4deg)" },
      "32.56%": { transform: "translate(22.9%,-21.4%) rotate(1.9deg)" },
      "34.11%": { transform: "translate(28.9%,-26.6%) rotate(2.6deg)" },
      "36.43%": { transform: "translate(35.8%,-29.8%) rotate(3.5deg)" },
      "37.98%": { transform: "translate(38.8%,-30.2%) rotate(3.9deg)" },
      "39.53%": { transform: "translate(40%,-29.6%) rotate(4deg)" },
      "40.31%": { transform: "translate(39.7%,-30.6%) rotate(4deg)" },
      "41.09%": { transform: "translate(38.5%,-32%) rotate(3.9deg)" },
      "41.86%": { transform: "translate(36.3%,-29.6%) rotate(3.7deg)" },
      "42.64%": { transform: "translate(33.3%,-25.4%) rotate(3.4deg)" },
      "44.19%": { transform: "translate(25.1%,-15.8%) rotate(2.5deg)" },
      "46.51%": { transform: "translate(11.1%,-2.2%) rotate(1.1deg)" },
      "47.29%": { transform: "translate(7%,2.2%) rotate(0.7deg)" },
      "48.06%": { transform: "translate(3.6%,6.2%) rotate(0.3deg)" },
      "48.84%": { transform: "translate(1.2%,9.2%) rotate(0.1deg)" },
      "49.61%": { transform: "translate(0.1%,11.1%)" },
      "51.94%": { transform: "translate(0%,12.3%)" },
      "55.04%": { transform: "translate(0%,11.4%)" },
      "63.57%": { transform: "translate(0%,1.1%)" },
      "67.44%": { transform: "translate(0%,-1%)" },
      "70.54%": { transform: "translate(0%,0.4%)" },
      "75.19%": { transform: "translate(0%,6.1%)" },
      "75.97%": { transform: "translate(0%,5.7%)" },
      "78.29%": { transform: "translate(0%,0%)" },
      "79.07%": { transform: "translate(0%,0.5%) rotate(0.1deg)" },
      "82.17%": { transform: "translate(0%,8.4%) rotate(3.7deg)" },
      "82.95%": { transform: "translate(0%,10.2%) rotate(3.9deg)" },
      "84.5%": { transform: "translate(0%,11.7%) rotate(2.1deg)" },
      "86.05%": { transform: "translate(0%,10.5%) rotate(0.1deg)" },
      "94.57%": { transform: "translate(0%,0.2%)" },
      "97.67%": { transform: "translate(0%,-0.9%)" },
      "100%": { transform: "translate(0%,0%)" },
    }),
  },
  "bar-3": {
    animationName: stylex.keyframes({
      "0%": {
        transform:
          "translate(129.2%,-58.2%) rotate(-73.4deg) scale(1.016,1.03) rotate(83.42deg)",
      },
      "4.65%": {
        transform:
          "translate(129.1%,-58.4%) rotate(-72.1deg) scale(1.016,1.029) rotate(83.42deg)",
      },
      "9.3%": {
        transform:
          "translate(128.4%,-56%) rotate(-71.6deg) scale(1.017,1.03) rotate(83.42deg)",
      },
      "13.95%": {
        transform:
          "translate(127.8%,-53.2%) rotate(-72deg) scale(1.017,1.03) rotate(83.42deg)",
      },
      "17.83%": {
        transform:
          "translate(127.8%,-52.3%) rotate(-72.9deg) scale(1.017,1.03) rotate(83.42deg)",
      },
      "20.93%": {
        transform:
          "translate(128.1%,-53.2%) rotate(-73.8deg) scale(1.017,1.03) rotate(83.42deg)",
      },
      "25.58%": {
        transform:
          "translate(129%,-56.3%) rotate(-74.9deg) scale(1.017,1.03) rotate(83.42deg)",
      },
      "31.01%": {
        transform:
          "translate(129.8%,-59.7%) rotate(-75.2deg) scale(1.016,1.03) rotate(83.42deg)",
      },
      "34.11%": {
        transform:
          "translate(129.8%,-59.9%) rotate(-74.7deg) scale(1.016,1.029) rotate(83.42deg)",
      },
      "37.98%": {
        transform:
          "translate(129.7%,-58.3%) rotate(-73.6deg) scale(1.016,1.03) rotate(83.42deg)",
      },
      "39.53%": {
        transform:
          "translate(133.6%,-59.1%) rotate(-72.3deg) scale(1.018,1.031) rotate(83.42deg)",
      },
      "43.41%": {
        transform:
          "translate(149.9%,-64.4%) rotate(-67.9deg) scale(1.023,1.036) rotate(83.42deg)",
      },
      "44.96%": {
        transform:
          "translate(152.4%,-64.8%) rotate(-67deg) scale(1.024,1.037) rotate(83.42deg)",
      },
      "46.51%": {
        transform:
          "translate(147.1%,-62.4%) rotate(-67.3deg) scale(1.025,1.037) rotate(83.42deg)",
      },
      "47.29%": {
        transform:
          "translate(142.4%,-60.5%) rotate(-67.8deg) scale(1.025,1.037) rotate(83.42deg)",
      },
      "48.84%": {
        transform:
          "translate(129.6%,-55.8%) rotate(-69.1deg) scale(1.025,1.036) rotate(83.42deg)",
      },
      "51.16%": {
        transform:
          "translate(104%,-47.2%) rotate(-72.1deg) scale(1.024,1.034) rotate(83.42deg)",
      },
      "53.49%": {
        transform:
          "translate(74.2%,-37.3%) rotate(-75.5deg) scale(1.024,1.031) rotate(83.42deg)",
      },
      "55.81%": {
        transform:
          "translate(44.8%,-26.5%) rotate(-78.8deg) scale(1.021,1.026) rotate(83.42deg)",
      },
      "58.14%": {
        transform:
          "translate(20.6%,-15.6%) rotate(-81.4deg) scale(1.015,1.018) rotate(83.42deg)",
      },
      "59.69%": {
        transform:
          "translate(9.2%,-9.3%) rotate(-82.5deg) scale(1.011,1.013) rotate(83.42deg)",
      },
      "61.24%": {
        transform:
          "translate(2.1%,-4.6%) rotate(-83.1deg) scale(1.007,1.007) rotate(83.42deg)",
      },
      "62.79%": {
        transform:
          "translate(-1%,-1.5%) rotate(-83.4deg) scale(1.003,1.003) rotate(83.42deg)",
      },
      "63.57%": {
        transform:
          "translate(-0.9%,-0.8%) rotate(-83.4deg) scale(1.002,1.002) rotate(83.42deg)",
      },
      "64.34%": {
        transform:
          "translate(-1%,2%) rotate(-83.4deg) scale(0.944,1.001) rotate(83.42deg)",
      },
      "65.12%": {
        transform:
          "translate(-2.9%,10.8%) rotate(-83.4deg) scale(0.739,1) rotate(83.42deg)",
      },
      "65.89%": {
        transform:
          "translate(-4.7%,18.6%) rotate(-83.4deg) scale(0.557,1) rotate(83.42deg)",
      },
      "66.67%": {
        transform:
          "translate(-4.6%,18.8%) rotate(-84.2deg) scale(0.533,1.001) rotate(83.42deg)",
      },
      "67.44%": {
        transform:
          "translate(-4.2%,17.5%) rotate(-85deg) scale(0.546,1.002) rotate(83.42deg)",
      },
      "68.99%": {
        transform:
          "translate(-4%,15.9%) rotate(-84.3deg) scale(0.6,1.001) rotate(83.42deg)",
      },
      "70.54%": {
        transform:
          "translate(-3.4%,13.3%) rotate(-83.4deg) scale(0.681,1) rotate(83.42deg)",
      },
      "72.09%": {
        transform:
          "translate(-2.3%,9.3%) rotate(-83.4deg) scale(0.779,1) rotate(83.42deg)",
      },
      "74.42%": {
        transform:
          "translate(-0.3%,1.3%) rotate(-83.4deg) scale(0.969,1) rotate(83.42deg)",
      },
      "75.97%": {
        transform:
          "translate(0.8%,-3.3%) rotate(-83.4deg) scale(1.078,1) rotate(83.42deg)",
      },
      "76.74%": {
        transform:
          "translate(1.2%,-4.7%) rotate(-83.4deg) scale(1.113,1) rotate(83.42deg)",
      },
      "77.52%": {
        transform:
          "translate(1.4%,-5.4%) rotate(-83.4deg) scale(1.129,1) rotate(83.42deg)",
      },
      "78.29%": {
        transform:
          "translate(1.3%,-5%) rotate(-83.4deg) scale(1.119,1) rotate(83.42deg)",
      },
      "80.62%": {
        transform:
          "translate(0.1%,-0.6%) rotate(-83.4deg) scale(1.014,1) rotate(83.42deg)",
      },
      "81.4%": {
        transform:
          "translate(0%,0%) rotate(-83.4deg) scale(1,1) rotate(83.42deg)",
      },
      "100%": {
        transform:
          "translate(0%,0%) rotate(-83.4deg) scale(1,1) rotate(83.42deg)",
      },
    }),
  },
  "bar-2": {
    animationName: stylex.keyframes({
      "0%": {
        transform:
          "translate(134.9%,-87%) rotate(-73.2deg) scale(1.018,1.03) rotate(83.2deg)",
      },
      "4.65%": {
        transform:
          "translate(134.7%,-88.2%) rotate(-71.9deg) scale(1.018,1.029) rotate(83.2deg)",
      },
      "10.08%": {
        transform:
          "translate(133.8%,-85%) rotate(-71.4deg) scale(1.019,1.03) rotate(83.2deg)",
      },
      "15.5%": {
        transform:
          "translate(133.2%,-80.5%) rotate(-72.1deg) scale(1.02,1.03) rotate(83.2deg)",
      },
      "20.16%": {
        transform:
          "translate(133.5%,-79.7%) rotate(-73.4deg) scale(1.02,1.03) rotate(83.2deg)",
      },
      "26.36%": {
        transform:
          "translate(135%,-84%) rotate(-74.9deg) scale(1.019,1.03) rotate(83.2deg)",
      },
      "31.78%": {
        transform:
          "translate(135.8%,-87.8%) rotate(-74.9deg) scale(1.018,1.029) rotate(83.2deg)",
      },
      "34.88%": {
        transform:
          "translate(135.6%,-88%) rotate(-74.3deg) scale(1.018,1.029) rotate(83.2deg)",
      },
      "37.98%": {
        transform:
          "translate(135.4%,-86.9%) rotate(-73.4deg) scale(1.019,1.03) rotate(83.2deg)",
      },
      "39.53%": {
        transform:
          "translate(139.4%,-89.1%) rotate(-72.1deg) scale(1.02,1.031) rotate(83.2deg)",
      },
      "43.41%": {
        transform:
          "translate(156.5%,-99.8%) rotate(-67.8deg) scale(1.025,1.036) rotate(83.2deg)",
      },
      "44.96%": {
        transform:
          "translate(159.2%,-101.1%) rotate(-66.8deg) scale(1.026,1.037) rotate(83.2deg)",
      },
      "45.74%": {
        transform:
          "translate(157.1%,-99.8%) rotate(-66.9deg) scale(1.026,1.037) rotate(83.2deg)",
      },
      "47.29%": {
        transform:
          "translate(148.3%,-94.7%) rotate(-67.6deg) scale(1.026,1.037) rotate(83.2deg)",
      },
      "49.61%": {
        transform:
          "translate(126%,-82.8%) rotate(-69.8deg) scale(1.026,1.035) rotate(83.2deg)",
      },
      "52.71%": {
        transform:
          "translate(86.1%,-62.2%) rotate(-74.1deg) scale(1.025,1.032) rotate(83.2deg)",
      },
      "55.81%": {
        transform:
          "translate(44.6%,-39.3%) rotate(-78.6deg) scale(1.021,1.026) rotate(83.2deg)",
      },
      "58.14%": {
        transform:
          "translate(19.9%,-22.4%) rotate(-81.2deg) scale(1.015,1.018) rotate(83.2deg)",
      },
      "59.69%": {
        transform:
          "translate(8.5%,-13.2%) rotate(-82.3deg) scale(1.011,1.013) rotate(83.2deg)",
      },
      "61.24%": {
        transform:
          "translate(1.5%,-6.3%) rotate(-82.9deg) scale(1.007,1.007) rotate(83.2deg)",
      },
      "62.79%": {
        transform:
          "translate(-1.4%,-2%) rotate(-83.2deg) scale(1.003,1.003) rotate(83.2deg)",
      },
      "63.57%": {
        transform:
          "translate(-1.1%,-1%) rotate(-83.2deg) scale(1.002,1.002) rotate(83.2deg)",
      },
      "64.34%": {
        transform:
          "translate(-1%,1.8%) rotate(-83.2deg) scale(0.944,1.001) rotate(83.2deg)",
      },
      "65.12%": {
        transform:
          "translate(-2.3%,10.1%) rotate(-83.2deg) scale(0.739,1) rotate(83.2deg)",
      },
      "65.89%": {
        transform:
          "translate(-3.7%,17.4%) rotate(-83.2deg) scale(0.556,1) rotate(83.2deg)",
      },
      "66.67%": {
        transform:
          "translate(-3.5%,17.9%) rotate(-84deg) scale(0.534,1.001) rotate(83.2deg)",
      },
      "67.44%": {
        transform:
          "translate(-3%,16.9%) rotate(-84.8deg) scale(0.552,1.002) rotate(83.2deg)",
      },
      "68.99%": {
        transform:
          "translate(-2.8%,14.3%) rotate(-84.1deg) scale(0.625,1.001) rotate(83.2deg)",
      },
      "70.54%": {
        transform:
          "translate(-2.2%,10.4%) rotate(-83.2deg) scale(0.735,1) rotate(83.2deg)",
      },
      "73.64%": {
        transform:
          "translate(0.2%,-1.1%) rotate(-83.2deg) scale(1.028,1) rotate(83.2deg)",
      },
      "74.42%": {
        transform:
          "translate(0.7%,-3.3%) rotate(-83.2deg) scale(1.083,1) rotate(83.2deg)",
      },
      "75.19%": {
        transform:
          "translate(1%,-4.7%) rotate(-83.2deg) scale(1.119,1) rotate(83.2deg)",
      },
      "75.97%": {
        transform:
          "translate(1.1%,-5.1%) rotate(-83.2deg) scale(1.129,1) rotate(83.2deg)",
      },
      "76.74%": {
        transform:
          "translate(0.9%,-4.4%) rotate(-83.2deg) scale(1.113,1) rotate(83.2deg)",
      },
      "79.07%": {
        transform:
          "translate(0.1%,-0.5%) rotate(-83.2deg) scale(1.013,1) rotate(83.2deg)",
      },
      "79.84%": {
        transform:
          "translate(0%,0%) rotate(-83.2deg) scale(1,1) rotate(83.2deg)",
      },
      "100%": {
        transform:
          "translate(0%,0%) rotate(-83.2deg) scale(1,1) rotate(83.2deg)",
      },
    }),
  },
  "bar-1": {
    animationName: stylex.keyframes({
      "0%": {
        transform:
          "translate(138%,-143.6%) rotate(-73deg) scale(1.021,1.03) rotate(82.98deg)",
      },
      "3.1%": {
        transform:
          "translate(137.8%,-146.5%) rotate(-72.1deg) scale(1.02,1.029) rotate(82.98deg)",
      },
      "6.2%": {
        transform:
          "translate(137.4%,-146.6%) rotate(-71.5deg) scale(1.021,1.029) rotate(82.98deg)",
      },
      "12.4%": {
        transform:
          "translate(136.2%,-139.5%) rotate(-71.3deg) scale(1.021,1.03) rotate(82.98deg)",
      },
      "17.05%": {
        transform:
          "translate(136%,-133.7%) rotate(-72.3deg) scale(1.022,1.03) rotate(82.98deg)",
      },
      "20.16%": {
        transform:
          "translate(136.5%,-132.4%) rotate(-73.2deg) scale(1.022,1.03) rotate(82.98deg)",
      },
      "24.03%": {
        transform:
          "translate(137.5%,-134.4%) rotate(-74.3deg) scale(1.021,1.03) rotate(82.98deg)",
      },
      "29.46%": {
        transform:
          "translate(138.9%,-140.6%) rotate(-74.9deg) scale(1.021,1.03) rotate(82.98deg)",
      },
      "33.33%": {
        transform:
          "translate(139.1%,-143.4%) rotate(-74.5deg) scale(1.02,1.029) rotate(82.98deg)",
      },
      "37.98%": {
        transform:
          "translate(138.5%,-143.1%) rotate(-73.2deg) scale(1.021,1.03) rotate(82.98deg)",
      },
      "39.53%": {
        transform:
          "translate(142.5%,-148%) rotate(-71.9deg) scale(1.022,1.031) rotate(82.98deg)",
      },
      "43.41%": {
        transform:
          "translate(160.2%,-169.3%) rotate(-67.6deg) scale(1.026,1.036) rotate(82.98deg)",
      },
      "44.19%": {
        transform:
          "translate(162.5%,-171.9%) rotate(-67deg) scale(1.027,1.037) rotate(82.98deg)",
      },
      "44.96%": {
        transform:
          "translate(163%,-172.5%) rotate(-66.7deg) scale(1.028,1.037) rotate(82.98deg)",
      },
      "45.74%": {
        transform:
          "translate(160.8%,-170.4%) rotate(-66.7deg) scale(1.028,1.037) rotate(82.98deg)",
      },
      "47.29%": {
        transform:
          "translate(151.4%,-161.8%) rotate(-67.4deg) scale(1.028,1.037) rotate(82.98deg)",
      },
      "49.61%": {
        transform:
          "translate(127.7%,-141%) rotate(-69.6deg) scale(1.027,1.035) rotate(82.98deg)",
      },
      "51.94%": {
        transform:
          "translate(96.9%,-114.2%) rotate(-72.8deg) scale(1.026,1.033) rotate(82.98deg)",
      },
      "55.04%": {
        transform:
          "translate(53.2%,-74.7%) rotate(-77.3deg) scale(1.023,1.028) rotate(82.98deg)",
      },
      "56.59%": {
        transform:
          "translate(34.2%,-54.5%) rotate(-79.3deg) scale(1.02,1.024) rotate(82.98deg)",
      },
      "58.14%": {
        transform:
          "translate(18.7%,-35.9%) rotate(-80.9deg) scale(1.015,1.018) rotate(82.98deg)",
      },
      "59.69%": {
        transform:
          "translate(7.4%,-20.7%) rotate(-82deg) scale(1.011,1.013) rotate(82.98deg)",
      },
      "61.24%": {
        transform:
          "translate(0.7%,-9.8%) rotate(-82.7deg) scale(1.007,1.007) rotate(82.98deg)",
      },
      "62.79%": {
        transform:
          "translate(-1.8%,-3%) rotate(-83deg) scale(1.003,1.003) rotate(82.98deg)",
      },
      "63.57%": {
        transform:
          "translate(-1.4%,-1.5%) rotate(-83deg) scale(1.002,1.002) rotate(82.98deg)",
      },
      "64.34%": {
        transform:
          "translate(-0.9%,1.2%) rotate(-83deg) scale(0.944,1.001) rotate(82.98deg)",
      },
      "65.12%": {
        transform:
          "translate(-1.5%,8.5%) rotate(-83deg) scale(0.738,1) rotate(82.98deg)",
      },
      "65.89%": {
        transform:
          "translate(-2.3%,14.7%) rotate(-83deg) scale(0.556,1) rotate(82.98deg)",
      },
      "66.67%": {
        transform:
          "translate(-2%,15.9%) rotate(-83.7deg) scale(0.535,1.001) rotate(82.98deg)",
      },
      "67.44%": {
        transform:
          "translate(-1.5%,15.5%) rotate(-84.6deg) scale(0.561,1.002) rotate(82.98deg)",
      },
      "68.22%": {
        transform:
          "translate(-1.4%,13.9%) rotate(-84.4deg) scale(0.607,1.002) rotate(82.98deg)",
      },
      "68.99%": {
        transform:
          "translate(-1.3%,11.4%) rotate(-83.9deg) scale(0.673,1.001) rotate(82.98deg)",
      },
      "72.09%": {
        transform:
          "translate(0.1%,-0.8%) rotate(-83deg) scale(1.024,1) rotate(82.98deg)",
      },
      "72.87%": {
        transform:
          "translate(0.5%,-2.9%) rotate(-83deg) scale(1.088,1) rotate(82.98deg)",
      },
      "73.64%": {
        transform:
          "translate(0.6%,-4.1%) rotate(-83deg) scale(1.124,1) rotate(82.98deg)",
      },
      "74.42%": {
        transform:
          "translate(0.7%,-4.2%) rotate(-83deg) scale(1.127,1) rotate(82.98deg)",
      },
      "77.52%": {
        transform:
          "translate(0.1%,-0.4%) rotate(-83deg) scale(1.012,1) rotate(82.98deg)",
      },
      "78.29%": {
        transform:
          "translate(0%,0%) rotate(-83deg) scale(1,1) rotate(82.98deg)",
      },
      "100%": {
        transform:
          "translate(0%,0%) rotate(-83deg) scale(1,1) rotate(82.98deg)",
      },
    }),
  },
  chart: {
    animationName: stylex.keyframes({
      "0%": {
        transform: "translate(35.7%,-48.5%) rotate(11.4deg) scale(1.03)",
      },
      "4.65%": {
        transform: "translate(35.8%,-49.1%) rotate(12.6deg) scale(1.029)",
      },
      "10.08%": {
        transform: "translate(35.6%,-47.3%) rotate(13.2deg) scale(1.03)",
      },
      "15.5%": {
        transform: "translate(35.4%,-44.8%) rotate(12.5deg) scale(1.03)",
      },
      "20.16%": {
        transform: "translate(35.3%,-44.4%) rotate(11.2deg) scale(1.03)",
      },
      "26.36%": {
        transform: "translate(35.6%,-46.8%) rotate(9.9deg) scale(1.03)",
      },
      "31.78%": {
        transform: "translate(35.8%,-49%) rotate(9.8deg) scale(1.029)",
      },
      "34.88%": {
        transform: "translate(35.8%,-49.1%) rotate(10.3deg) scale(1.029)",
      },
      "37.98%": {
        transform: "translate(35.8%,-48.4%) rotate(11.2deg) scale(1.03)",
      },
      "39.53%": {
        transform: "translate(37%,-49.6%) rotate(12.4deg) scale(1.031)",
      },
      "43.41%": {
        transform: "translate(42.1%,-55.4%) rotate(16.6deg) scale(1.036)",
      },
      "44.96%": {
        transform: "translate(42.9%,-56.1%) rotate(17.4deg) scale(1.037)",
      },
      "45.74%": {
        transform: "translate(42.4%,-55.3%) rotate(17.3deg) scale(1.037)",
      },
      "47.29%": {
        transform: "translate(40%,-52.5%) rotate(16.6deg) scale(1.037)",
      },
      "49.61%": {
        transform: "translate(34%,-46%) rotate(14.2deg) scale(1.035)",
      },
      "52.71%": {
        transform: "translate(23.2%,-34.6%) rotate(9.7deg) scale(1.032)",
      },
      "55.81%": {
        transform: "translate(12%,-22%) rotate(5.1deg) scale(1.026)",
      },
      "58.14%": {
        transform: "translate(5.3%,-12.5%) rotate(2.3deg) scale(1.018)",
      },
      "59.69%": {
        transform: "translate(2.2%,-7.4%) rotate(1.1deg) scale(1.013)",
      },
      "60.47%": {
        transform: "translate(1.2%,-5.3%) rotate(0.7deg) scale(1.01)",
      },
      "62.02%": {
        transform: "translate(-0.1%,-2.1%) rotate(0.2deg) scale(1.005)",
      },
      "62.79%": {
        transform: "translate(-0.4%,-1.1%) rotate(0deg) scale(1.003)",
      },
      "65.89%": { transform: "translate(0%,0%)" },
      "67.44%": {
        transform: "translate(-0.2%,-0.4%) rotate(-1.6deg) scale(1.002)",
      },
      "70.54%": { transform: "translate(0%,0%)" },
      "100%": { transform: "translate(0%,0%)" },
    }),
  },
  row: {
    animationName: stylex.keyframes({
      "0%": {
        transform: "translate(-23.6%,56.9%) rotate(-10.7deg) scale(1.067)",
      },
      "7.75%": {
        transform: "translate(-23.5%,53.3%) rotate(-10.7deg) scale(1.066)",
      },
      "17.83%": {
        transform: "translate(-23.7%,59.2%) rotate(-10.7deg) scale(1.067)",
      },
      "18.6%": {
        transform: "translate(-24.3%,59.7%) rotate(-10.9deg) scale(1.067)",
      },
      "19.38%": {
        transform: "translate(-25.7%,60.4%) rotate(-11.3deg) scale(1.067)",
      },
      "22.48%": {
        transform: "translate(-34.4%,63%) rotate(-14.2deg) scale(1.071)",
      },
      "23.26%": {
        transform: "translate(-35.6%,63.2%) rotate(-14.6deg) scale(1.071)",
      },
      "24.03%": {
        transform: "translate(-35.8%,62.9%) rotate(-14.7deg) scale(1.071)",
      },
      "24.81%": {
        transform: "translate(-35.1%,61%) rotate(-14.4deg) scale(1.07)",
      },
      "25.58%": {
        transform: "translate(-33.6%,57.8%) rotate(-13.9deg) scale(1.068)",
      },
      "26.36%": {
        transform: "translate(-31.5%,53.3%) rotate(-13.2deg) scale(1.065)",
      },
      "27.91%": {
        transform: "translate(-26.1%,41.9%) rotate(-11.2deg) scale(1.057)",
      },
      "31.01%": {
        transform: "translate(-13.8%,17.7%) rotate(-6.5deg) scale(1.036)",
      },
      "32.56%": {
        transform: "translate(-9%,9.3%) rotate(-4.5deg) scale(1.026)",
      },
      "34.11%": {
        transform: "translate(-5.8%,4.4%) rotate(-3deg) scale(1.017)",
      },
      "35.66%": {
        transform: "translate(-3.2%,1.9%) rotate(-1.7deg) scale(1.01)",
      },
      "37.21%": {
        transform: "translate(-1.3%,0.7%) rotate(-0.7deg) scale(1.004)",
      },
      "38.76%": {
        transform: "translate(-0.2%,0.1%) rotate(-0.1deg) scale(1.001)",
      },
      "39.53%": { transform: "translate(0%,0%)" },
      "41.09%": {
        transform: "translate(-0.4%,-0.9%) rotate(1.6deg) scale(1.001)",
      },
      "44.96%": { transform: "translate(0%,0%)" },
      "100%": { transform: "translate(0%,0%)" },
    }),
  },
  knob: {
    animationName: stylex.keyframes({
      "0%": { transform: "translate(-77.9%,-7.5%)" },
      "75.19%": { transform: "translate(-77.9%,-7.5%)" },
      "75.97%": { transform: "translate(-76.1%,-7.4%)" },
      "76.74%": { transform: "translate(-65.8%,-6.4%)" },
      "79.07%": { transform: "translate(-13.9%,-1.4%)" },
      "79.84%": { transform: "translate(-2.6%,-0.3%)" },
      "80.62%": { transform: "translate(0%,0%)" },
      "100%": { transform: "translate(0%,0%)" },
    }),
  },
  "track-on": {
    animationName: stylex.keyframes({
      "0%": { opacity: 0 },
      "75.19%": { opacity: 0 },
      "75.97%": { opacity: 0.06 },
      "76.74%": { opacity: 0.2 },
      "79.07%": { opacity: 0.8 },
      "79.84%": { opacity: 0.94 },
      "80.62%": { opacity: 1 },
      "100%": { opacity: 1 },
    }),
  },
  "track-off": {
    animationName: stylex.keyframes({
      "0%": { opacity: 1 },
      "75.19%": { opacity: 1 },
      "75.97%": { opacity: 0.94 },
      "76.74%": { opacity: 0.8 },
      "79.07%": { opacity: 0.2 },
      "79.84%": { opacity: 0.06 },
      "80.62%": { opacity: 0 },
      "100%": { opacity: 0 },
    }),
  },
  "pencil-shadow": {
    animationName: stylex.keyframes({
      "0%": {
        opacity: 0.72,
        transform: "translate(-230.4%,19.7%) rotate(13.4deg) scale(0.974)",
      },
      "4.65%": {
        transform: "translate(-229.7%,19.8%) rotate(15deg) scale(0.975)",
      },
      "5.43%": {
        transform: "translate(-226.7%,20%) rotate(15.1deg) scale(0.975)",
      },
      "6.98%": {
        transform: "translate(-213.9%,21.2%) rotate(14.7deg) scale(0.976)",
      },
      "8.53%": {
        transform: "translate(-194.1%,23%) rotate(13.9deg) scale(0.977)",
      },
      "10.08%": {
        transform: "translate(-168.9%,25.2%) rotate(12.7deg) scale(0.978)",
      },
      "14.73%": {
        transform: "translate(-81.4%,33.1%) rotate(7.8deg) scale(0.982)",
      },
      "16.28%": {
        transform: "translate(-54.6%,35.5%) rotate(6.1deg) scale(0.983)",
      },
      "17.05%": {
        transform: "translate(-42.9%,36.6%) rotate(5.4deg) scale(0.984)",
      },
      "18.6%": {
        transform: "translate(-23.7%,38.3%) rotate(4.2deg) scale(0.985)",
      },
      "19.38%": {
        transform: "translate(-16.9%,38.9%) rotate(3.7deg) scale(0.986)",
      },
      "20.16%": {
        transform: "translate(-12.2%,39.3%) rotate(3.4deg) scale(0.986)",
      },
      "20.93%": {
        transform: "translate(-10%,39.5%) rotate(3.2deg) scale(0.986)",
      },
      "22.48%": {
        opacity: 0.73,
        transform: "translate(-9.7%,39.3%) rotate(3.2deg) scale(0.986)",
      },
      "24.03%": {
        opacity: 0.78,
        transform: "translate(-8.3%,33.9%) rotate(2.4deg) scale(0.988)",
      },
      "27.13%": {
        opacity: 0.94,
        transform: "translate(-2.7%,12.2%) rotate(-0.4deg) scale(0.997)",
      },
      "28.68%": {
        opacity: 0.99,
        transform: "translate(-0.6%,3.6%) rotate(-1deg)",
      },
      "34.11%": { transform: "translate(0.2%,-1.7%) rotate(0.8deg)" },
      "38.76%": { transform: "translate(0.2%,-1.8%) rotate(0.8deg)" },
      "47.29%": { transform: "translate(-0.6%,5%) rotate(-2.2deg)" },
      "51.16%": { transform: "translate(-0.8%,6.5%) rotate(-2.9deg)" },
      "54.26%": { transform: "translate(-0.7%,5.5%) rotate(-2.5deg)" },
      "62.02%": { transform: "translate(0.1%,-1%) rotate(0.4deg)" },
      "65.12%": { transform: "translate(0.3%,-2.3%) rotate(1deg)" },
      "68.99%": { transform: "translate(0.2%,-1.3%) rotate(0.6deg)" },
      "76.74%": { transform: "translate(-0.6%,5.2%) rotate(-2.3deg)" },
      "79.84%": { transform: "translate(-0.8%,6.4%) rotate(-2.9deg)" },
      "83.72%": { transform: "translate(-0.7%,5.4%) rotate(-2.4deg)" },
      "93.02%": { transform: "translate(0.2%,-1.9%) rotate(0.9deg)" },
      "96.12%": { transform: "translate(0.3%,-2.2%) rotate(1deg)" },
      "100%": { opacity: 1, transform: "translate(0%,0%)" },
    }),
  },
  heading: {
    animationName: stylex.keyframes({
      "0%": {
        transform:
          "translate(-38.7%,-12.3%) rotate(4.6deg) scale(0.147,1) rotate(-4.58deg)",
      },
      "4.65%": {
        transform:
          "translate(-38.6%,-12.3%) rotate(4.6deg) scale(0.15,1) rotate(-4.58deg)",
      },
      "5.43%": {
        transform:
          "translate(-38.1%,-12.1%) rotate(4.6deg) scale(0.162,1) rotate(-4.58deg)",
      },
      "6.98%": {
        transform:
          "translate(-35.8%,-11.4%) rotate(4.6deg) scale(0.21,1) rotate(-4.58deg)",
      },
      "8.53%": {
        transform:
          "translate(-32.3%,-10.3%) rotate(4.6deg) scale(0.287,1) rotate(-4.58deg)",
      },
      "10.08%": {
        transform:
          "translate(-27.9%,-8.9%) rotate(4.6deg) scale(0.384,1) rotate(-4.58deg)",
      },
      "14.73%": {
        transform:
          "translate(-12.5%,-4%) rotate(4.6deg) scale(0.722,1) rotate(-4.58deg)",
      },
      "17.05%": {
        transform:
          "translate(-5.8%,-1.8%) rotate(4.6deg) scale(0.872,1) rotate(-4.58deg)",
      },
      "19.38%": {
        transform:
          "translate(-1.2%,-0.4%) rotate(4.6deg) scale(0.972,1) rotate(-4.58deg)",
      },
      "20.93%": {
        transform:
          "translate(0%,0%) rotate(4.6deg) scale(0.999,1) rotate(-4.58deg)",
      },
      "100%": {
        transform:
          "translate(0%,0%) rotate(4.6deg) scale(1,1) rotate(-4.58deg)",
      },
    }),
  },
  "chart-shadow": {
    animationName: stylex.keyframes({
      "0%": {
        opacity: 0.23,
        transform: "translate(27.7%,-36.2%) rotate(11.4deg) scale(1.03)",
      },
      "4.65%": {
        transform: "translate(27.7%,-36.7%) rotate(12.6deg) scale(1.029)",
      },
      "10.08%": {
        transform: "translate(27.6%,-35.3%) rotate(13.2deg) scale(1.03)",
      },
      "15.5%": {
        transform: "translate(27.4%,-33.5%) rotate(12.5deg) scale(1.03)",
      },
      "20.16%": {
        transform: "translate(27.4%,-33.2%) rotate(11.2deg) scale(1.03)",
      },
      "26.36%": {
        transform: "translate(27.5%,-35%) rotate(9.9deg) scale(1.03)",
      },
      "31.78%": {
        transform: "translate(27.7%,-36.6%) rotate(9.8deg) scale(1.029)",
      },
      "34.88%": {
        transform: "translate(27.7%,-36.6%) rotate(10.3deg) scale(1.029)",
      },
      "37.98%": {
        transform: "translate(27.7%,-36.1%) rotate(11.2deg) scale(1.03)",
      },
      "39.53%": {
        transform: "translate(28.7%,-37%) rotate(12.4deg) scale(1.031)",
      },
      "43.41%": {
        transform: "translate(32.6%,-41.3%) rotate(16.6deg) scale(1.036)",
      },
      "44.96%": {
        transform: "translate(33.2%,-41.8%) rotate(17.4deg) scale(1.037)",
      },
      "45.74%": {
        transform: "translate(32.8%,-41.3%) rotate(17.3deg) scale(1.037)",
      },
      "47.29%": {
        transform: "translate(31%,-39.2%) rotate(16.6deg) scale(1.037)",
      },
      "49.61%": {
        transform: "translate(26.3%,-34.3%) rotate(14.2deg) scale(1.035)",
      },
      "51.94%": {
        transform: "translate(20.2%,-28.1%) rotate(10.9deg) scale(1.033)",
      },
      "55.04%": {
        opacity: 0.24,
        transform: "translate(11.3%,-18.8%) rotate(6.2deg) scale(1.028)",
      },
      "56.59%": {
        opacity: 0.31,
        transform: "translate(7.4%,-14%) rotate(4deg) scale(1.024)",
      },
      "58.14%": {
        opacity: 0.43,
        transform: "translate(4.1%,-9.4%) rotate(2.3deg) scale(1.018)",
      },
      "59.69%": {
        transform: "translate(1.7%,-5.5%) rotate(1.1deg) scale(1.013)",
      },
      "60.47%": { transform: "translate(0.9%,-4%) rotate(0.7deg) scale(1.01)" },
      "62.02%": {
        opacity: 0.8,
        transform: "translate(-0.1%,-1.6%) rotate(0.2deg) scale(1.005)",
      },
      "62.79%": {
        transform: "translate(-0.3%,-0.8%) rotate(0deg) scale(1.003)",
      },
      "64.34%": {
        opacity: 0.96,
        transform: "translate(-0.1%,-0.2%) rotate(0deg) scale(1.001)",
      },
      "65.89%": { opacity: 1, transform: "translate(0%,0%)" },
      "67.44%": {
        transform: "translate(-0.2%,-0.3%) rotate(-1.6deg) scale(1.002)",
      },
      "70.54%": { transform: "translate(0%,0%)" },
      "100%": { opacity: 1, transform: "translate(0%,0%)" },
    }),
  },
  "row-shadow": {
    animationName: stylex.keyframes({
      "0%": {
        opacity: 0.24,
        transform: "translate(-21.4%,41.8%) rotate(-10.7deg) scale(1.067)",
      },
      "7.75%": {
        transform: "translate(-21.2%,39.2%) rotate(-10.7deg) scale(1.066)",
      },
      "17.83%": {
        transform: "translate(-21.5%,43.5%) rotate(-10.7deg) scale(1.067)",
      },
      "18.6%": {
        transform: "translate(-22%,43.9%) rotate(-10.9deg) scale(1.067)",
      },
      "19.38%": {
        transform: "translate(-23.3%,44.4%) rotate(-11.3deg) scale(1.067)",
      },
      "22.48%": {
        transform: "translate(-31.1%,46.3%) rotate(-14.2deg) scale(1.071)",
      },
      "23.26%": {
        transform: "translate(-32.2%,46.5%) rotate(-14.6deg) scale(1.071)",
      },
      "24.03%": {
        transform: "translate(-32.4%,46.2%) rotate(-14.7deg) scale(1.071)",
      },
      "24.81%": {
        transform: "translate(-31.7%,44.9%) rotate(-14.4deg) scale(1.07)",
      },
      "25.58%": {
        opacity: 0.24,
        transform: "translate(-30.4%,42.5%) rotate(-13.9deg) scale(1.068)",
      },
      "26.36%": {
        transform: "translate(-28.5%,39.2%) rotate(-13.2deg) scale(1.065)",
      },
      "27.91%": {
        opacity: 0.27,
        transform: "translate(-23.6%,30.8%) rotate(-11.2deg) scale(1.057)",
      },
      "29.46%": {
        opacity: 0.35,
        transform: "translate(-18%,21.4%) rotate(-8.9deg) scale(1.047)",
      },
      "31.01%": {
        opacity: 0.46,
        transform: "translate(-12.5%,13%) rotate(-6.5deg) scale(1.036)",
      },
      "32.56%": {
        transform: "translate(-8.2%,6.9%) rotate(-4.5deg) scale(1.026)",
      },
      "34.11%": {
        opacity: 0.72,
        transform: "translate(-5.3%,3.2%) rotate(-3deg) scale(1.017)",
      },
      "35.66%": {
        transform: "translate(-2.9%,1.4%) rotate(-1.7deg) scale(1.01)",
      },
      "37.21%": {
        opacity: 0.94,
        transform: "translate(-1.2%,0.5%) rotate(-0.7deg) scale(1.004)",
      },
      "38.76%": {
        opacity: 0.99,
        transform: "translate(-0.2%,0.1%) rotate(-0.1deg) scale(1.001)",
      },
      "39.53%": { transform: "translate(0%,0%)" },
      "41.09%": {
        transform: "translate(-0.4%,-0.7%) rotate(1.6deg) scale(1.001)",
      },
      "44.96%": { transform: "translate(0%,0%)" },
      "100%": { opacity: 1, transform: "translate(0%,0%)" },
    }),
  },
  socket: {
    animationName: stylex.keyframes({
      "0%": { opacity: 1, transform: "none" },
      "53.49%": { opacity: 1 },
      "55.04%": { opacity: 0.94, transform: "none" },
      "57.36%": { opacity: 0.67, transform: "scale(0.986)" },
      "61.24%": { opacity: 0.14 },
      "62.79%": { opacity: 0.02 },
      "63.57%": { opacity: 0, transform: "scale(0.894)" },
      "100%": { opacity: 0 },
    }),
  },
  "ember-shadow": {
    animationName: stylex.keyframes({
      "0%": { transform: "translate(-2.7%,0%) scale(0.942)" },
      "4.65%": { transform: "translate(-2.5%,0%) scale(0.943)" },
      "17.83%": { transform: "translate(-2.8%,0%) scale(0.92)" },
      "18.6%": { transform: "translate(-3.4%,0%) scale(0.919)" },
      "19.38%": { transform: "translate(-5.1%,0%) scale(0.917)" },
      "22.48%": { transform: "translate(-14.8%,0%) scale(0.903)" },
      "23.26%": { transform: "translate(-16.1%,0%) scale(0.902)" },
      "24.03%": { transform: "translate(-16.4%,0%) scale(0.904)" },
      "24.81%": { transform: "translate(-15.5%,0%) scale(0.91)" },
      "25.58%": { transform: "translate(-13.8%,0%) scale(0.919)" },
      "26.36%": { transform: "translate(-11.3%,0%) scale(0.932)" },
      "27.91%": { transform: "translate(-4.9%,0%) scale(0.963)" },
      "31.01%": { transform: "translate(9.9%,0%) scale(1.026)" },
      "32.56%": { transform: "translate(15.9%,0%) scale(1.048)" },
      "33.33%": { transform: "translate(18.1%,0%) scale(1.055)" },
      "34.88%": { transform: "translate(21.9%,0%) scale(1.063)" },
      "36.43%": { transform: "translate(24.9%,0%) scale(1.067)" },
      "37.98%": { transform: "translate(26.9%,0%) scale(1.067)" },
      "39.53%": { transform: "translate(27.7%,0%) scale(1.066)" },
      "40.31%": { transform: "translate(27.6%,0%) scale(1.068)" },
      "41.09%": { transform: "translate(26.7%,0%) scale(1.071)" },
      "42.64%": { transform: "translate(23.1%,0%) scale(1.057)" },
      "44.19%": { transform: "translate(17.4%,0%) scale(1.035)" },
      "46.51%": { transform: "translate(7.7%,0%) scale(1.005)" },
      "47.29%": { transform: "translate(4.8%,0%) scale(0.995)" },
      "48.06%": { transform: "translate(2.5%,0%) scale(0.986)" },
      "48.84%": { transform: "translate(0.9%,0%) scale(0.979)" },
      "49.61%": { transform: "translate(0.1%,0%) scale(0.975)" },
      "55.04%": { transform: "translate(0%,0%) scale(0.975)" },
      "67.44%": { transform: "translate(0%,0%) scale(1.002)" },
      "75.19%": { transform: "translate(0%,0%) scale(0.986)" },
      "79.07%": { transform: "translate(0%,0%) scale(0.999)" },
      "84.5%": { transform: "translate(0%,0%) scale(0.974)" },
      "94.57%": { transform: "translate(0%,0%)" },
      "100%": { transform: "translate(0%,0%)" },
    }),
  },
  "evergreen-shadow": {
    animationName: stylex.keyframes({
      "0%": { transform: "translate(-2.3%,0%) scale(1.079)" },
      "4.65%": { transform: "translate(-3%,0%) scale(1.074)" },
      "10.08%": { transform: "translate(-3.4%,0%) scale(1.055)" },
      "17.83%": { transform: "translate(-2.9%,0%) scale(1.035)" },
      "21.71%": { transform: "translate(-2.3%,0%) scale(1.041)" },
      "28.68%": { transform: "translate(-1.4%,0%) scale(1.069)" },
      "33.33%": { transform: "translate(-1.5%,0%) scale(1.082)" },
      "37.98%": { transform: "translate(-2.1%,0%) scale(1.079)" },
      "39.53%": { transform: "translate(-1.7%,0%) scale(1.08)" },
      "43.41%": { transform: "translate(0.5%,0%) scale(1.087)" },
      "44.96%": { transform: "translate(0.8%,0%) scale(1.085)" },
      "47.29%": { transform: "translate(-1.2%,0%) scale(1.071)" },
      "49.61%": { transform: "translate(-4.9%,0%) scale(1.051)" },
      "51.94%": { transform: "translate(-9.9%,0%) scale(1.03)" },
      "56.59%": { transform: "translate(-21.6%,0%) scale(0.987)" },
      "58.91%": { transform: "translate(-26.3%,0%) scale(0.966)" },
      "61.24%": { transform: "translate(-29.1%,0%) scale(0.951)" },
      "62.79%": { transform: "translate(-29.8%,0%) scale(0.946)" },
      "66.67%": { transform: "translate(-29.5%,0%) scale(0.952)" },
      "67.44%": { transform: "translate(-29%,0%) scale(0.958)" },
      "68.22%": { transform: "translate(-27.9%,0%) scale(0.96)" },
      "68.99%": { transform: "translate(-26.1%,0%) scale(0.962)" },
      "70.54%": { transform: "translate(-20.9%,0%) scale(0.969)" },
      "72.87%": { transform: "translate(-11.3%,0%) scale(0.99)" },
      "74.42%": { transform: "translate(-5.3%,0%) scale(1.003)" },
      "75.19%": { transform: "translate(-3%,0%) scale(1.009)" },
      "75.97%": { transform: "translate(-1.2%,0%) scale(1.015)" },
      "76.74%": { transform: "translate(-0.2%,0%) scale(1.019)" },
      "82.95%": { transform: "translate(0%,0%) scale(1.066)" },
      "88.37%": { transform: "translate(0%,0%) scale(1.032)" },
      "100%": { transform: "translate(0%,0%)" },
    }),
  },
  evergreen: {
    zIndex: 12,
    animationName: stylex.keyframes({
      "0%": { transform: "translate(-2.4%,-14.3%) rotate(-12deg) scale(0.99)" },
      "2.33%": {
        transform: "translate(-2.7%,-14.2%) rotate(-12deg) scale(0.99)",
      },
      "4.65%": {
        transform: "translate(-3%,-13.4%) rotate(-12deg) scale(0.99)",
      },
      "13.95%": {
        transform: "translate(-3.5%,-7.2%) rotate(-12deg) scale(0.99)",
      },
      "17.83%": {
        transform: "translate(-3%,-6.2%) rotate(-12deg) scale(0.99)",
      },
      "21.71%": {
        transform: "translate(-2.3%,-7.3%) rotate(-12deg) scale(0.99)",
      },
      "29.46%": {
        transform: "translate(-1.4%,-13.1%) rotate(-12deg) scale(0.99)",
      },
      "32.56%": {
        transform: "translate(-1.5%,-14.6%) rotate(-12deg) scale(0.99)",
      },
      "34.88%": {
        transform: "translate(-1.7%,-15%) rotate(-12deg) scale(0.99)",
      },
      "38.76%": {
        transform: "translate(-2%,-14.3%) rotate(-12deg) scale(0.99)",
      },
      "43.41%": {
        transform: "translate(0.5%,-15.8%) rotate(-12deg) scale(0.991)",
      },
      "44.96%": {
        transform: "translate(0.8%,-15.4%) rotate(-12deg) scale(0.991)",
      },
      "47.29%": {
        transform: "translate(-1.2%,-12.8%) rotate(-11.5deg) scale(0.993)",
      },
      "49.61%": {
        transform: "translate(-5%,-9.4%) rotate(-10.5deg) scale(0.996)",
      },
      "51.94%": {
        transform: "translate(-10.1%,-5.6%) rotate(-9.2deg) scale(1.001)",
      },
      "56.59%": {
        transform: "translate(-22.1%,2.2%) rotate(-6.3deg) scale(1.012)",
      },
      "58.91%": {
        transform: "translate(-26.9%,6.1%) rotate(-5.1deg) scale(1.017)",
      },
      "61.24%": {
        transform: "translate(-29.8%,8.9%) rotate(-4.3deg) scale(1.021)",
      },
      "62.79%": {
        transform: "translate(-30.5%,9.9%) rotate(-4deg) scale(1.022)",
      },
      "65.89%": {
        transform: "translate(-30.3%,9.8%) rotate(-4deg) scale(1.022)",
      },
      "67.44%": {
        transform: "translate(-29.7%,7.6%) rotate(-3.9deg) scale(1.021)",
      },
      "68.22%": {
        transform: "translate(-28.5%,7.2%) rotate(-3.6deg) scale(1.02)",
      },
      "68.99%": {
        transform: "translate(-26.7%,6.9%) rotate(-3.2deg) scale(1.017)",
      },
      "70.54%": {
        transform: "translate(-21.4%,5.6%) rotate(-1.9deg) scale(1.01)",
      },
      "72.87%": {
        transform: "translate(-11.5%,1.9%) rotate(0.4deg) scale(1.002)",
      },
      "74.42%": { transform: "translate(-5.5%,-0.6%) rotate(1.8deg)" },
      "75.19%": { transform: "translate(-3%,-1.7%) rotate(2.3deg)" },
      "75.97%": { transform: "translate(-1.2%,-2.7%) rotate(2.7deg)" },
      "76.74%": { transform: "translate(-0.2%,-3.6%) rotate(3deg)" },
      "78.29%": { transform: "translate(0%,-5.7%) rotate(3deg)" },
      "80.62%": { transform: "translate(0%,-9.8%) rotate(3deg)" },
      "82.17%": { transform: "translate(0%,-11.8%) rotate(3deg)" },
      "82.95%": { transform: "translate(0%,-12.2%) rotate(3deg)" },
      "83.72%": { transform: "translate(0%,-12.1%) rotate(3deg)" },
      "84.5%": { transform: "translate(0%,-11.4%) rotate(3deg)" },
      "88.37%": { transform: "translate(0%,-5.8%) rotate(3deg)" },
      "100%": { transform: "translate(0%,0%) rotate(3deg)" },
    }),
  },
  ember: {
    zIndex: 11,
    animationName: stylex.keyframes({
      "0%": { transform: "translate(-2.9%,11.6%) rotate(7deg)" },
      "4.65%": { transform: "translate(-2.7%,11.4%) rotate(7deg)" },
      "13.95%": { transform: "translate(-2.9%,15.3%) rotate(7deg)" },
      "17.83%": { transform: "translate(-3%,15.9%) rotate(7deg)" },
      "18.6%": { transform: "translate(-3.7%,16.1%) rotate(7deg)" },
      "19.38%": { transform: "translate(-5.5%,16.5%) rotate(7deg)" },
      "22.48%": { transform: "translate(-16%,19.3%) rotate(7deg)" },
      "23.26%": { transform: "translate(-17.5%,19.5%) rotate(7deg)" },
      "24.03%": { transform: "translate(-17.7%,19.1%) rotate(7deg)" },
      "24.81%": { transform: "translate(-16.8%,17.9%) rotate(6.8deg)" },
      "25.58%": { transform: "translate(-14.9%,16%) rotate(6.5deg)" },
      "26.36%": { transform: "translate(-12.3%,13.5%) rotate(6.2deg)" },
      "27.91%": { transform: "translate(-5.3%,7.4%) rotate(5.1deg)" },
      "30.23%": { transform: "translate(6.8%,-2.5%) rotate(2.9deg)" },
      "31.78%": { transform: "translate(14.2%,-7.6%) rotate(1.3deg)" },
      "32.56%": { transform: "translate(17.2%,-9.5%) rotate(0.6deg)" },
      "34.11%": { transform: "translate(21.7%,-11.8%) rotate(-1deg)" },
      "36.43%": { transform: "translate(26.9%,-13.2%) rotate(-2.9deg)" },
      "37.98%": { transform: "translate(29.1%,-13.4%) rotate(-3.7deg)" },
      "39.53%": { transform: "translate(30%,-13.1%) rotate(-4deg)" },
      "40.31%": { transform: "translate(29.8%,-13.6%) rotate(-4deg)" },
      "41.09%": { transform: "translate(28.9%,-14.2%) rotate(-3.8deg)" },
      "41.86%": { transform: "translate(27.3%,-13.1%) rotate(-3.4deg)" },
      "42.64%": { transform: "translate(25%,-11.3%) rotate(-2.7deg)" },
      "43.41%": { transform: "translate(22.2%,-9.1%) rotate(-1.9deg)" },
      "47.29%": { transform: "translate(5.2%,1%) rotate(2.6deg)" },
      "48.06%": { transform: "translate(2.7%,2.7%) rotate(3.3deg)" },
      "48.84%": { transform: "translate(0.9%,4.1%) rotate(3.8deg)" },
      "49.61%": { transform: "translate(0.1%,4.9%) rotate(4deg)" },
      "51.94%": { transform: "translate(0%,5.5%) rotate(4deg)" },
      "55.04%": { transform: "translate(0%,5.1%) rotate(4deg)" },
      "63.57%": { transform: "translate(0%,0.5%) rotate(4deg)" },
      "67.44%": { transform: "translate(0%,-0.4%) rotate(4deg)" },
      "70.54%": { transform: "translate(0%,0.2%) rotate(4deg)" },
      "75.19%": { transform: "translate(0%,2.7%) rotate(4deg)" },
      "75.97%": { transform: "translate(0%,2.6%) rotate(4deg)" },
      "78.29%": { transform: "translate(0%,0%) rotate(4deg)" },
      "79.07%": { transform: "translate(0%,0.2%) rotate(4deg)" },
      "83.72%": { transform: "translate(0%,5.1%) rotate(4deg)" },
      "84.5%": { transform: "translate(0%,5.2%) rotate(4deg)" },
      "94.57%": { transform: "translate(0%,0.1%) rotate(4deg)" },
      "96.9%": { transform: "translate(0%,-0.4%) rotate(4deg)" },
      "100%": { transform: "translate(0%,0%) rotate(4deg)" },
    }),
  },
  ocean: {
    animationName: stylex.keyframes({
      "0%": { transform: "translate(-78.3%,-3.9%) rotate(8deg)" },
      "4.65%": { transform: "translate(-75.3%,-7.2%) rotate(10deg)" },
      "5.43%": { transform: "translate(-73.9%,-7.3%) rotate(10.2deg)" },
      "6.98%": { transform: "translate(-68.9%,-7.1%) rotate(10.2deg)" },
      "7.75%": { transform: "translate(-65.5%,-6.7%) rotate(10.1deg)" },
      "9.3%": { transform: "translate(-57.4%,-5.5%) rotate(9.7deg)" },
      "11.63%": { transform: "translate(-43%,-2.6%) rotate(8.4deg)" },
      "14.73%": { transform: "translate(-23.2%,2.4%) rotate(6deg)" },
      "16.28%": { transform: "translate(-14.4%,4.8%) rotate(4.7deg)" },
      "17.83%": { transform: "translate(-7.3%,6.9%) rotate(3.4deg)" },
      "18.6%": { transform: "translate(-4.6%,7.8%) rotate(2.8deg)" },
      "20.16%": { transform: "translate(-1.1%,8.9%) rotate(1.7deg)" },
      "20.93%": { transform: "translate(-0.6%,9.1%) rotate(1.3deg)" },
      "22.48%": { transform: "translate(-1%,9.1%) rotate(0.6deg)" },
      "24.03%": { transform: "translate(-1.6%,8.1%)" },
      "27.91%": { transform: "translate(-2.3%,2.7%) rotate(-0.9deg)" },
      "31.01%": { transform: "translate(-1.2%,-1.5%) rotate(-0.9deg)" },
      "33.33%": { transform: "translate(-0.2%,-3.6%) rotate(-0.4deg)" },
      "35.66%": { transform: "translate(0.7%,-4.6%) rotate(0.5deg)" },
      "38.76%": { transform: "translate(1.4%,-3.6%) rotate(1.9deg)" },
      "46.51%": { transform: "translate(0.9%,4.8%) rotate(4.8deg)" },
      "48.84%": { transform: "translate(0.4%,6.5%) rotate(5deg)" },
      "50.39%": { transform: "translate(0.2%,6.8%) rotate(4.9deg)" },
      "53.49%": { transform: "translate(-0.1%,5.7%) rotate(4.2deg)" },
      "61.24%": { transform: "translate(0.1%,-2.8%) rotate(0.7deg)" },
      "64.34%": { transform: "translate(0.1%,-4.5%) rotate(-0.4deg)" },
      "65.89%": { transform: "translate(-0.1%,-4.4%) rotate(-0.8deg)" },
      "68.22%": { transform: "translate(-0.5%,-3.1%) rotate(-1deg)" },
      "75.19%": { transform: "translate(-1.6%,4.6%) rotate(0.7deg)" },
      "77.52%": { transform: "translate(-1.5%,6.3%) rotate(1.8deg)" },
      "79.07%": { transform: "translate(-1.3%,6.7%) rotate(2.5deg)" },
      "80.62%": { transform: "translate(-0.9%,6.5%) rotate(3.3deg)" },
      "82.95%": { transform: "translate(-0.1%,5.1%) rotate(4.2deg)" },
      "87.6%": { transform: "translate(1.9%,-0.2%) rotate(5deg)" },
      "89.92%": { transform: "translate(2.6%,-2.6%) rotate(4.8deg)" },
      "92.25%": { transform: "translate(2.8%,-4.1%) rotate(4.2deg)" },
      "93.8%": { transform: "translate(2.7%,-4.4%) rotate(3.6deg)" },
      "96.12%": { transform: "translate(2%,-3.6%) rotate(2.6deg)" },
      "100%": { transform: "translate(0%,0%) rotate(0.8deg)" },
    }),
  },
});

type Pose = (typeof builders)[number];

// The eyes ease between the main changes in direction on the same timeline
// as the props. Only a new gaze needs a viewport point, never a frame loop.
// Each cue gives the fraction of the build, yaw and pitch.
const glances = {
  evergreen: [
    [0, -24, 9],
    [0.3629, -24, -3],
    [0.56989, -24, -1],
    [0.66935, -24, 8],
    [0.77151, -14, 7],
    [0.84409, -6, 8],
  ],
  ember: [
    [0, 23, 2],
    [0.26747, 23, 10],
    [0.40591, 23, 3],
    [0.78226, 23, -2],
    [0.83065, 14, 3],
  ],
  ocean: [
    [0, 21, -6],
    [0.22849, 21, -9],
    [0.78763, 12, -6],
  ],
} as const;

const Builder = ({
  pose,
  moving,
  running,
}: {
  pose: Pose;
  moving: boolean;
  running: boolean;
}) => {
  const frame = useRef<HTMLDivElement>(null);
  const [lookAt, setLookAt] = useState<{ x: number; y: number }>();
  const { palette, yaw, pitch } = pose;
  useEffect(() => {
    const element = frame.current;
    if (element === null) {
      return nothing;
    }
    const look = (horizontal: number, vertical: number) => {
      const box = element.getBoundingClientRect();
      const radians = Math.PI / 180;
      setLookAt({
        x: box.left + box.width * (0.5 + Math.tan(horizontal * radians)),
        y: box.top + box.height * (0.5 - Math.tan(vertical * radians)),
      });
    };
    if (!moving) {
      look(yaw, pitch);
      return nothing;
    }
    const [clock] = element.getAnimations?.() ?? [];
    const progress = Number(clock?.currentTime ?? 0) / firstAppBuildMs;
    const cues = glances[palette];
    const [, x, y] = cues.findLast(([at]) => at <= progress) ?? cues[0];
    look(x, y);
    if (!running) {
      return nothing;
    }
    const timers = cues
      .filter(([at]) => at > progress)
      .map(([at, horizontal, vertical]) =>
        window.setTimeout(
          () => {
            look(horizontal, vertical);
          },
          (at - progress) * firstAppBuildMs
        )
      );
    return () => {
      for (const timer of timers) {
        window.clearTimeout(timer);
      }
    };
  }, [moving, running, palette, yaw, pitch]);
  return (
    <div
      ref={frame}
      {...stylex.props(
        styles.frame,
        boxes[palette],
        moving && styles.moving,
        moving && paths[palette]
      )}
    >
      <AgentOrb live palette={palette} lookAt={lookAt} style={styles.fill} />
    </div>
  );
};

export const FirstAppScene = () => {
  const hero = useRef<HTMLDivElement>(null);
  const reduced = useReducedMotion();
  const shown = useTabShown();
  const [phase, setPhase] = useState(() =>
    seen() || reduced || typeof IntersectionObserver === "undefined"
      ? "still"
      : "waiting"
  );
  // Switching to reduced motion during the build also ends this visit's play.
  if (reduced && phase !== "still") {
    setPhase("still");
  }
  const still = reduced || phase === "still";
  const moving = !still && phase !== "finished";
  const running = shown && moving && phase === "playing";
  useEffect(() => {
    const element = hero.current;
    if (element === null || phase !== "waiting" || reduced) {
      return nothing;
    }
    let active = true;
    let deadline: number | undefined;
    const play = async () => {
      deadline = window.setTimeout(() => {
        active = false;
        setPhase("still");
      }, 5000);
      try {
        await Promise.all(
          [...element.querySelectorAll("img")].map(async (image) => {
            await image.decode();
          })
        );
        if (active) {
          setPhase("playing");
        }
      } catch {
        if (active) {
          setPhase("still");
        }
      }
      window.clearTimeout(deadline);
    };
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting === true) {
        observer.disconnect();
        void play();
      }
    });
    observer.observe(element);
    return () => {
      active = false;
      window.clearTimeout(deadline);
      observer.disconnect();
    };
  }, [phase, reduced]);
  // A suppressed CSS animation may never send animationend. Count only
  // visible time, with a little room for the browser to paint the last frame.
  const elapsed = useRef(0);
  useEffect(() => {
    if (!running) {
      return nothing;
    }
    const start = performance.now();
    const timer = window.setTimeout(
      () => {
        setPhase("finished");
      },
      firstAppBuildMs - elapsed.current + 200
    );
    return () => {
      window.clearTimeout(timer);
      elapsed.current += performance.now() - start;
    };
  }, [running]);

  useEffect(() => {
    if (!running && phase !== "finished" && !still) {
      return;
    }
    try {
      sessionStorage.setItem(visit, "1");
    } catch {
      // Storage can be blocked. The mounted scene still plays only once.
    }
  }, [phase, running, still]);

  return (
    <div
      aria-hidden="true"
      ref={hero}
      data-slot="first-run-hero"
      {...stylex.props(styles.scene, running && styles.running)}
    >
      {builders.map((pose) => (
        <Builder
          key={pose.palette}
          pose={pose}
          moving={moving}
          running={running}
        />
      ))}
      {still ? (
        <img
          alt=""
          src="/first-run/builders/built.webp"
          width={920}
          height={504}
          {...stylex.props(styles.plate)}
        />
      ) : (
        layers.map(({ name, width, height, temporary }) =>
          temporary && !moving ? null : (
            <img
              key={name}
              alt=""
              src={`/first-run/builders/${name}.webp`}
              width={width}
              height={height}
              onAnimationEnd={
                name === "pencil"
                  ? () => {
                      setPhase("finished");
                    }
                  : undefined
              }
              {...stylex.props(
                styles.layer,
                boxes[name],
                moving && name !== "screen" && styles.moving,
                moving && name !== "screen" && paths[name]
              )}
            />
          )
        )
      )}
    </div>
  );
};
