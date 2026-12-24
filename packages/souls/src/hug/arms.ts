// Stephen's arms as he hugs: his own, from where they lie along his sides, and back. Each is a bent line
// with soft balls of their own thickness along it, that melt together in the shader; its hand is a
// mitten that can open into three fingers and a thumb.
import { rise } from "../drawing/ease.ts";
import type { Lying, Pose } from "../drawing/figure.ts";
import { FOOT } from "../drawing/figure.ts";
import { blend, mix, nth, rgb } from "../drawing/numbers.ts";
import type { Box, Pair, Rgb } from "../drawing/numbers.ts";
import { armed, ask, leave, shade, softInRaw } from "../drawing/sheet.ts";
import type { Turn } from "../drawing/sheet.ts";
import type { Reach } from "./moves.ts";

const { PI, atan2, ceil, cos, exp, floor, hypot, max, min, sin, tanh } = Math;

/** So many balls make an arm. */
const BALLS = 16;
/** How much thicker than drawn at the size of a figure, and how much larger its hand. */
const THICK = 1.05;
const HAND = 1.5;
/** How soft its edge is at the shoulder. */
const SOFT = 7;
const SHINE = rgb("#fffef6");

const SHADER = `#version 300 es
precision highp float;out vec4 o;uniform vec4 U[35];uniform sampler2D uOutline;
#define uSpine(i) U[1+(i)]
#define uF(i) U[17+(i)]
#define uFr U[25]
#define uOpen U[26].x
#define uCut U[26].y
#define uK U[26].z
#define uSide U[26].w
#define uPalm U[27]
#define uMid U[28].rgb
#define uFull U[28].w
#define uTip U[29].rgb
#define uTrunk U[29].w
#define uLight U[30].rgb
#define uTop U[30].w
#define uInv U[31]
#define uFoot U[32]
#define uFrom U[33]
#define uBox U[34]
// The colour he has there himself, out of his picture: each look takes in all up to the next, so no hair of his shows.
vec3 own(vec2 q){
 float lod=log2(max(1.,.02*float(textureSize(uOutline,0).x)*(uFrom.z-uFrom.x)/uBox.z));
 vec4 t=vec4(0);for(int y=0;y<4;y++)for(int x=0;x<4;x++){vec2 s=(q+(vec2(x,y)-1.5)*.02-uBox.xy)/uBox.zw;if(s==clamp(s,0.,1.))t+=textureLod(uOutline,mix(uFrom.xy,uFrom.zw,s),lod);}
 return t.rgb/max(t.a,.05);}
// Where that is on him, as shares of his square.
vec2 inside(vec2 p){vec2 a=p*uK-vec2(0,uTop)-uFoot.xy;return vec2(dot(uInv.xy,a),dot(uInv.zw,a))/uFoot.z+vec2(.5,uFoot.w);}
float cone(vec2 p,vec2 a,vec2 b,float r,float q,out float h){vec2 d=b-a;h=clamp(dot(p-a,d)/max(dot(d,d),1e-4),0.,1.);return length(p-a-d*h)-mix(r,q,h);}
float smin(float a,float b,float k){float h=max(k-abs(a-b),0.)/k;return min(a,b)-h*h*k*.25;}
float finger(vec2 p,int i){float h,k;vec4 a=uF(i*2),b=uF(i*2+1);float r=uFr[i];float d=cone(p,a.xy,a.zw,r*1.02,r,h);return smin(d,cone(p,a.zw,b.xy,r,r*.8,k),2.);}
void main(){
 vec2 p=vec2(gl_FragCoord.x-U[0].x,U[0].z-gl_FragCoord.y+U[0].y)*U[0].w;
 float arm=1e3,u=0.,h,rad=20.,along=0.,all=0.;
 for(int i=0;i<${BALLS - 1};i++){
  float d=cone(p,uSpine(i).xy,uSpine(i+1).xy,uSpine(i).z,uSpine(i+1).z,h),near=exp(-(d+20.)/5.);
  along+=near*(float(i)+h)/${BALLS - 1}.;all+=near;
  if(float(i+1)/${BALLS - 1}.<uCut-.06)continue;
  if(d<arm){u=(float(i)+h)/${BALLS - 1}.;rad=mix(uSpine(i).z,uSpine(i+1).z,h);}
  arm=min(arm,d);
 }
 // How far along the arm, for where it comes in front: in his elbow two parts of it are as near, so it runs over from the one to the other.
 along/=max(all,1e-6);
 vec2 q=p-uPalm.xy;float c=cos(uPalm.z),s=sin(uPalm.z);q=vec2(c*q.x+s*q.y,-s*q.x+c*q.y);
 vec2 pr=vec2(uPalm.w*1.12,uPalm.w);
 float palm=(length(q/pr)-1.)*pr.y,f0=finger(p,0),f1=finger(p,1),f2=finger(p,2),th=finger(p,3);
 float k=mix(7.,4.6,uOpen),fs=smin(smin(f0,f1,k*.55),f2,k*.55),hand=smin(smin(palm,fs,9.),th,7.);
 // Under his arm it runs over into his side in one curve, as an armpit does.
 vec2 at=inside(p),bq=(at-vec2(.5,clamp(at.y,.5,.74)))*uFoot.z/uK;
 float trunk=length(bq)-.232*uFoot.z/uK,near=arm;
 arm=mix(arm,smin(arm,trunk,44.*uFull),smoothstep(.4,.2,u));
 float d=smin(arm,hand,12.),w=smoothstep(-3.,9.,arm-hand),raw=max(along,w);
 u=mix(u*.8,1.,w);
 float soft=mix(${SOFT}.,1.,smoothstep(.1,.72,u)),a=1.-smoothstep(-soft,soft*.75,d);
 vec2 g=vec2(dFdx(d),-dFdy(d));g/=max(length(g),1e-4);
 float R=mix(rad*.92,9.,w),t=clamp(-d/R,0.,1.),nz=sqrt(1.-(1.-t)*(1.-t));
 vec3 n=normalize(vec3(g*(1.-t),nz*.95+.05));
 // The arm lay along his side, so it wears his side: his shoulder's colour at the shoulder, his foot's at the hand.
 float far=abs(at.x-.5);
 vec3 mine=own(vec2(.5+uSide*clamp(uSide*(at.x-.5),.02,.2),clamp(at.y,.42,.6)));
 vec3 strip=own(vec2(.5+uSide*mix(.2,.23,u),mix(.46,.74,smoothstep(.05,1.,u))));
 vec3 col=mix(mine,strip,smoothstep(.06,.3,u));col=mix(col,mix(col,uTip,.45),smoothstep(.55,1.,u));
 float key=clamp(dot(n,normalize(vec3(.55,-.7,.5))),0.,1.),rim=pow(1.-nz,2.2),m=smoothstep(.08,.42,u);
 col=mix(col,uLight,.4*key*key*m);col*=1.-m*(.2-.22*nz);col=mix(col,uLight,.5*rim*smoothstep(.2,.8,u));
 // The lines round the fingers: strong on a mitten, gone where the fingers really part.
 float e1=abs(f0-f1),e2=abs(f1-f2);
 float line=(1.-smoothstep(.55,1.7,min(max(f0,f1)<4.?e1:9.,max(f1,f2)<4.?e2:9.)))*smoothstep(.6,-1.,hand)*smoothstep(-2.,6.,palm);
 float edge=(1.-smoothstep(.5,1.5,abs(d+1.3)))*w*.16,pale=smoothstep(.72,.95,dot(uTip,vec3(.3,.59,.11)));
 col=mix(col,mix(vec3(1.,.995,.97),mix(uMid,uTip,.25)*.93,pale),clamp(line*.5+edge*(1.-.35*pale),0.,1.));
 // Run over into his side it is all of him: only what is close to the arm itself is drawn, and glows.
 float close=mix(1.,smoothstep(46.,12.,near),smoothstep(.9,.8,u));
 a*=mix(smoothstep(.13,.25,far),1.,smoothstep(.3,.45,u))*close;
 float glow=exp(-max(d,0.)/9.)*.36*smoothstep(.04,.26,u)*(1.-a)*close;
 if(uCut<=0.){
  float seen=mix(1.,smoothstep(-6.,7.,length(bq)-uTrunk*uFoot.z/uK),smoothstep(.2,.42,u));a*=seen;glow*=seen;
 }else{
  a*=smoothstep(uCut-.05,uCut+.05,raw);
  // In front only his hand glows: a glow that follows the arm's length shows as thin rays at his elbow, where the arm behind glows.
  glow*=w*smoothstep(12.,2.,d);
 }
 o=vec4(col*a+mix(uTip,uLight,.25)*glow,a+glow*.75);}`;

