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
    animationDuration: "3.72s",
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
    transformOrigin: "50% 50%",
  },
  "track-off": {
    left: "58.0435%",
    top: "66.8651%",
    width: "11.1957%",
    zIndex: 18,
    transformOrigin: "50% 50%",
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
    transformOrigin: "50% 50%",
  },
  screen: {
    left: "8.8043%",
    top: "21.2302%",
    width: "75.2174%",
    zIndex: 10,
    transformOrigin: "50% 50%",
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
        transform: "translate(-105.61%,7.54%) rotate(13.39deg) scale(0.9735)",
      },
      "4.651%": {
        transform: "translate(-105.3%,7.56%) rotate(15.01deg) scale(0.9747)",
      },
      "5.426%": {
        transform: "translate(-103.89%,7.67%) rotate(15.05deg) scale(0.9749)",
      },
      "6.977%": {
        transform: "translate(-98.06%,8.11%) rotate(14.73deg) scale(0.9756)",
      },
      "8.527%": {
        transform: "translate(-88.95%,8.79%) rotate(13.93deg) scale(0.9766)",
      },
      "10.078%": {
        transform: "translate(-77.43%,9.66%) rotate(12.72deg) scale(0.9777)",
      },
      "14.729%": {
        transform: "translate(-37.29%,12.67%) rotate(7.77deg) scale(0.9819)",
      },
      "16.279%": {
        transform: "translate(-25.04%,13.59%) rotate(6.13deg) scale(0.9834)",
      },
      "17.054%": {
        transform: "translate(-19.64%,13.99%) rotate(5.4deg) scale(0.9841)",
      },
      "18.605%": {
        transform: "translate(-10.88%,14.65%) rotate(4.18deg) scale(0.9852)",
      },
      "19.38%": {
        transform: "translate(-7.75%,14.89%) rotate(3.73deg) scale(0.9857)",
      },
      "20.155%": {
        transform: "translate(-5.61%,15.05%) rotate(3.41deg) scale(0.9859)",
      },
      "20.93%": {
        transform: "translate(-4.57%,15.12%) rotate(3.23deg) scale(0.9861)",
      },
      "22.481%": {
        transform: "translate(-4.47%,15.05%) rotate(3.16deg) scale(0.9862)",
      },
      "24.031%": {
        transform: "translate(-3.8%,12.98%) rotate(2.35deg) scale(0.9884)",
      },
      "27.132%": {
        transform: "translate(-1.22%,4.69%) rotate(-0.38deg) scale(0.9968)",
      },
      "28.682%": {
        transform: "translate(-0.26%,1.37%) rotate(-0.99deg) scale(0.9996)",
      },
      "34.108%": {
        transform: "translate(0.1%,-0.66%) rotate(0.78deg) scale(1)",
      },
      "38.76%": { transform: "translate(0.1%,-0.7%) rotate(0.81deg) scale(1)" },
      "47.287%": {
        transform: "translate(-0.28%,1.93%) rotate(-2.25deg) scale(1)",
      },
      "51.163%": {
        transform: "translate(-0.36%,2.47%) rotate(-2.88deg) scale(1)",
      },
      "54.264%": {
        transform: "translate(-0.31%,2.11%) rotate(-2.46deg) scale(1)",
      },
      "62.016%": {
        transform: "translate(0.05%,-0.37%) rotate(0.44deg) scale(1)",
      },
      "65.116%": {
        transform: "translate(0.13%,-0.87%) rotate(1.02deg) scale(1)",
      },
      "68.992%": {
        transform: "translate(0.07%,-0.5%) rotate(0.58deg) scale(1)",
      },
      "76.744%": {
        transform: "translate(-0.29%,1.99%) rotate(-2.32deg) scale(1)",
      },
      "79.845%": {
        transform: "translate(-0.36%,2.46%) rotate(-2.87deg) scale(1)",
      },
      "83.721%": {
        transform: "translate(-0.3%,2.05%) rotate(-2.39deg) scale(1)",
      },
      "93.023%": {
        transform: "translate(0.11%,-0.74%) rotate(0.86deg) scale(1)",
      },
      "96.124%": {
        transform: "translate(0.12%,-0.84%) rotate(0.97deg) scale(1)",
      },
      "100%": { transform: "translate(0%,0%) rotate(0deg) scale(1)" },
    }),
  },
  "row-grip": {
    animationName: stylex.keyframes({
      "0%": { opacity: 1, transform: "translate(0%,0%) rotate(0deg) scale(1)" },
      "7.752%": {
        opacity: 1,
        transform: "translate(0.95%,-5.43%) rotate(0deg) scale(1)",
      },
      "17.829%": {
        opacity: 1,
        transform: "translate(-0.61%,3.48%) rotate(0deg) scale(1)",
      },
      "18.605%": {
        opacity: 1,
        transform: "translate(-3.8%,5.1%) rotate(0deg) scale(1)",
      },
      "19.38%": {
        opacity: 1,
        transform: "translate(-12.43%,8.33%) rotate(0deg) scale(1)",
      },
      "22.481%": {
        opacity: 1,
        transform: "translate(-63.12%,25.12%) rotate(0deg) scale(1)",
      },
      "23.256%": {
        opacity: 1,
        transform: "translate(-70.41%,27.27%) rotate(0deg) scale(1)",
      },
      "24.031%": {
        opacity: 1,
        transform: "translate(-71.66%,27.06%) rotate(0.04deg) scale(1)",
      },
      "24.806%": {
        opacity: 1,
        transform: "translate(-67.05%,23.02%) rotate(0.31deg) scale(1)",
      },
      "25.581%": {
        opacity: 1,
        transform: "translate(-57.99%,15.6%) rotate(0.82deg) scale(1)",
      },
      "26.357%": {
        opacity: 1,
        transform: "translate(-45.24%,5.36%) rotate(1.55deg) scale(1)",
      },
      "27.907%": {
        opacity: 1,
        transform: "translate(-11.72%,-21.15%) rotate(3.53deg) scale(1)",
      },
      "31.008%": {
        opacity: 1,
        transform: "translate(65.52%,-79.21%) rotate(8.84deg) scale(1)",
      },
      "32.558%": {
        opacity: 1,
        transform: "translate(97.04%,-101%) rotate(11.74deg) scale(1)",
      },
      "34.108%": {
        opacity: 1,
        transform: "translate(118.85%,-115.15%) rotate(14.5deg) scale(1)",
      },
      "36.434%": {
        opacity: 1,
        transform: "translate(144.07%,-127.94%) rotate(17.93deg) scale(1)",
      },
      "37.984%": {
        opacity: 1,
        transform: "translate(154.8%,-132.6%) rotate(19.41deg) scale(1)",
      },
      "39.535%": {
        opacity: 1,
        transform: "translate(159.04%,-134.41%) rotate(20deg) scale(1)",
      },
      "40.31%": {
        opacity: 1,
        transform: "translate(158.21%,-137.39%) rotate(20deg) scale(0.9995)",
      },
      "41.085%": {
        opacity: 1,
        transform: "translate(152.06%,-140.39%) rotate(20deg) scale(0.9761)",
      },
      "41.861%": {
        opacity: 1,
        transform: "translate(140.55%,-135.52%) rotate(20deg) scale(0.9219)",
      },
      "42.636%": {
        opacity: 0.966,
        transform: "translate(124.19%,-126.54%) rotate(20deg) scale(0.843)",
      },
      "43.411%": {
        opacity: 0.874,
        transform: "translate(103.84%,-115.76%) rotate(20deg) scale(0.7455)",
      },
      "46.512%": {
        opacity: 0.259,
        transform: "translate(6.25%,-72.07%) rotate(20deg) scale(0.2905)",
      },
      "47.287%": {
        opacity: 0.126,
        transform: "translate(-15.22%,-61.74%) rotate(20deg) scale(0.1908)",
      },
      "48.062%": {
        opacity: 0.034,
        transform: "translate(-32.88%,-52.79%) rotate(20deg) scale(0.1088)",
      },
      "48.837%": {
        opacity: 0,
        transform: "translate(-45.44%,-45.96%) rotate(20deg) scale(0.0505)",
      },
      "49.612%": {
        opacity: 0,
        transform: "translate(-51.61%,-42%) rotate(20deg) scale(0.0219)",
      },
      "51.938%": {
        opacity: 0,
        transform: "translate(-52.01%,-39.7%) rotate(20deg) scale(0.02)",
      },
      "55.039%": {
        opacity: 0,
        transform: "translate(-52.01%,-41.45%) rotate(20deg) scale(0.02)",
      },
      "63.566%": {
        opacity: 0,
        transform: "translate(-52.01%,-61.13%) rotate(20deg) scale(0.02)",
      },
      "67.442%": {
        opacity: 0,
        transform: "translate(-52.01%,-65.11%) rotate(20deg) scale(0.02)",
      },
      "70.543%": {
        opacity: 0,
        transform: "translate(-52.01%,-62.51%) rotate(20deg) scale(0.02)",
      },
      "75.194%": {
        opacity: 0,
        transform: "translate(-52.01%,-51.68%) rotate(20.04deg) scale(0.02)",
      },
      "75.969%": {
        opacity: 0,
        transform: "translate(-52.01%,-52.27%) rotate(20.04deg) scale(0.02)",
      },
      "78.295%": {
        opacity: 0,
        transform: "translate(-52.01%,-63.36%) rotate(20deg) scale(0.02)",
      },
      "79.07%": {
        opacity: 0,
        transform: "translate(-52.01%,-62.39%) rotate(20deg) scale(0.02)",
      },
      "82.946%": {
        opacity: 0,
        transform: "translate(-52.01%,-43.68%) rotate(20deg) scale(0.02)",
      },
      "84.496%": {
        opacity: 0,
        transform: "translate(-52.01%,-40.85%) rotate(20deg) scale(0.02)",
      },
      "94.574%": {
        opacity: 0,
        transform: "translate(-52.01%,-62.92%) rotate(20deg) scale(0.02)",
      },
      "97.674%": {
        opacity: 0,
        transform: "translate(-52.01%,-65.09%) rotate(20deg) scale(0.02)",
      },
      "100%": {
        opacity: 0,
        transform: "translate(-52.01%,-63.28%) rotate(20deg) scale(0.02)",
      },
    }),
  },
  "chart-grip": {
    animationName: stylex.keyframes({
      "0%": { opacity: 1, transform: "translate(0%,0%) rotate(0deg) scale(1)" },
      "4.651%": {
        opacity: 1,
        transform: "translate(-3.45%,1.11%) rotate(0deg) scale(1)",
      },
      "13.178%": {
        opacity: 1,
        transform: "translate(-5.92%,13.84%) rotate(0deg) scale(1)",
      },
      "17.054%": {
        opacity: 1,
        transform: "translate(-3.91%,16.15%) rotate(0deg) scale(1)",
      },
      "20.93%": {
        opacity: 1,
        transform: "translate(-0.52%,12.63%) rotate(0deg) scale(1)",
      },
      "30.233%": {
        opacity: 1,
        transform: "translate(5.29%,-5.29%) rotate(0deg) scale(1)",
      },
      "34.108%": {
        opacity: 1,
        transform: "translate(4.08%,-5.93%) rotate(0deg) scale(1)",
      },
      "37.984%": {
        opacity: 1,
        transform: "translate(1.14%,-0.31%) rotate(0deg) scale(1)",
      },
      "39.535%": {
        opacity: 1,
        transform: "translate(3.56%,-0.87%) rotate(0deg) scale(1)",
      },
      "43.411%": {
        opacity: 1,
        transform: "translate(15.62%,-9.08%) rotate(0deg) scale(1)",
      },
      "44.961%": {
        opacity: 1,
        transform: "translate(16.87%,-9.37%) rotate(0.04deg) scale(1.0001)",
      },
      "47.287%": {
        opacity: 1,
        transform: "translate(6.05%,-1.8%) rotate(0.73deg) scale(1.0022)",
      },
      "49.612%": {
        opacity: 1,
        transform: "translate(-15.03%,9.11%) rotate(2.08deg) scale(1.0065)",
      },
      "51.938%": {
        opacity: 1,
        transform: "translate(-43.68%,21.18%) rotate(3.87deg) scale(1.012)",
      },
      "54.264%": {
        opacity: 1,
        transform: "translate(-77%,33.71%) rotate(5.85deg) scale(1.0183)",
      },
      "56.589%": {
        opacity: 1,
        transform: "translate(-109.74%,48.86%) rotate(7.79deg) scale(1.0245)",
      },
      "58.139%": {
        opacity: 1,
        transform: "translate(-128.57%,59.55%) rotate(8.94deg) scale(1.0283)",
      },
      "59.69%": {
        opacity: 1,
        transform: "translate(-143.09%,69.27%) rotate(9.9deg) scale(1.0314)",
      },
      "62.016%": {
        opacity: 1,
        transform: "translate(-155.27%,80.3%) rotate(10.83deg) scale(1.0345)",
      },
      "63.566%": {
        opacity: 1,
        transform: "translate(-156.59%,84.36%) rotate(11deg) scale(1.035)",
      },
      "65.892%": {
        opacity: 1,
        transform: "translate(-155.57%,86.3%) rotate(11deg) scale(1.035)",
      },
      "66.667%": {
        opacity: 1,
        transform: "translate(-154.92%,83.19%) rotate(11deg) scale(1.035)",
      },
      "67.442%": {
        opacity: 1,
        transform: "translate(-151.22%,79.64%) rotate(11deg) scale(1.023)",
      },
      "68.217%": {
        opacity: 1,
        transform: "translate(-140.67%,79.93%) rotate(11deg) scale(0.9807)",
      },
      "68.992%": {
        opacity: 0.98,
        transform: "translate(-123.97%,81.02%) rotate(11deg) scale(0.9131)",
      },
      "69.767%": {
        opacity: 0.926,
        transform: "translate(-102.27%,81.52%) rotate(11deg) scale(0.8262)",
      },
      "70.543%": {
        opacity: 0.844,
        transform: "translate(-76.73%,80.41%) rotate(11deg) scale(0.7256)",
      },
      "72.868%": {
        opacity: 0.5,
        transform: "translate(9.22%,70.99%) rotate(11deg) scale(0.3933)",
      },
      "74.419%": {
        opacity: 0.259,
        transform: "translate(61.19%,63.01%) rotate(11deg) scale(0.195)",
      },
      "75.194%": {
        opacity: 0.156,
        transform: "translate(81.83%,58.99%) rotate(11deg) scale(0.1168)",
      },
      "75.969%": {
        opacity: 0.074,
        transform: "translate(97.18%,55.3%) rotate(10.99deg) scale(0.0588)",
      },
      "76.744%": {
        opacity: 0.02,
        transform: "translate(105.92%,51.88%) rotate(10.97deg) scale(0.0259)",
      },
      "78.295%": {
        opacity: 0,
        transform: "translate(107.45%,42.29%) rotate(11.01deg) scale(0.0202)",
      },
      "81.395%": {
        opacity: 0,
        transform: "translate(107.45%,18.63%) rotate(10.97deg) scale(0.0202)",
      },
      "82.946%": {
        opacity: 0,
        transform: "translate(107.45%,13%) rotate(11.01deg) scale(0.0202)",
      },
      "84.496%": {
        opacity: 0,
        transform: "translate(107.45%,16.75%) rotate(11.01deg) scale(0.0202)",
      },
      "88.372%": {
        opacity: 0,
        transform: "translate(107.45%,41.87%) rotate(11.01deg) scale(0.0202)",
      },
      "100%": {
        opacity: 0,
        transform: "translate(107.45%,68.14%) rotate(10.97deg) scale(0.0202)",
      },
    }),
  },
  helmet: {
    animationName: stylex.keyframes({
      "0%": {
        transform: "translate(-3.86%,26.14%) rotate(-1.03deg) scale(1.0003)",
      },
      "4.651%": {
        transform: "translate(-3.64%,25.73%) rotate(-1.03deg) scale(1.0003)",
      },
      "13.954%": {
        transform: "translate(-3.82%,34.55%) rotate(-1.05deg) scale(1.0004)",
      },
      "17.829%": {
        transform: "translate(-4.03%,35.84%) rotate(-1.05deg) scale(1.0004)",
      },
      "18.605%": {
        transform: "translate(-4.91%,36.19%) rotate(-1.22deg) scale(1.0004)",
      },
      "19.38%": {
        transform: "translate(-7.28%,37.32%) rotate(-1.69deg) scale(1.0005)",
      },
      "22.481%": {
        transform: "translate(-21.26%,43.44%) rotate(-4.5deg) scale(1.0012)",
      },
      "23.256%": {
        transform: "translate(-23.27%,43.86%) rotate(-4.91deg) scale(1.0013)",
      },
      "24.031%": {
        transform: "translate(-23.61%,43.08%) rotate(-4.99deg) scale(1.0014)",
      },
      "24.806%": {
        transform: "translate(-22.34%,40.41%) rotate(-4.8deg) scale(1.0013)",
      },
      "25.581%": {
        transform: "translate(-19.84%,36.12%) rotate(-4.42deg) scale(1.0011)",
      },
      "26.357%": {
        transform: "translate(-16.33%,30.5%) rotate(-3.88deg) scale(1.0009)",
      },
      "27.907%": {
        transform: "translate(-7.09%,16.6%) rotate(-2.47deg) scale(1.0004)",
      },
      "30.233%": {
        transform: "translate(9.06%,-5.53%) rotate(-0.06deg) scale(0.9995)",
      },
      "31.783%": {
        transform: "translate(18.87%,-17.22%) rotate(1.36deg) scale(0.9989)",
      },
      "32.558%": {
        transform: "translate(22.88%,-21.43%) rotate(1.9deg) scale(0.9987)",
      },
      "34.108%": {
        transform: "translate(28.89%,-26.62%) rotate(2.64deg) scale(0.9984)",
      },
      "36.434%": {
        transform: "translate(35.84%,-29.81%) rotate(3.49deg) scale(0.998)",
      },
      "37.984%": {
        transform: "translate(38.8%,-30.19%) rotate(3.86deg) scale(0.9979)",
      },
      "39.535%": {
        transform: "translate(39.97%,-29.58%) rotate(4deg) scale(0.9978)",
      },
      "40.31%": {
        transform: "translate(39.75%,-30.63%) rotate(4deg) scale(0.9978)",
      },
      "41.085%": {
        transform: "translate(38.49%,-31.99%) rotate(3.91deg) scale(0.9979)",
      },
      "41.861%": {
        transform: "translate(36.33%,-29.59%) rotate(3.69deg) scale(0.998)",
      },
      "42.636%": {
        transform: "translate(33.29%,-25.39%) rotate(3.36deg) scale(0.9982)",
      },
      "44.186%": {
        transform: "translate(25.12%,-15.84%) rotate(2.51deg) scale(0.9986)",
      },
      "46.512%": {
        transform: "translate(11.05%,-2.24%) rotate(1.09deg) scale(0.9994)",
      },
      "47.287%": {
        transform: "translate(6.98%,2.21%) rotate(0.68deg) scale(0.9996)",
      },
      "48.062%": {
        transform: "translate(3.63%,6.15%) rotate(0.35deg) scale(0.9998)",
      },
      "48.837%": {
        transform: "translate(1.25%,9.25%) rotate(0.11deg) scale(1)",
      },
      "49.612%": {
        transform: "translate(0.08%,11.11%) rotate(-0.01deg) scale(1)",
      },
      "51.938%": {
        transform: "translate(0%,12.3%) rotate(-0.02deg) scale(1.0001)",
      },
      "55.039%": {
        transform: "translate(0%,11.39%) rotate(-0.02deg) scale(1.0001)",
      },
      "63.566%": { transform: "translate(0%,1.12%) rotate(0deg) scale(1)" },
      "67.442%": { transform: "translate(0%,-0.95%) rotate(0deg) scale(1)" },
      "70.543%": { transform: "translate(0%,0.4%) rotate(0deg) scale(1)" },
      "75.194%": { transform: "translate(0%,6.05%) rotate(-0.01deg) scale(1)" },
      "75.969%": { transform: "translate(0%,5.75%) rotate(-0.01deg) scale(1)" },
      "78.295%": { transform: "translate(0%,-0.04%) rotate(0deg) scale(1)" },
      "79.07%": { transform: "translate(0%,0.47%) rotate(0.09deg) scale(1)" },
      "82.171%": { transform: "translate(0%,8.41%) rotate(3.7deg) scale(1)" },
      "82.946%": { transform: "translate(0%,10.22%) rotate(3.92deg) scale(1)" },
      "84.496%": {
        transform: "translate(0%,11.7%) rotate(2.06deg) scale(1.0001)",
      },
      "86.047%": { transform: "translate(0%,10.51%) rotate(0.05deg) scale(1)" },
      "94.574%": { transform: "translate(0%,0.19%) rotate(0deg) scale(1)" },
      "97.674%": { transform: "translate(0%,-0.94%) rotate(0deg) scale(1)" },
      "100%": { transform: "translate(0%,0%) rotate(0deg) scale(1)" },
    }),
  },
  "bar-3": {
    animationName: stylex.keyframes({
      "0%": {
        transform:
          "translate(129.24%,-58.22%) rotate(-73.4deg) scale(1.0162,1.0295) rotate(83.423deg)",
      },
      "4.651%": {
        transform:
          "translate(129.09%,-58.35%) rotate(-72.13deg) scale(1.0163,1.0294) rotate(83.423deg)",
      },
      "9.302%": {
        transform:
          "translate(128.44%,-56.03%) rotate(-71.55deg) scale(1.0168,1.0296) rotate(83.423deg)",
      },
      "13.954%": {
        transform:
          "translate(127.83%,-53.18%) rotate(-71.96deg) scale(1.0173,1.03) rotate(83.423deg)",
      },
      "17.829%": {
        transform:
          "translate(127.76%,-52.3%) rotate(-72.92deg) scale(1.0175,1.0302) rotate(83.423deg)",
      },
      "20.93%": {
        transform:
          "translate(128.08%,-53.15%) rotate(-73.83deg) scale(1.0172,1.0302) rotate(83.423deg)",
      },
      "25.581%": {
        transform:
          "translate(128.97%,-56.35%) rotate(-74.94deg) scale(1.0165,1.0299) rotate(83.423deg)",
      },
      "31.008%": {
        transform:
          "translate(129.79%,-59.7%) rotate(-75.17deg) scale(1.0158,1.0295) rotate(83.423deg)",
      },
      "34.108%": {
        transform:
          "translate(129.79%,-59.91%) rotate(-74.7deg) scale(1.0158,1.0294) rotate(83.423deg)",
      },
      "37.984%": {
        transform:
          "translate(129.65%,-58.25%) rotate(-73.61deg) scale(1.0163,1.0297) rotate(83.423deg)",
      },
      "39.535%": {
        transform:
          "translate(133.58%,-59.11%) rotate(-72.33deg) scale(1.0176,1.031) rotate(83.423deg)",
      },
      "43.411%": {
        transform:
          "translate(149.88%,-64.36%) rotate(-67.94deg) scale(1.0229,1.036) rotate(83.423deg)",
      },
      "44.961%": {
        transform:
          "translate(152.37%,-64.81%) rotate(-67.03deg) scale(1.0241,1.037) rotate(83.423deg)",
      },
      "46.512%": {
        transform:
          "translate(147.12%,-62.36%) rotate(-67.32deg) scale(1.0245,1.0369) rotate(83.423deg)",
      },
      "47.287%": {
        transform:
          "translate(142.41%,-60.5%) rotate(-67.76deg) scale(1.0246,1.0367) rotate(83.423deg)",
      },
      "48.837%": {
        transform:
          "translate(129.59%,-55.83%) rotate(-69.12deg) scale(1.0248,1.0359) rotate(83.423deg)",
      },
      "51.163%": {
        transform:
          "translate(104.01%,-47.15%) rotate(-72.06deg) scale(1.0244,1.034) rotate(83.423deg)",
      },
      "53.488%": {
        transform:
          "translate(74.18%,-37.35%) rotate(-75.5deg) scale(1.0236,1.0314) rotate(83.423deg)",
      },
      "55.814%": {
        transform:
          "translate(44.78%,-26.54%) rotate(-78.79deg) scale(1.0206,1.0263) rotate(83.423deg)",
      },
      "58.139%": {
        transform:
          "translate(20.58%,-15.56%) rotate(-81.37deg) scale(1.0148,1.0182) rotate(83.423deg)",
      },
      "59.69%": {
        transform:
          "translate(9.16%,-9.35%) rotate(-82.47deg) scale(1.0106,1.0126) rotate(83.423deg)",
      },
      "61.24%": {
        transform:
          "translate(2.06%,-4.61%) rotate(-83.09deg) scale(1.0067,1.0075) rotate(83.423deg)",
      },
      "62.791%": {
        transform:
          "translate(-1.01%,-1.54%) rotate(-83.39deg) scale(1.0033,1.0034) rotate(83.423deg)",
      },
      "63.566%": {
        transform:
          "translate(-0.87%,-0.8%) rotate(-83.42deg) scale(1.0019,1.0019) rotate(83.423deg)",
      },
      "64.341%": {
        transform:
          "translate(-1%,2.02%) rotate(-83.42deg) scale(0.9438,1.0009) rotate(83.423deg)",
      },
      "65.116%": {
        transform:
          "translate(-2.85%,10.84%) rotate(-83.42deg) scale(0.739,1.0002) rotate(83.423deg)",
      },
      "65.892%": {
        transform:
          "translate(-4.67%,18.55%) rotate(-83.42deg) scale(0.5565,1) rotate(83.423deg)",
      },
      "66.667%": {
        transform:
          "translate(-4.63%,18.83%) rotate(-84.19deg) scale(0.5333,1.001) rotate(83.423deg)",
      },
      "67.442%": {
        transform:
          "translate(-4.23%,17.52%) rotate(-85.03deg) scale(0.5461,1.0021) rotate(83.423deg)",
      },
      "68.992%": {
        transform:
          "translate(-3.97%,15.89%) rotate(-84.33deg) scale(0.6003,1.0012) rotate(83.423deg)",
      },
      "70.543%": {
        transform:
          "translate(-3.36%,13.33%) rotate(-83.43deg) scale(0.6812,1) rotate(83.423deg)",
      },
      "72.093%": {
        transform:
          "translate(-2.33%,9.27%) rotate(-83.42deg) scale(0.7786,1) rotate(83.423deg)",
      },
      "74.419%": {
        transform:
          "translate(-0.33%,1.31%) rotate(-83.42deg) scale(0.9686,1) rotate(83.423deg)",
      },
      "75.969%": {
        transform:
          "translate(0.82%,-3.27%) rotate(-83.42deg) scale(1.0781,1) rotate(83.423deg)",
      },
      "76.744%": {
        transform:
          "translate(1.19%,-4.74%) rotate(-83.42deg) scale(1.1133,1) rotate(83.423deg)",
      },
      "77.519%": {
        transform:
          "translate(1.36%,-5.39%) rotate(-83.42deg) scale(1.1289,1) rotate(83.423deg)",
      },
      "78.295%": {
        transform:
          "translate(1.26%,-4.99%) rotate(-83.42deg) scale(1.1192,1) rotate(83.423deg)",
      },
      "80.62%": {
        transform:
          "translate(0.15%,-0.58%) rotate(-83.42deg) scale(1.0139,1) rotate(83.423deg)",
      },
      "81.395%": {
        transform:
          "translate(0%,0%) rotate(-83.42deg) scale(1,1) rotate(83.423deg)",
      },
      "100%": {
        transform:
          "translate(0%,0%) rotate(-83.42deg) scale(1,1) rotate(83.423deg)",
      },
    }),
  },
  "bar-2": {
    animationName: stylex.keyframes({
      "0%": {
        transform:
          "translate(134.93%,-87.02%) rotate(-73.21deg) scale(1.0184,1.0295) rotate(83.203deg)",
      },
      "4.651%": {
        transform:
          "translate(134.68%,-88.25%) rotate(-71.95deg) scale(1.0184,1.0294) rotate(83.203deg)",
      },
      "10.078%": {
        transform:
          "translate(133.79%,-84.99%) rotate(-71.36deg) scale(1.019,1.0297) rotate(83.203deg)",
      },
      "15.504%": {
        transform:
          "translate(133.17%,-80.48%) rotate(-72.11deg) scale(1.0196,1.0301) rotate(83.203deg)",
      },
      "20.155%": {
        transform:
          "translate(133.53%,-79.68%) rotate(-73.41deg) scale(1.0196,1.0302) rotate(83.203deg)",
      },
      "26.357%": {
        transform:
          "translate(134.97%,-83.95%) rotate(-74.86deg) scale(1.0187,1.0298) rotate(83.203deg)",
      },
      "31.783%": {
        transform:
          "translate(135.76%,-87.82%) rotate(-74.9deg) scale(1.0181,1.0295) rotate(83.203deg)",
      },
      "34.884%": {
        transform:
          "translate(135.59%,-88.04%) rotate(-74.34deg) scale(1.0181,1.0294) rotate(83.203deg)",
      },
      "37.984%": {
        transform:
          "translate(135.38%,-86.88%) rotate(-73.42deg) scale(1.0186,1.0297) rotate(83.203deg)",
      },
      "39.535%": {
        transform:
          "translate(139.4%,-89.1%) rotate(-72.14deg) scale(1.0198,1.031) rotate(83.203deg)",
      },
      "43.411%": {
        transform:
          "translate(156.51%,-99.77%) rotate(-67.76deg) scale(1.0247,1.036) rotate(83.203deg)",
      },
      "44.961%": {
        transform:
          "translate(159.16%,-101.12%) rotate(-66.85deg) scale(1.0258,1.037) rotate(83.203deg)",
      },
      "45.736%": {
        transform:
          "translate(157.13%,-99.77%) rotate(-66.89deg) scale(1.026,1.037) rotate(83.203deg)",
      },
      "47.287%": {
        transform:
          "translate(148.33%,-94.68%) rotate(-67.58deg) scale(1.0262,1.0367) rotate(83.203deg)",
      },
      "49.612%": {
        transform:
          "translate(126.02%,-82.77%) rotate(-69.83deg) scale(1.0261,1.0354) rotate(83.203deg)",
      },
      "52.713%": {
        transform:
          "translate(86.08%,-62.24%) rotate(-74.15deg) scale(1.0249,1.0323) rotate(83.203deg)",
      },
      "55.814%": {
        transform:
          "translate(44.65%,-39.35%) rotate(-78.58deg) scale(1.0212,1.0263) rotate(83.203deg)",
      },
      "58.139%": {
        transform:
          "translate(19.93%,-22.43%) rotate(-81.15deg) scale(1.0151,1.0182) rotate(83.203deg)",
      },
      "59.69%": {
        transform:
          "translate(8.46%,-13.19%) rotate(-82.25deg) scale(1.0108,1.0126) rotate(83.203deg)",
      },
      "61.24%": {
        transform:
          "translate(1.46%,-6.35%) rotate(-82.87deg) scale(1.0068,1.0075) rotate(83.203deg)",
      },
      "62.791%": {
        transform:
          "translate(-1.4%,-2.02%) rotate(-83.17deg) scale(1.0033,1.0034) rotate(83.203deg)",
      },
      "63.566%": {
        transform:
          "translate(-1.11%,-1.04%) rotate(-83.2deg) scale(1.002,1.0019) rotate(83.203deg)",
      },
      "64.341%": {
        transform:
          "translate(-0.98%,1.76%) rotate(-83.2deg) scale(0.9438,1.0009) rotate(83.203deg)",
      },
      "65.116%": {
        transform:
          "translate(-2.3%,10.11%) rotate(-83.2deg) scale(0.7387,1.0002) rotate(83.203deg)",
      },
      "65.892%": {
        transform:
          "translate(-3.68%,17.36%) rotate(-83.2deg) scale(0.5562,1) rotate(83.203deg)",
      },
      "66.667%": {
        transform:
          "translate(-3.53%,17.93%) rotate(-83.97deg) scale(0.5338,1.001) rotate(83.203deg)",
      },
      "67.442%": {
        transform:
          "translate(-3.05%,16.89%) rotate(-84.81deg) scale(0.5516,1.0021) rotate(83.203deg)",
      },
      "68.992%": {
        transform:
          "translate(-2.82%,14.3%) rotate(-84.11deg) scale(0.6249,1.0012) rotate(83.203deg)",
      },
      "70.543%": {
        transform:
          "translate(-2.2%,10.37%) rotate(-83.22deg) scale(0.7347,1) rotate(83.203deg)",
      },
      "73.643%": {
        transform:
          "translate(0.23%,-1.09%) rotate(-83.2deg) scale(1.0279,1) rotate(83.203deg)",
      },
      "74.419%": {
        transform:
          "translate(0.69%,-3.26%) rotate(-83.2deg) scale(1.0832,1) rotate(83.203deg)",
      },
      "75.194%": {
        transform:
          "translate(0.99%,-4.66%) rotate(-83.2deg) scale(1.119,1) rotate(83.203deg)",
      },
      "75.969%": {
        transform:
          "translate(1.07%,-5.06%) rotate(-83.2deg) scale(1.1292,1) rotate(83.203deg)",
      },
      "76.744%": {
        transform:
          "translate(0.94%,-4.42%) rotate(-83.2deg) scale(1.1131,1) rotate(83.203deg)",
      },
      "79.07%": {
        transform:
          "translate(0.11%,-0.51%) rotate(-83.2deg) scale(1.0129,1) rotate(83.203deg)",
      },
      "79.845%": {
        transform:
          "translate(0%,0%) rotate(-83.2deg) scale(1,1) rotate(83.203deg)",
      },
      "100%": {
        transform:
          "translate(0%,0%) rotate(-83.2deg) scale(1,1) rotate(83.203deg)",
      },
    }),
  },
  "bar-1": {
    animationName: stylex.keyframes({
      "0%": {
        transform:
          "translate(138.01%,-143.57%) rotate(-73.02deg) scale(1.0206,1.0295) rotate(82.985deg)",
      },
      "3.101%": {
        transform:
          "translate(137.84%,-146.55%) rotate(-72.13deg) scale(1.0205,1.0294) rotate(82.985deg)",
      },
      "6.202%": {
        transform:
          "translate(137.4%,-146.61%) rotate(-71.46deg) scale(1.0206,1.0294) rotate(82.985deg)",
      },
      "12.403%": {
        transform:
          "translate(136.25%,-139.5%) rotate(-71.34deg) scale(1.0214,1.0299) rotate(82.985deg)",
      },
      "17.054%": {
        transform:
          "translate(136.03%,-133.7%) rotate(-72.32deg) scale(1.0218,1.0302) rotate(82.985deg)",
      },
      "20.155%": {
        transform:
          "translate(136.48%,-132.44%) rotate(-73.22deg) scale(1.0218,1.0302) rotate(82.985deg)",
      },
      "24.031%": {
        transform:
          "translate(137.54%,-134.44%) rotate(-74.25deg) scale(1.0214,1.03) rotate(82.985deg)",
      },
      "29.457%": {
        transform:
          "translate(138.92%,-140.58%) rotate(-74.86deg) scale(1.0206,1.0296) rotate(82.985deg)",
      },
      "33.333%": {
        transform:
          "translate(139.06%,-143.44%) rotate(-74.47deg) scale(1.0204,1.0294) rotate(82.985deg)",
      },
      "37.984%": {
        transform:
          "translate(138.5%,-143.1%) rotate(-73.23deg) scale(1.0208,1.0297) rotate(82.985deg)",
      },
      "39.535%": {
        transform:
          "translate(142.53%,-147.99%) rotate(-71.95deg) scale(1.0219,1.031) rotate(82.985deg)",
      },
      "43.411%": {
        transform:
          "translate(160.19%,-169.32%) rotate(-67.58deg) scale(1.0265,1.036) rotate(82.985deg)",
      },
      "44.186%": {
        transform:
          "translate(162.47%,-171.88%) rotate(-66.98deg) scale(1.0272,1.0367) rotate(82.985deg)",
      },
      "44.961%": {
        transform:
          "translate(162.96%,-172.46%) rotate(-66.67deg) scale(1.0276,1.037) rotate(82.985deg)",
      },
      "45.736%": {
        transform:
          "translate(160.8%,-170.37%) rotate(-66.71deg) scale(1.0277,1.037) rotate(82.985deg)",
      },
      "47.287%": {
        transform:
          "translate(151.41%,-161.83%) rotate(-67.4deg) scale(1.0279,1.0367) rotate(82.985deg)",
      },
      "49.612%": {
        transform:
          "translate(127.75%,-141.02%) rotate(-69.65deg) scale(1.0274,1.0354) rotate(82.985deg)",
      },
      "51.938%": {
        transform:
          "translate(96.94%,-114.19%) rotate(-72.81deg) scale(1.0263,1.0332) rotate(82.985deg)",
      },
      "55.039%": {
        transform:
          "translate(53.24%,-74.68%) rotate(-77.34deg) scale(1.0233,1.0284) rotate(82.985deg)",
      },
      "56.589%": {
        transform:
          "translate(34.24%,-54.48%) rotate(-79.34deg) scale(1.0198,1.0238) rotate(82.985deg)",
      },
      "58.139%": {
        transform:
          "translate(18.67%,-35.91%) rotate(-80.94deg) scale(1.0155,1.0182) rotate(82.985deg)",
      },
      "59.69%": {
        transform:
          "translate(7.42%,-20.72%) rotate(-82.04deg) scale(1.0109,1.0126) rotate(82.985deg)",
      },
      "61.24%": {
        transform:
          "translate(0.72%,-9.76%) rotate(-82.65deg) scale(1.0068,1.0075) rotate(82.985deg)",
      },
      "62.791%": {
        transform:
          "translate(-1.81%,-2.97%) rotate(-82.95deg) scale(1.0033,1.0034) rotate(82.985deg)",
      },
      "63.566%": {
        transform:
          "translate(-1.36%,-1.5%) rotate(-82.98deg) scale(1.0019,1.0019) rotate(82.985deg)",
      },
      "64.341%": {
        transform:
          "translate(-0.92%,1.21%) rotate(-82.98deg) scale(0.9437,1.0009) rotate(82.985deg)",
      },
      "65.116%": {
        transform:
          "translate(-1.52%,8.5%) rotate(-82.98deg) scale(0.7385,1.0002) rotate(82.985deg)",
      },
      "65.892%": {
        transform:
          "translate(-2.31%,14.72%) rotate(-82.99deg) scale(0.5558,1) rotate(82.985deg)",
      },
      "66.667%": {
        transform:
          "translate(-2.04%,15.87%) rotate(-83.75deg) scale(0.5348,1.001) rotate(82.985deg)",
      },
      "67.442%": {
        transform:
          "translate(-1.5%,15.48%) rotate(-84.58deg) scale(0.5612,1.0021) rotate(82.985deg)",
      },
      "68.217%": {
        transform:
          "translate(-1.4%,13.87%) rotate(-84.4deg) scale(0.6066,1.0019) rotate(82.985deg)",
      },
      "68.992%": {
        transform:
          "translate(-1.34%,11.35%) rotate(-83.88deg) scale(0.6732,1.0012) rotate(82.985deg)",
      },
      "70.543%": {
        transform:
          "translate(-0.78%,5%) rotate(-83deg) scale(0.8494,1) rotate(82.985deg)",
      },
      "72.093%": {
        transform:
          "translate(0.12%,-0.79%) rotate(-82.98deg) scale(1.0237,1) rotate(82.985deg)",
      },
      "72.868%": {
        transform:
          "translate(0.46%,-2.91%) rotate(-82.98deg) scale(1.0877,1) rotate(82.985deg)",
      },
      "73.643%": {
        transform:
          "translate(0.65%,-4.12%) rotate(-82.98deg) scale(1.1244,1) rotate(82.985deg)",
      },
      "74.419%": {
        transform:
          "translate(0.66%,-4.21%) rotate(-82.98deg) scale(1.127,1) rotate(82.985deg)",
      },
      "75.194%": {
        transform:
          "translate(0.56%,-3.54%) rotate(-82.98deg) scale(1.1068,1) rotate(82.985deg)",
      },
      "77.519%": {
        transform:
          "translate(0.06%,-0.4%) rotate(-82.99deg) scale(1.0121,1) rotate(82.985deg)",
      },
      "78.295%": {
        transform:
          "translate(0%,0%) rotate(-82.98deg) scale(1.0001,1) rotate(82.985deg)",
      },
      "100%": {
        transform:
          "translate(0%,0%) rotate(-82.98deg) scale(1,1) rotate(82.985deg)",
      },
    }),
  },
  chart: {
    animationName: stylex.keyframes({
      "0%": {
        transform: "translate(35.74%,-48.48%) rotate(11.42deg) scale(1.0295)",
      },
      "4.651%": {
        transform: "translate(35.8%,-49.12%) rotate(12.61deg) scale(1.0294)",
      },
      "10.078%": {
        transform: "translate(35.62%,-47.29%) rotate(13.16deg) scale(1.0297)",
      },
      "15.504%": {
        transform: "translate(35.38%,-44.82%) rotate(12.48deg) scale(1.0301)",
      },
      "20.155%": {
        transform: "translate(35.34%,-44.42%) rotate(11.24deg) scale(1.0302)",
      },
      "26.357%": {
        transform: "translate(35.58%,-46.84%) rotate(9.86deg) scale(1.0298)",
      },
      "31.783%": {
        transform: "translate(35.78%,-48.98%) rotate(9.82deg) scale(1.0295)",
      },
      "34.884%": {
        transform: "translate(35.79%,-49.08%) rotate(10.35deg) scale(1.0294)",
      },
      "37.984%": {
        transform: "translate(35.83%,-48.41%) rotate(11.22deg) scale(1.0297)",
      },
      "39.535%": {
        transform: "translate(37.04%,-49.6%) rotate(12.43deg) scale(1.031)",
      },
      "43.411%": {
        transform: "translate(42.07%,-55.35%) rotate(16.55deg) scale(1.036)",
      },
      "44.961%": {
        transform: "translate(42.88%,-56.06%) rotate(17.4deg) scale(1.037)",
      },
      "45.736%": {
        transform: "translate(42.36%,-55.31%) rotate(17.34deg) scale(1.037)",
      },
      "47.287%": {
        transform: "translate(40%,-52.5%) rotate(16.6deg) scale(1.0367)",
      },
      "49.612%": {
        transform: "translate(33.98%,-45.95%) rotate(14.25deg) scale(1.0354)",
      },
      "52.713%": {
        transform: "translate(23.17%,-34.64%) rotate(9.74deg) scale(1.0323)",
      },
      "55.814%": {
        transform: "translate(11.96%,-21.96%) rotate(5.06deg) scale(1.0263)",
      },
      "58.139%": {
        transform: "translate(5.3%,-12.55%) rotate(2.29deg) scale(1.0182)",
      },
      "59.69%": {
        transform: "translate(2.24%,-7.38%) rotate(1.07deg) scale(1.0126)",
      },
      "60.465%": {
        transform: "translate(1.18%,-5.32%) rotate(0.68deg) scale(1.0099)",
      },
      "62.016%": {
        transform: "translate(-0.14%,-2.15%) rotate(0.15deg) scale(1.0052)",
      },
      "62.791%": {
        transform: "translate(-0.37%,-1.14%) rotate(0.03deg) scale(1.0034)",
      },
      "65.892%": { transform: "translate(0%,0%) rotate(0deg) scale(1)" },
      "67.442%": {
        transform: "translate(-0.21%,-0.43%) rotate(-1.57deg) scale(1.0021)",
      },
      "70.543%": { transform: "translate(0%,0%) rotate(-0.01deg) scale(1)" },
      "100%": { transform: "translate(0%,0%) rotate(0deg) scale(1)" },
    }),
  },
  row: {
    animationName: stylex.keyframes({
      "0%": {
        transform: "translate(-23.64%,56.9%) rotate(-10.68deg) scale(1.0665)",
      },
      "7.752%": {
        transform: "translate(-23.49%,53.34%) rotate(-10.69deg) scale(1.0663)",
      },
      "17.829%": {
        transform: "translate(-23.73%,59.18%) rotate(-10.68deg) scale(1.0666)",
      },
      "18.605%": {
        transform: "translate(-24.27%,59.73%) rotate(-10.85deg) scale(1.0668)",
      },
      "19.38%": {
        transform: "translate(-25.73%,60.43%) rotate(-11.33deg) scale(1.0674)",
      },
      "22.481%": {
        transform: "translate(-34.37%,63.02%) rotate(-14.19deg) scale(1.0707)",
      },
      "23.256%": {
        transform: "translate(-35.62%,63.21%) rotate(-14.61deg) scale(1.0712)",
      },
      "24.031%": {
        transform: "translate(-35.84%,62.86%) rotate(-14.68deg) scale(1.0711)",
      },
      "24.806%": {
        transform: "translate(-35.09%,61.03%) rotate(-14.42deg) scale(1.07)",
      },
      "25.581%": {
        transform: "translate(-33.6%,57.77%) rotate(-13.89deg) scale(1.0678)",
      },
      "26.357%": {
        transform: "translate(-31.52%,53.32%) rotate(-13.16deg) scale(1.0647)",
      },
      "27.907%": {
        transform: "translate(-26.08%,41.89%) rotate(-11.21deg) scale(1.0566)",
      },
      "31.008%": {
        transform: "translate(-13.84%,17.71%) rotate(-6.55deg) scale(1.0361)",
      },
      "32.558%": {
        transform: "translate(-9.02%,9.32%) rotate(-4.51deg) scale(1.0261)",
      },
      "34.108%": {
        transform: "translate(-5.81%,4.4%) rotate(-2.98deg) scale(1.0171)",
      },
      "35.659%": {
        transform: "translate(-3.21%,1.89%) rotate(-1.68deg) scale(1.0095)",
      },
      "37.209%": {
        transform: "translate(-1.28%,0.67%) rotate(-0.67deg) scale(1.0038)",
      },
      "38.76%": {
        transform: "translate(-0.18%,0.09%) rotate(-0.09deg) scale(1.0005)",
      },
      "39.535%": { transform: "translate(0%,0%) rotate(0deg) scale(1)" },
      "41.085%": {
        transform: "translate(-0.39%,-0.94%) rotate(1.56deg) scale(1.0006)",
      },
      "44.961%": { transform: "translate(0%,0%) rotate(0deg) scale(1)" },
      "100%": { transform: "translate(0%,0%) rotate(0deg) scale(1)" },
    }),
  },
  knob: {
    animationName: stylex.keyframes({
      "0%": { transform: "translate(-77.91%,-7.55%) scale(0.992)" },
      "75.194%": { transform: "translate(-77.91%,-7.55%) scale(0.992)" },
      "75.969%": { transform: "translate(-76.15%,-7.38%) scale(0.9922)" },
      "76.744%": { transform: "translate(-65.78%,-6.37%) scale(0.9932)" },
      "79.07%": { transform: "translate(-13.95%,-1.35%) scale(0.9986)" },
      "79.845%": { transform: "translate(-2.58%,-0.25%) scale(0.9997)" },
      "80.62%": { transform: "translate(0%,0%) scale(1)" },
      "100%": { transform: "translate(0%,0%) scale(1)" },
    }),
  },
  "track-on": {
    animationName: stylex.keyframes({
      "0%": { opacity: 0 },
      "75.194%": { opacity: 0 },
      "75.969%": { opacity: 0.055 },
      "76.744%": { opacity: 0.198 },
      "79.07%": { opacity: 0.802 },
      "79.845%": { opacity: 0.945 },
      "80.62%": { opacity: 1 },
      "100%": { opacity: 1 },
    }),
  },
  "track-off": {
    animationName: stylex.keyframes({
      "0%": { opacity: 1 },
      "75.194%": { opacity: 1 },
      "75.969%": { opacity: 0.945 },
      "76.744%": { opacity: 0.802 },
      "79.07%": { opacity: 0.198 },
      "79.845%": { opacity: 0.055 },
      "80.62%": { opacity: 0 },
      "100%": { opacity: 0 },
    }),
  },
  "pencil-shadow": {
    animationName: stylex.keyframes({
      "0%": {
        opacity: 0.72,
        transform: "translate(-230.43%,19.7%) rotate(13.39deg) scale(0.9735)",
      },
      "4.651%": {
        opacity: 0.72,
        transform: "translate(-229.75%,19.76%) rotate(15.01deg) scale(0.9747)",
      },
      "5.426%": {
        opacity: 0.72,
        transform: "translate(-226.67%,20.04%) rotate(15.05deg) scale(0.9749)",
      },
      "6.977%": {
        opacity: 0.72,
        transform: "translate(-213.95%,21.18%) rotate(14.73deg) scale(0.9756)",
      },
      "8.527%": {
        opacity: 0.72,
        transform: "translate(-194.07%,22.97%) rotate(13.93deg) scale(0.9766)",
      },
      "10.078%": {
        opacity: 0.72,
        transform: "translate(-168.94%,25.22%) rotate(12.72deg) scale(0.9777)",
      },
      "14.729%": {
        opacity: 0.72,
        transform: "translate(-81.35%,33.09%) rotate(7.77deg) scale(0.9819)",
      },
      "16.279%": {
        opacity: 0.72,
        transform: "translate(-54.63%,35.49%) rotate(6.13deg) scale(0.9834)",
      },
      "17.054%": {
        opacity: 0.72,
        transform: "translate(-42.85%,36.55%) rotate(5.4deg) scale(0.9841)",
      },
      "18.605%": {
        opacity: 0.72,
        transform: "translate(-23.74%,38.27%) rotate(4.18deg) scale(0.9852)",
      },
      "19.38%": {
        opacity: 0.72,
        transform: "translate(-16.91%,38.88%) rotate(3.73deg) scale(0.9857)",
      },
      "20.155%": {
        opacity: 0.72,
        transform: "translate(-12.24%,39.3%) rotate(3.41deg) scale(0.9859)",
      },
      "20.93%": {
        opacity: 0.72,
        transform: "translate(-9.98%,39.51%) rotate(3.23deg) scale(0.9861)",
      },
      "22.481%": {
        opacity: 0.728,
        transform: "translate(-9.74%,39.31%) rotate(3.16deg) scale(0.9862)",
      },
      "24.031%": {
        opacity: 0.78,
        transform: "translate(-8.28%,33.92%) rotate(2.35deg) scale(0.9884)",
      },
      "27.132%": {
        opacity: 0.94,
        transform: "translate(-2.65%,12.25%) rotate(-0.38deg) scale(0.9968)",
      },
      "28.682%": {
        opacity: 0.992,
        transform: "translate(-0.57%,3.59%) rotate(-0.99deg) scale(0.9996)",
      },
      "34.108%": {
        opacity: 1,
        transform: "translate(0.21%,-1.74%) rotate(0.78deg) scale(1)",
      },
      "38.76%": {
        opacity: 1,
        transform: "translate(0.22%,-1.82%) rotate(0.81deg) scale(1)",
      },
      "47.287%": {
        opacity: 1,
        transform: "translate(-0.62%,5.04%) rotate(-2.25deg) scale(1)",
      },
      "51.163%": {
        opacity: 1,
        transform: "translate(-0.79%,6.46%) rotate(-2.88deg) scale(1)",
      },
      "54.264%": {
        opacity: 1,
        transform: "translate(-0.67%,5.51%) rotate(-2.46deg) scale(1)",
      },
      "62.016%": {
        opacity: 1,
        transform: "translate(0.12%,-0.98%) rotate(0.44deg) scale(1)",
      },
      "65.116%": {
        opacity: 1,
        transform: "translate(0.28%,-2.28%) rotate(1.02deg) scale(1)",
      },
      "68.992%": {
        opacity: 1,
        transform: "translate(0.16%,-1.3%) rotate(0.58deg) scale(1)",
      },
      "76.744%": {
        opacity: 1,
        transform: "translate(-0.63%,5.19%) rotate(-2.32deg) scale(1)",
      },
      "79.845%": {
        opacity: 1,
        transform: "translate(-0.79%,6.43%) rotate(-2.87deg) scale(1)",
      },
      "83.721%": {
        opacity: 1,
        transform: "translate(-0.66%,5.37%) rotate(-2.39deg) scale(1)",
      },
      "93.023%": {
        opacity: 1,
        transform: "translate(0.23%,-1.94%) rotate(0.86deg) scale(1)",
      },
      "96.124%": {
        opacity: 1,
        transform: "translate(0.27%,-2.19%) rotate(0.97deg) scale(1)",
      },
      "100%": {
        opacity: 1,
        transform: "translate(0%,0%) rotate(0deg) scale(1)",
      },
    }),
  },
  heading: {
    animationName: stylex.keyframes({
      "0%": {
        transform:
          "translate(-38.73%,-12.34%) rotate(4.58deg) scale(0.1471,1) rotate(-4.585deg)",
      },
      "4.651%": {
        transform:
          "translate(-38.61%,-12.31%) rotate(4.58deg) scale(0.1497,1) rotate(-4.585deg)",
      },
      "5.426%": {
        transform:
          "translate(-38.06%,-12.13%) rotate(4.58deg) scale(0.1615,1) rotate(-4.585deg)",
      },
      "6.977%": {
        transform:
          "translate(-35.82%,-11.42%) rotate(4.59deg) scale(0.2104,1) rotate(-4.585deg)",
      },
      "8.527%": {
        transform:
          "translate(-32.31%,-10.3%) rotate(4.58deg) scale(0.2869,1) rotate(-4.585deg)",
      },
      "10.078%": {
        transform:
          "translate(-27.88%,-8.89%) rotate(4.59deg) scale(0.3836,1) rotate(-4.585deg)",
      },
      "14.729%": {
        transform:
          "translate(-12.5%,-3.99%) rotate(4.59deg) scale(0.7222,1) rotate(-4.585deg)",
      },
      "17.054%": {
        transform:
          "translate(-5.77%,-1.84%) rotate(4.59deg) scale(0.8715,1) rotate(-4.585deg)",
      },
      "19.38%": {
        transform:
          "translate(-1.24%,-0.4%) rotate(4.59deg) scale(0.9723,1) rotate(-4.585deg)",
      },
      "20.93%": {
        transform:
          "translate(-0.03%,-0.01%) rotate(4.58deg) scale(0.9993,1) rotate(-4.585deg)",
      },
      "100%": {
        transform:
          "translate(0%,0%) rotate(4.58deg) scale(1,1) rotate(-4.585deg)",
      },
    }),
  },
  "chart-shadow": {
    animationName: stylex.keyframes({
      "0%": {
        opacity: 0.23,
        transform: "translate(27.66%,-36.19%) rotate(11.42deg) scale(1.0295)",
      },
      "4.651%": {
        opacity: 0.23,
        transform: "translate(27.71%,-36.66%) rotate(12.61deg) scale(1.0294)",
      },
      "10.078%": {
        opacity: 0.23,
        transform: "translate(27.57%,-35.3%) rotate(13.16deg) scale(1.0297)",
      },
      "15.504%": {
        opacity: 0.23,
        transform: "translate(27.38%,-33.45%) rotate(12.48deg) scale(1.0301)",
      },
      "20.155%": {
        opacity: 0.23,
        transform: "translate(27.35%,-33.16%) rotate(11.24deg) scale(1.0302)",
      },
      "26.357%": {
        opacity: 0.23,
        transform: "translate(27.54%,-34.96%) rotate(9.86deg) scale(1.0298)",
      },
      "31.783%": {
        opacity: 0.23,
        transform: "translate(27.7%,-36.56%) rotate(9.82deg) scale(1.0295)",
      },
      "34.884%": {
        opacity: 0.23,
        transform: "translate(27.71%,-36.64%) rotate(10.35deg) scale(1.0294)",
      },
      "37.984%": {
        opacity: 0.23,
        transform: "translate(27.74%,-36.14%) rotate(11.22deg) scale(1.0297)",
      },
      "39.535%": {
        opacity: 0.23,
        transform: "translate(28.67%,-37.02%) rotate(12.43deg) scale(1.031)",
      },
      "43.411%": {
        opacity: 0.23,
        transform: "translate(32.57%,-41.32%) rotate(16.55deg) scale(1.036)",
      },
      "44.961%": {
        opacity: 0.23,
        transform: "translate(33.19%,-41.85%) rotate(17.4deg) scale(1.037)",
      },
      "45.736%": {
        opacity: 0.23,
        transform: "translate(32.79%,-41.29%) rotate(17.34deg) scale(1.037)",
      },
      "47.287%": {
        opacity: 0.23,
        transform: "translate(30.96%,-39.19%) rotate(16.6deg) scale(1.0367)",
      },
      "49.612%": {
        opacity: 0.23,
        transform: "translate(26.3%,-34.3%) rotate(14.25deg) scale(1.0354)",
      },
      "51.938%": {
        opacity: 0.23,
        transform: "translate(20.16%,-28.09%) rotate(10.94deg) scale(1.0332)",
      },
      "55.039%": {
        opacity: 0.24,
        transform: "translate(11.3%,-18.85%) rotate(6.16deg) scale(1.0284)",
      },
      "56.589%": {
        opacity: 0.31,
        transform: "translate(7.36%,-13.96%) rotate(4.03deg) scale(1.0238)",
      },
      "58.139%": {
        opacity: 0.43,
        transform: "translate(4.11%,-9.36%) rotate(2.29deg) scale(1.0182)",
      },
      "59.69%": {
        opacity: 0.577,
        transform: "translate(1.73%,-5.51%) rotate(1.07deg) scale(1.0126)",
      },
      "60.465%": {
        opacity: 0.653,
        transform: "translate(0.91%,-3.97%) rotate(0.68deg) scale(1.0099)",
      },
      "62.016%": {
        opacity: 0.8,
        transform: "translate(-0.11%,-1.6%) rotate(0.15deg) scale(1.0052)",
      },
      "62.791%": {
        opacity: 0.865,
        transform: "translate(-0.29%,-0.85%) rotate(0.03deg) scale(1.0034)",
      },
      "64.341%": {
        opacity: 0.963,
        transform: "translate(-0.1%,-0.2%) rotate(0deg) scale(1.0009)",
      },
      "65.892%": {
        opacity: 1,
        transform: "translate(0%,0%) rotate(0deg) scale(1)",
      },
      "67.442%": {
        opacity: 1,
        transform: "translate(-0.17%,-0.32%) rotate(-1.57deg) scale(1.0021)",
      },
      "70.543%": {
        opacity: 1,
        transform: "translate(0%,0%) rotate(-0.01deg) scale(1)",
      },
      "100%": {
        opacity: 1,
        transform: "translate(0%,0%) rotate(0deg) scale(1)",
      },
    }),
  },
  "row-shadow": {
    animationName: stylex.keyframes({
      "0%": {
        opacity: 0.24,
        transform: "translate(-21.39%,41.81%) rotate(-10.68deg) scale(1.0665)",
      },
      "7.752%": {
        opacity: 0.24,
        transform: "translate(-21.25%,39.2%) rotate(-10.69deg) scale(1.0663)",
      },
      "17.829%": {
        opacity: 0.24,
        transform: "translate(-21.47%,43.49%) rotate(-10.68deg) scale(1.0666)",
      },
      "18.605%": {
        opacity: 0.24,
        transform: "translate(-21.96%,43.9%) rotate(-10.85deg) scale(1.0668)",
      },
      "19.38%": {
        opacity: 0.24,
        transform: "translate(-23.28%,44.41%) rotate(-11.33deg) scale(1.0674)",
      },
      "22.481%": {
        opacity: 0.24,
        transform: "translate(-31.1%,46.32%) rotate(-14.19deg) scale(1.0707)",
      },
      "23.256%": {
        opacity: 0.24,
        transform: "translate(-32.23%,46.46%) rotate(-14.61deg) scale(1.0712)",
      },
      "24.031%": {
        opacity: 0.24,
        transform: "translate(-32.43%,46.2%) rotate(-14.68deg) scale(1.0711)",
      },
      "24.806%": {
        opacity: 0.24,
        transform: "translate(-31.74%,44.85%) rotate(-14.42deg) scale(1.07)",
      },
      "25.581%": {
        opacity: 0.24,
        transform: "translate(-30.4%,42.46%) rotate(-13.89deg) scale(1.0678)",
      },
      "26.357%": {
        opacity: 0.24,
        transform: "translate(-28.52%,39.19%) rotate(-13.16deg) scale(1.0647)",
      },
      "27.907%": {
        opacity: 0.269,
        transform: "translate(-23.6%,30.79%) rotate(-11.21deg) scale(1.0566)",
      },
      "29.457%": {
        opacity: 0.346,
        transform: "translate(-17.96%,21.44%) rotate(-8.89deg) scale(1.0467)",
      },
      "31.008%": {
        opacity: 0.457,
        transform: "translate(-12.52%,13.02%) rotate(-6.55deg) scale(1.0361)",
      },
      "32.558%": {
        opacity: 0.587,
        transform: "translate(-8.16%,6.85%) rotate(-4.51deg) scale(1.0261)",
      },
      "34.108%": {
        opacity: 0.72,
        transform: "translate(-5.25%,3.23%) rotate(-2.98deg) scale(1.0171)",
      },
      "35.659%": {
        opacity: 0.841,
        transform: "translate(-2.9%,1.39%) rotate(-1.68deg) scale(1.0095)",
      },
      "37.209%": {
        opacity: 0.937,
        transform: "translate(-1.15%,0.49%) rotate(-0.67deg) scale(1.0038)",
      },
      "38.76%": {
        opacity: 0.992,
        transform: "translate(-0.16%,0.07%) rotate(-0.09deg) scale(1.0005)",
      },
      "39.535%": {
        opacity: 1,
        transform: "translate(0%,0%) rotate(0deg) scale(1)",
      },
      "41.085%": {
        opacity: 1,
        transform: "translate(-0.36%,-0.69%) rotate(1.56deg) scale(1.0006)",
      },
      "44.961%": {
        opacity: 1,
        transform: "translate(0%,0%) rotate(0deg) scale(1)",
      },
      "100%": {
        opacity: 1,
        transform: "translate(0%,0%) rotate(0deg) scale(1)",
      },
    }),
  },
  socket: {
    animationName: stylex.keyframes({
      "0%": { opacity: 1, transform: "scale(1)" },
      "53.488%": { opacity: 1, transform: "scale(1)" },
      "55.039%": { opacity: 0.936, transform: "scale(1)" },
      "57.364%": { opacity: 0.67, transform: "scale(0.9858)" },
      "61.24%": { opacity: 0.135, transform: "scale(0.9272)" },
      "62.791%": { opacity: 0.017, transform: "scale(0.9038)" },
      "63.566%": { opacity: 0, transform: "scale(0.8942)" },
      "65.892%": { opacity: 0, transform: "scale(0.88)" },
      "100%": { opacity: 0, transform: "scale(0.88)" },
    }),
  },
  "ember-shadow": {
    animationName: stylex.keyframes({
      "0%": { transform: "translate(-2.68%,0%) scale(0.9416)" },
      "4.651%": { transform: "translate(-2.52%,0%) scale(0.9425)" },
      "17.829%": { transform: "translate(-2.8%,0%) scale(0.9199)" },
      "18.605%": { transform: "translate(-3.41%,0%) scale(0.9191)" },
      "19.38%": { transform: "translate(-5.06%,0%) scale(0.9166)" },
      "22.481%": { transform: "translate(-14.75%,0%) scale(0.9029)" },
      "23.256%": { transform: "translate(-16.15%,0%) scale(0.902)" },
      "24.031%": { transform: "translate(-16.38%,0%) scale(0.9038)" },
      "24.806%": { transform: "translate(-15.5%,0%) scale(0.9097)" },
      "25.581%": { transform: "translate(-13.77%,0%) scale(0.9193)" },
      "26.357%": { transform: "translate(-11.33%,0%) scale(0.9318)" },
      "27.907%": { transform: "translate(-4.92%,0%) scale(0.9629)" },
      "31.008%": { transform: "translate(9.85%,0%) scale(1.0265)" },
      "32.558%": { transform: "translate(15.88%,0%) scale(1.0479)" },
      "33.333%": { transform: "translate(18.1%,0%) scale(1.0546)" },
      "34.884%": { transform: "translate(21.85%,0%) scale(1.0629)" },
      "36.434%": { transform: "translate(24.87%,0%) scale(1.0666)" },
      "37.984%": { transform: "translate(26.93%,0%) scale(1.0674)" },
      "39.535%": { transform: "translate(27.74%,0%) scale(1.0661)" },
      "40.31%": { transform: "translate(27.59%,0%) scale(1.0684)" },
      "41.085%": { transform: "translate(26.71%,0%) scale(1.0715)" },
      "42.636%": { transform: "translate(23.11%,0%) scale(1.0567)" },
      "44.186%": { transform: "translate(17.43%,0%) scale(1.0354)" },
      "46.512%": { transform: "translate(7.67%,0%) scale(1.005)" },
      "47.287%": { transform: "translate(4.85%,0%) scale(0.9951)" },
      "48.062%": { transform: "translate(2.52%,0%) scale(0.9862)" },
      "48.837%": { transform: "translate(0.87%,0%) scale(0.9793)" },
      "49.612%": { transform: "translate(0.05%,0%) scale(0.9751)" },
      "55.039%": { transform: "translate(0%,0%) scale(0.9746)" },
      "67.442%": { transform: "translate(0%,0%) scale(1.0021)" },
      "75.194%": { transform: "translate(0%,0%) scale(0.9865)" },
      "79.07%": { transform: "translate(0%,0%) scale(0.999)" },
      "84.496%": { transform: "translate(0%,0%) scale(0.9738)" },
      "94.574%": { transform: "translate(0%,0%) scale(0.9996)" },
      "100%": { transform: "translate(0%,0%) scale(1)" },
    }),
  },
  "evergreen-shadow": {
    animationName: stylex.keyframes({
      "0%": { transform: "translate(-2.33%,0%) scale(1.0789)" },
      "4.651%": { transform: "translate(-2.96%,0%) scale(1.0742)" },
      "10.078%": { transform: "translate(-3.44%,0%) scale(1.0545)" },
      "17.829%": { transform: "translate(-2.93%,0%) scale(1.0347)" },
      "21.705%": { transform: "translate(-2.29%,0%) scale(1.0408)" },
      "28.682%": { transform: "translate(-1.4%,0%) scale(1.0694)" },
      "33.333%": { transform: "translate(-1.51%,0%) scale(1.082)" },
      "37.984%": { transform: "translate(-2.12%,0%) scale(1.0792)" },
      "39.535%": { transform: "translate(-1.68%,0%) scale(1.0799)" },
      "43.411%": { transform: "translate(0.52%,0%) scale(1.0871)" },
      "44.961%": { transform: "translate(0.76%,0%) scale(1.0851)" },
      "47.287%": { transform: "translate(-1.15%,0%) scale(1.0707)" },
      "49.612%": { transform: "translate(-4.86%,0%) scale(1.0512)" },
      "51.938%": { transform: "translate(-9.91%,0%) scale(1.0301)" },
      "56.589%": { transform: "translate(-21.57%,0%) scale(0.987)" },
      "58.915%": { transform: "translate(-26.28%,0%) scale(0.966)" },
      "61.24%": { transform: "translate(-29.08%,0%) scale(0.9512)" },
      "62.791%": { transform: "translate(-29.81%,0%) scale(0.9458)" },
      "66.667%": { transform: "translate(-29.48%,0%) scale(0.9518)" },
      "67.442%": { transform: "translate(-29.03%,0%) scale(0.9579)" },
      "68.217%": { transform: "translate(-27.89%,0%) scale(0.9601)" },
      "68.992%": { transform: "translate(-26.09%,0%) scale(0.9619)" },
      "70.543%": { transform: "translate(-20.92%,0%) scale(0.9694)" },
      "72.868%": { transform: "translate(-11.27%,0%) scale(0.9896)" },
      "74.419%": { transform: "translate(-5.34%,0%) scale(1.0032)" },
      "75.194%": { transform: "translate(-2.96%,0%) scale(1.0094)" },
      "75.969%": { transform: "translate(-1.19%,0%) scale(1.0148)" },
      "76.744%": { transform: "translate(-0.18%,0%) scale(1.0194)" },
      "82.946%": { transform: "translate(0%,0%) scale(1.0662)" },
      "88.372%": { transform: "translate(0%,0%) scale(1.0316)" },
      "100%": { transform: "translate(0%,0%) scale(1)" },
    }),
  },
  evergreen: {
    zIndex: 12,
    animationName: stylex.keyframes({
      "0%": {
        transform: "translate(-2.39%,-14.27%) rotate(-12deg) scale(0.9902)",
      },
      "2.326%": {
        transform: "translate(-2.71%,-14.17%) rotate(-12deg) scale(0.9902)",
      },
      "4.651%": {
        transform: "translate(-3.03%,-13.41%) rotate(-12deg) scale(0.9902)",
      },
      "13.954%": {
        transform: "translate(-3.45%,-7.25%) rotate(-12deg) scale(0.9901)",
      },
      "17.829%": {
        transform: "translate(-3%,-6.21%) rotate(-12deg) scale(0.9901)",
      },
      "21.705%": {
        transform: "translate(-2.34%,-7.32%) rotate(-12deg) scale(0.9902)",
      },
      "29.457%": {
        transform: "translate(-1.41%,-13.07%) rotate(-12deg) scale(0.9903)",
      },
      "32.558%": {
        transform: "translate(-1.48%,-14.64%) rotate(-12deg) scale(0.9904)",
      },
      "34.884%": {
        transform: "translate(-1.73%,-14.97%) rotate(-12deg) scale(0.9903)",
      },
      "38.76%": {
        transform: "translate(-2.04%,-14.31%) rotate(-12deg) scale(0.9903)",
      },
      "43.411%": {
        transform: "translate(0.53%,-15.77%) rotate(-12deg) scale(0.9905)",
      },
      "44.961%": {
        transform: "translate(0.77%,-15.41%) rotate(-11.97deg) scale(0.9907)",
      },
      "47.287%": {
        transform: "translate(-1.18%,-12.84%) rotate(-11.47deg) scale(0.9925)",
      },
      "49.612%": {
        transform: "translate(-4.98%,-9.36%) rotate(-10.49deg) scale(0.9962)",
      },
      "51.938%": {
        transform: "translate(-10.15%,-5.59%) rotate(-9.19deg) scale(1.0012)",
      },
      "56.589%": {
        transform: "translate(-22.08%,2.25%) rotate(-6.34deg) scale(1.0123)",
      },
      "58.915%": {
        transform: "translate(-26.9%,6.14%) rotate(-5.13deg) scale(1.0172)",
      },
      "61.24%": {
        transform: "translate(-29.76%,8.9%) rotate(-4.29deg) scale(1.0206)",
      },
      "62.791%": {
        transform: "translate(-30.51%,9.9%) rotate(-4.03deg) scale(1.0217)",
      },
      "65.892%": {
        transform: "translate(-30.3%,9.76%) rotate(-4deg) scale(1.0219)",
      },
      "67.442%": {
        transform: "translate(-29.71%,7.63%) rotate(-3.92deg) scale(1.0214)",
      },
      "68.217%": {
        transform: "translate(-28.55%,7.21%) rotate(-3.64deg) scale(1.0195)",
      },
      "68.992%": {
        transform: "translate(-26.7%,6.9%) rotate(-3.19deg) scale(1.0167)",
      },
      "70.543%": {
        transform: "translate(-21.41%,5.56%) rotate(-1.93deg) scale(1.0102)",
      },
      "72.868%": {
        transform: "translate(-11.53%,1.89%) rotate(0.37deg) scale(1.0024)",
      },
      "74.419%": {
        transform: "translate(-5.46%,-0.6%) rotate(1.76deg) scale(1.0003)",
      },
      "75.194%": {
        transform: "translate(-3.03%,-1.74%) rotate(2.32deg) scale(1)",
      },
      "75.969%": {
        transform: "translate(-1.21%,-2.73%) rotate(2.73deg) scale(0.9999)",
      },
      "76.744%": {
        transform: "translate(-0.18%,-3.58%) rotate(2.96deg) scale(1)",
      },
      "78.295%": {
        transform: "translate(0%,-5.72%) rotate(3deg) scale(1.0001)",
      },
      "80.62%": {
        transform: "translate(0%,-9.82%) rotate(3deg) scale(1.0001)",
      },
      "82.171%": {
        transform: "translate(0%,-11.8%) rotate(3deg) scale(1.0001)",
      },
      "82.946%": {
        transform: "translate(0%,-12.21%) rotate(3deg) scale(1.0001)",
      },
      "83.721%": {
        transform: "translate(0%,-12.05%) rotate(3deg) scale(1.0001)",
      },
      "84.496%": {
        transform: "translate(0%,-11.38%) rotate(3deg) scale(1.0001)",
      },
      "86.822%": {
        transform: "translate(0%,-7.82%) rotate(3deg) scale(1.0001)",
      },
      "88.372%": {
        transform: "translate(0%,-5.82%) rotate(3deg) scale(1.0001)",
      },
      "100%": { transform: "translate(0%,0%) rotate(3deg) scale(1)" },
    }),
  },
  ember: {
    zIndex: 11,
    animationName: stylex.keyframes({
      "0%": { transform: "translate(-2.9%,11.6%) rotate(7deg) scale(1.0003)" },
      "4.651%": {
        transform: "translate(-2.73%,11.41%) rotate(7deg) scale(1.0003)",
      },
      "13.954%": {
        transform: "translate(-2.87%,15.33%) rotate(7deg) scale(1.0004)",
      },
      "17.829%": {
        transform: "translate(-3.02%,15.9%) rotate(7deg) scale(1.0005)",
      },
      "18.605%": {
        transform: "translate(-3.69%,16.05%) rotate(7deg) scale(1.0005)",
      },
      "19.38%": {
        transform: "translate(-5.47%,16.55%) rotate(7deg) scale(1.0007)",
      },
      "22.481%": {
        transform: "translate(-15.96%,19.27%) rotate(7deg) scale(1.0015)",
      },
      "23.256%": {
        transform: "translate(-17.47%,19.46%) rotate(7deg) scale(1.0015)",
      },
      "24.031%": {
        transform: "translate(-17.73%,19.11%) rotate(6.98deg) scale(1.0015)",
      },
      "24.806%": {
        transform: "translate(-16.77%,17.92%) rotate(6.83deg) scale(1.0015)",
      },
      "25.581%": {
        transform: "translate(-14.9%,16.02%) rotate(6.55deg) scale(1.0013)",
      },
      "26.357%": {
        transform: "translate(-12.26%,13.53%) rotate(6.15deg) scale(1.001)",
      },
      "27.907%": {
        transform: "translate(-5.32%,7.37%) rotate(5.06deg) scale(1.0004)",
      },
      "30.233%": {
        transform: "translate(6.8%,-2.45%) rotate(2.92deg) scale(0.9995)",
      },
      "31.783%": {
        transform: "translate(14.17%,-7.63%) rotate(1.34deg) scale(0.999)",
      },
      "32.558%": {
        transform: "translate(17.18%,-9.51%) rotate(0.55deg) scale(0.9987)",
      },
      "34.108%": {
        transform: "translate(21.69%,-11.8%) rotate(-0.98deg) scale(0.9985)",
      },
      "36.434%": {
        transform: "translate(26.92%,-13.22%) rotate(-2.86deg) scale(0.9981)",
      },
      "37.984%": {
        transform: "translate(29.14%,-13.38%) rotate(-3.68deg) scale(0.998)",
      },
      "39.535%": {
        transform: "translate(30.01%,-13.12%) rotate(-4deg) scale(0.998)",
      },
      "40.31%": {
        transform: "translate(29.85%,-13.58%) rotate(-4deg) scale(0.998)",
      },
      "41.085%": {
        transform: "translate(28.9%,-14.19%) rotate(-3.81deg) scale(0.998)",
      },
      "41.861%": {
        transform: "translate(27.28%,-13.12%) rotate(-3.36deg) scale(0.9981)",
      },
      "42.636%": {
        transform: "translate(25%,-11.25%) rotate(-2.72deg) scale(0.9983)",
      },
      "43.411%": {
        transform: "translate(22.16%,-9.11%) rotate(-1.93deg) scale(0.9985)",
      },
      "47.287%": {
        transform: "translate(5.24%,0.98%) rotate(2.6deg) scale(0.9997)",
      },
      "48.062%": {
        transform: "translate(2.72%,2.73%) rotate(3.27deg) scale(0.9998)",
      },
      "48.837%": {
        transform: "translate(0.94%,4.11%) rotate(3.75deg) scale(1)",
      },
      "49.612%": {
        transform: "translate(0.06%,4.93%) rotate(3.98deg) scale(1.0001)",
      },
      "51.938%": {
        transform: "translate(0%,5.46%) rotate(4deg) scale(1.0001)",
      },
      "55.039%": {
        transform: "translate(0%,5.05%) rotate(4deg) scale(1.0001)",
      },
      "63.566%": { transform: "translate(0%,0.5%) rotate(4deg) scale(1)" },
      "67.442%": {
        transform: "translate(0%,-0.42%) rotate(4deg) scale(0.9999)",
      },
      "70.543%": { transform: "translate(0%,0.18%) rotate(4deg) scale(1)" },
      "75.194%": { transform: "translate(0%,2.69%) rotate(4deg) scale(1)" },
      "75.969%": { transform: "translate(0%,2.55%) rotate(4deg) scale(1)" },
      "78.295%": { transform: "translate(0%,-0.02%) rotate(4deg) scale(1)" },
      "79.07%": { transform: "translate(0%,0.21%) rotate(4deg) scale(1)" },
      "82.171%": { transform: "translate(0%,3.73%) rotate(4deg) scale(1)" },
      "83.721%": {
        transform: "translate(0%,5.06%) rotate(4deg) scale(1.0001)",
      },
      "84.496%": {
        transform: "translate(0%,5.19%) rotate(4deg) scale(1.0001)",
      },
      "86.047%": {
        transform: "translate(0%,4.67%) rotate(4deg) scale(1.0001)",
      },
      "94.574%": { transform: "translate(0%,0.09%) rotate(4deg) scale(1)" },
      "96.899%": {
        transform: "translate(0%,-0.4%) rotate(4deg) scale(0.9999)",
      },
      "100%": { transform: "translate(0%,0%) rotate(4deg) scale(1)" },
    }),
  },
  ocean: {
    animationName: stylex.keyframes({
      "0%": {
        transform: "translate(-78.34%,-3.91%) rotate(8deg) scale(1.0031)",
      },
      "4.651%": {
        transform: "translate(-75.27%,-7.16%) rotate(10.03deg) scale(1.0031)",
      },
      "5.426%": {
        transform: "translate(-73.85%,-7.33%) rotate(10.2deg) scale(1.003)",
      },
      "6.977%": {
        transform: "translate(-68.88%,-7.12%) rotate(10.25deg) scale(1.0028)",
      },
      "7.752%": {
        transform: "translate(-65.49%,-6.75%) rotate(10.14deg) scale(1.0026)",
      },
      "9.302%": {
        transform: "translate(-57.36%,-5.5%) rotate(9.66deg) scale(1.0023)",
      },
      "11.628%": {
        transform: "translate(-43%,-2.57%) rotate(8.4deg) scale(1.0016)",
      },
      "14.729%": {
        transform: "translate(-23.19%,2.39%) rotate(6.01deg) scale(1.0006)",
      },
      "16.279%": {
        transform: "translate(-14.43%,4.83%) rotate(4.69deg) scale(1.0003)",
      },
      "17.829%": {
        transform: "translate(-7.3%,6.92%) rotate(3.4deg) scale(1)",
      },
      "18.605%": {
        transform: "translate(-4.55%,7.76%) rotate(2.8deg) scale(0.9999)",
      },
      "20.155%": {
        transform: "translate(-1.13%,8.89%) rotate(1.74deg) scale(0.9998)",
      },
      "20.93%": {
        transform: "translate(-0.62%,9.13%) rotate(1.31deg) scale(0.9997)",
      },
      "22.481%": {
        transform: "translate(-1.04%,9.07%) rotate(0.61deg) scale(0.9997)",
      },
      "24.031%": {
        transform: "translate(-1.58%,8.14%) rotate(-0.01deg) scale(0.9998)",
      },
      "27.907%": {
        transform: "translate(-2.25%,2.65%) rotate(-0.93deg) scale(1)",
      },
      "31.008%": {
        transform: "translate(-1.23%,-1.5%) rotate(-0.88deg) scale(1)",
      },
      "33.333%": {
        transform: "translate(-0.22%,-3.64%) rotate(-0.37deg) scale(1.0001)",
      },
      "35.659%": {
        transform: "translate(0.69%,-4.59%) rotate(0.48deg) scale(1.0001)",
      },
      "38.76%": {
        transform: "translate(1.43%,-3.64%) rotate(1.9deg) scale(1)",
      },
      "46.512%": {
        transform: "translate(0.87%,4.85%) rotate(4.81deg) scale(0.9998)",
      },
      "48.837%": {
        transform: "translate(0.42%,6.49%) rotate(5deg) scale(0.9998)",
      },
      "50.388%": {
        transform: "translate(0.18%,6.85%) rotate(4.89deg) scale(0.9998)",
      },
      "53.488%": {
        transform: "translate(-0.11%,5.65%) rotate(4.15deg) scale(0.9998)",
      },
      "61.24%": {
        transform: "translate(0.1%,-2.85%) rotate(0.69deg) scale(1.0001)",
      },
      "64.341%": {
        transform: "translate(0.05%,-4.49%) rotate(-0.44deg) scale(1.0001)",
      },
      "65.892%": {
        transform: "translate(-0.1%,-4.38%) rotate(-0.8deg) scale(1.0001)",
      },
      "68.217%": {
        transform: "translate(-0.47%,-3.1%) rotate(-1deg) scale(1.0001)",
      },
      "75.194%": {
        transform: "translate(-1.6%,4.62%) rotate(0.72deg) scale(0.9999)",
      },
      "77.519%": {
        transform: "translate(-1.53%,6.32%) rotate(1.8deg) scale(0.9998)",
      },
      "79.07%": {
        transform: "translate(-1.28%,6.73%) rotate(2.55deg) scale(0.9998)",
      },
      "80.62%": {
        transform: "translate(-0.89%,6.51%) rotate(3.26deg) scale(0.9998)",
      },
      "82.946%": {
        transform: "translate(-0.06%,5.06%) rotate(4.17deg) scale(0.9998)",
      },
      "87.597%": {
        transform: "translate(1.87%,-0.17%) rotate(5deg) scale(0.9999)",
      },
      "89.922%": {
        transform: "translate(2.57%,-2.62%) rotate(4.8deg) scale(1)",
      },
      "92.248%": {
        transform: "translate(2.83%,-4.12%) rotate(4.22deg) scale(1)",
      },
      "93.798%": {
        transform: "translate(2.7%,-4.39%) rotate(3.65deg) scale(1)",
      },
      "96.124%": {
        transform: "translate(2.04%,-3.64%) rotate(2.62deg) scale(1)",
      },
      "100%": { transform: "translate(0%,0%) rotate(0.78deg) scale(1)" },
    }),
  },
});