/** Whether his arms can be drawn yet: what that takes compiles beside the page. */
export const armsReady = (): boolean => armed(SHADER);

/** How far his arms are off his sides: 0, they lie there. */
export interface Out {
  /** How far they have swung up, and stretched: on the way back each in its own time. */
  swing: number;
  stretch: number;
  /** How large the hand is, 0 to 1. */
  hand: number;
  /** How far he himself is slimmer by what they took. */
  apart: number;
}
const OPEN = 1.2;
const SHUT = 4.7;
export const outAt = (t: number): Out => ({
  swing: rise(0.46, 1.06, t) * (1 - rise(5, 5.62, t)),
  stretch: rise(0.66, OPEN, t) * (1 - rise(SHUT, 5.34, t)),
  hand: rise(0.6, 1, t) * (1 - rise(4.98, 5.5, t)),
  apart: rise(0.46, 0.8, t) * (1 - rise(5.3, 5.68, t)),
});
/** The moment of the choreography they go by: out in between, they do what it says. */
export const wideAt = (t: number): number => min(SHUT, max(OPEN, t));
/** Whether there is anything of them to draw. */
export const seenAt = (t: number): boolean => t >= 0.4 && t <= 5.74;

/** Where he stands on the stage, in its px. */
interface Place {
  /** The middle of his feet. */
  x: number;
  y: number;
  /** How wide his square is, and how wide he is as he is drawn. */
  square: number;
  wide: number;
  /** The room over the line, and how many pixels one of the stage's px is. */
  top: number;
  sharp: number;
}

/** One arm on the stage: its joints, and all else it is drawn by. */
interface Arm extends Omit<Reach, "hand"> {
  hand: Reach["hand"] & { size: number };
  /** How thick it is lying along his side, and how far it is out. */
  rest: number;
  full: number;
}
type Side = -1 | 1;

const long = (p: Pair, q: Pair): number => hypot(q[0] - p[0], q[1] - p[1]);
/** From where they lie, `out`, to where `reach` has them. */
const armOf = (
  side: Side,
  { shoulder, elbow, wrist, thick }: Lying["arms"][0],
  reach: Reach,
  { swing, stretch, hand }: Out,
  put: (at: Pair) => Pair,
  scale: number
): Arm => {
  const [S, E, W] = [put(shoulder), put(elbow), put(wrist)];
  const full = stretch * swing;
  const rest = {
    shoulder: S,
    rest: thick * scale,
    full,
    hand: {
      angle: mix(PI / 2, reach.hand.angle, swing * swing),
      open: reach.hand.open * full,
      curl: mix(0.55, reach.hand.curl, full),
      size: mix(0.42, 1, hand),
    },
  };
  if (full >= 1) {
    return { ...reach, ...rest };
  }
  // Angles count from straight down, up along his own side of him.
  const angle = (p: Pair, q: Pair) => atan2(side * (q[0] - p[0]), q[1] - p[1]);
  const go = (p: Pair, turned: number, length: number): Pair => [
    p[0] + side * sin(turned) * length,
    p[1] + cos(turned) * length,
  ];
  // The short way round from there.
  const down = angle(reach.elbow, reach.wrist);
  const lower = down < 1.6 - PI ? down + 2 * PI : down;
  const bent = go(
    S,
    mix(angle(S, E), angle(S, reach.elbow), swing),
    mix(long(S, E), long(S, reach.elbow), stretch)
  );
  return {
    ...rest,
    // Behind everyone until it is out.
    front: 1,
    elbow: bent,
    wrist: go(
      bent,
      mix(angle(E, W), lower, swing * swing),
      mix(long(E, W), long(reach.elbow, reach.wrist), stretch)
    ),
  };
};

const bump = (a: number, m: number, t: number): number =>
  exp(-(((t - a) / m) ** 2));
/** The balls along it, in the arm's own units: one soft bend, no hinge, full at the shoulder, with a real wrist. */
const ballsOf = (
  { shoulder, elbow, wrist, rest, full }: Arm,
  at: (point: Pair) => Pair,
  unit: number
): number[] => {
  const [S, E, W] = [at(shoulder), at(elbow), at(wrist)];
  const bend = (i: 0 | 1) => mix(E[i], 2 * E[i] - (S[i] + W[i]) / 2, 0.86);
  const [bendX, bendY] = [bend(0), bend(1)];
  return Array.from({ length: BALLS }, (_, i) => {
    const t = i / (BALLS - 1);
    const [a, b, c] = [(1 - t) ** 2, 2 * t * (1 - t), t * t];
    const lies = (rest / unit) * (i > 12 ? 0.92 : 1);
    const out =
      mix(19.5, 14, min(1, t / 0.86)) +
      (3.4 * bump(0, 0.12, t) +
        2.6 * bump(0.66, 0.17, t) -
        2.8 * bump(1, 0.1, t)) *
        full;
    return [
      a * S[0] + b * bendX + c * W[0],
      a * S[1] + b * bendY + c * W[1],
      mix(lies, out * THICK, full),
      0,
    ];
  }).flat();
};