type Pose = (typeof builders)[number];

// The eyes ease between the main changes in direction on the same timeline
// as the props. Only a new gaze needs a viewport point, never a frame loop.
const glances = {
  evergreen: [
    [0, -24, 9],
    [1350, -24, -3],
    [2120, -24, -1],
    [2490, -24, 8],
    [2870, -14, 7],
    [3140, -6, 8],
  ],
  ember: [
    [0, 23, 2],
    [995, 23, 10],
    [1510, 23, 3],
    [2910, 23, -2],
    [3090, 14, 3],
  ],
  ocean: [
    [0, 21, -6],
    [850, 21, -9],
    [2930, 12, -6],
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
    const [clock] = element.getAnimations();
    const elapsed = Number(clock?.currentTime ?? 0);
    const cues = glances[palette];
    const [, x, y] = cues.findLast(([at]) => at <= elapsed) ?? cues[0];
    look(x, y);
    if (!running) {
      return nothing;
    }
    const timers = cues
      .filter(([at]) => at > elapsed)
      .map(([at, horizontal, vertical]) =>
        window.setTimeout(() => {
          look(horizontal, vertical);
        }, at - elapsed)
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
    seen() || reduced ? "still" : "waiting"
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
    const play = async () => {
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
      observer.disconnect();
    };
  }, [phase, reduced]);
  useEffect(() => {
    if (phase === "waiting" && !reduced) {
      return;
    }
    try {
      sessionStorage.setItem(visit, "1");
    } catch {
      // Storage can be blocked. The mounted scene still plays only once.
    }
  }, [phase, reduced]);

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