/** Its hand: the middle of the palm and how large that is, three fingers and a thumb in two parts each, and how thick those are. */
const handOf = (
  { wrist, hand }: Arm,
  side: Side,
  at: (point: Pair) => Pair
) => {
  const { open, curl } = hand;
  const size = HAND * hand.size;
  // As a right hand: a left one is its likeness.
  const [x, y] = at(wrist);
  const turned = hand.angle + PI / 2;
  const flip = tanh(4 * sin(turned + PI / 4));
  const way = (angle: number): Pair => [sin(angle), -cos(angle)];
  const [ax, ay] = way(turned);
  const middle: Pair = [side * x + ax * 9 * size, y + ay * 9 * size];
  /** From so far across the palm and along it. */
  const bone = (
    across: number,
    along: number,
    [first, upper]: Pair,
    [second, short]: Pair
  ): number[] => {
    const root: Pair = [
      middle[0] + (ax * along - ay * across) * size,
      middle[1] + (ay * along + ax * across) * size,
    ];
    const [ux, uy] = way(first);
    const [vx, vy] = way(second);
    const joint: Pair = [
      root[0] + ux * upper * size,
      root[1] + uy * upper * size,
    ];
    return [
      side * root[0],
      root[1],
      side * joint[0],
      joint[1],
      side * (joint[0] + vx * short * size),
      joint[1] + vy * short * size,
      0,
      0,
    ];
  };
  const shut = flip * (1 - open);
  const thumb = 0.8 * open;
  const bones = [
    ...[8.6, 10.6, 8.2].map((length, j) => {
      const apart = (j - 1) * (0.03 + 0.3 * open);
      const upper = length * (1 - 0.42 * curl);
      return bone(
        (j - 1) * 7.6,
        4,
        [turned + apart - 0.12 * shut, upper],
        [turned + apart * 1.12 - 0.22 * shut - 2.1 * flip * curl, upper * 0.8]
      );
    }),
    bone(
      -10 * flip,
      -2,
      [turned - flip * (0.35 + 0.95 * thumb), 7],
      [turned - flip * (0.1 + 0.75 * thumb), 5.5]
    ),
  ];
  return {
    palm: [
      side * (middle[0] + ax * size),
      middle[1] + ay * size,
      side * turned,
      13.6 * size,
    ],
    bones,
    thick: [6.7, 7.1, 6.5, 6].map((part) => part * size),
  };
};

/** The colours of one: between its fingers, and at its hand. */
const inkOf = (
  side: Side,
  [deep = SHINE, middle = deep, light = middle]: Lying["tones"]
): readonly [Rgb, Rgb] =>
  side < 0
    ? [blend(deep, middle, 0.45), blend(deep, middle, 0.75)]
    : [blend(middle, light, 0.12), blend(middle, deep, 0.12)];

/** One canvas, over all of the stage: behind everyone, or before them. */
interface Sheet {
  paper: CanvasRenderingContext2D;
  front: boolean;
  /** Something is on it, and that is of an earlier frame. */
  drawn: boolean;
  old: boolean;
}
interface Piece extends Turn {
  values: Float32Array;
  from: Lying["from"] | null;
}
const wipe = (sheet: Sheet) => {
  const { width, height } = sheet.paper.canvas;
  sheet.paper.clearRect(0, 0, width, height);
  sheet.drawn = false;
  sheet.old = false;
};
/** The turn of one arm on one of them. */
const pieceOn = (sheet: Sheet): Piece => {
  const piece: Piece = {
    values: new Float32Array(35 * 4),
    from: null,
    px: 0,
    box: [0, 0, 0, 0],
    at: { x: 0, y: 0 },
    raw: null,
    ready: armsReady,
    measure: () => {
      // It was measured as it asked.
    },
    draw: () => {
      const picture = piece.from && softInRaw(piece.from);
      if (picture !== null && piece.from !== null) {
        const { box, px } = piece.from;
        piece.values.set(picture.part, 33 * 4);
        piece.values.set(
          box.map((v) => v / px),
          34 * 4
        );
        shade("arm", piece.values, piece.box, picture.texture);
      }
    },
    show: (drawn, x, y) => {
      if (sheet.old) {
        wipe(sheet);
      }
      sheet.drawn = true;
      const [X, Y, w, h] = piece.box;
      sheet.paper.drawImage(drawn, x, y, w, h, X, Y, w, h);
    },
  };
  return piece;
};

/** Draws both his arms on `behind` and `before`, each time he is posed. */
export const createArms = (
  [behind, before]: readonly [HTMLCanvasElement, HTMLCanvasElement],
  { x, y, square, wide, top, sharp }: Place
) => {
  // One of the arm's own units is so many of the stage's px, and of a canvas's pixels.
  const unit = (1.55 * wide) / 200;
  const pixel = unit * sharp;
  const sheets = [behind, before].flatMap((canvas, i) => {
    const paper = canvas.getContext("2d");
    if (paper === null) {
      return [];
    }
    const sheet: Sheet = { paper, front: i === 1, drawn: false, old: false };
    return [{ sheet, pieces: [pieceOn(sheet), pieceOn(sheet)] as const }];
  });
  /** Any of it to be seen there: it asks for its turn. */
  const lay = (
    piece: Piece,
    { front, paper }: Sheet,
    side: Side,
    arm: Arm,
    pose: Pose,
    { tones, from }: Lying,
    apart: number
  ): boolean => {
    // Nothing of it is before the others.
    if (front && arm.front > 0.8) {
      return false;
    }
    const { width, height } = paper.canvas;
    const at = ([X, Y]: Pair): Pair => [X / unit, (Y + top) / unit];
    const balls = ballsOf(arm, at, unit);
    const { palm, bones, thick } = handOf(arm, side, at);
    // Room for its glow on every side, which is nothing past 42.
    const spans = [
      ...Array.from({ length: BALLS }, (_, i) => balls.slice(4 * i, 4 * i + 3)),
      ...bones.map((bone, i) => [nth(bone, 4), nth(bone, 5), nth(thick, i)]),
      [nth(palm, 0), nth(palm, 1), nth(palm, 3)],
    ];
    const edge = (axis: 0 | 1, way: Side) =>
      max(...spans.map((s) => way * nth(s, axis) + nth(s, 2) + 42)) * pixel;
    const left = max(0, floor(-edge(0, -1)));
    const up = max(0, floor(-edge(1, -1)));
    const box: Box = [
      left,
      up,
      min(width, ceil(edge(0, 1))) - left,
      min(height, ceil(edge(1, 1))) - up,
    ];
    if (box[2] <= 0 || box[3] <= 0) {
      return false;
    }
    const [mid, tip] = inkOf(side, tones);
    const { bank, sx, sy } = pose;
    const [c, s] = [cos(bank), sin(bank)];
    const scale = square / 512;
    piece.from = from;
    piece.px = height;
    piece.box = box;
    piece.values.set([
      0,
      0,
      height,
      1 / pixel,
      ...balls,
      ...bones.flat(),
      ...thick,
      arm.hand.open,
      front ? max(0.001, 2 * arm.front - 0.54) : 0,
      unit,
      side,
      ...palm,
      ...mid,
      max(0.02, arm.full),
      ...tip,
      mix(0.285, 0.238, apart),
      ...SHINE,
      top,
      c / sx,
      s / sx,
      -s / sy,
      c / sy,
      x + pose.x * scale,
      y + pose.y * scale,
      square,
      FOOT,
    ]);
    ask(piece);
    return true;
  };
  return {
    draw: (
      lying: Lying,
      pose: Pose,
      reaches: readonly [Reach, Reach],
      out: Out
    ): void => {
      const { bank, sx, sy } = pose;
      const scale = square / 512;
      const [c, s] = [cos(bank), sin(bank)];
      const put = ([X, Y]: Pair): Pair => {
        const a = (X - 256) * sx;
        const b = (Y - FOOT * 512) * sy;
        return [
          x + (pose.x + a * c - b * s) * scale,
          y + (pose.y + a * s + b * c) * scale,
        ];
      };
      const arms = ([-1, 1] as const).map((side, i) => ({
        side,
        arm: armOf(
          side,
          lying.arms[i === 0 ? 0 : 1],
          reaches[i === 0 ? 0 : 1],
          out,
          put,
          scale
        ),
      }));
      for (const { sheet, pieces } of sheets) {
        sheet.old = sheet.drawn;
        const any = pieces.map((piece, i) => {
          const one = arms[i];
          const laid =
            one !== undefined &&
            lay(piece, sheet, one.side, one.arm, pose, lying, out.apart);
          if (!laid) {
            // It may still wait for its turn from the frame before.
            leave(piece);
          }
          return laid;
        });
        if (sheet.drawn && !any.includes(true)) {
          wipe(sheet);
        }
      }
    },
    /** Nothing of them is to be seen. */
    clear: (): void => {
      for (const { sheet, pieces } of sheets) {
        for (const piece of pieces) {
          leave(piece);
        }
        if (sheet.drawn) {
          wipe(sheet);
        }
      }
    },
  };
};
