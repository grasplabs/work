// Arms: a rigged line, and along it soft balls with their own thickness that melt together in the
// shader. The hand is a mitten that can open into three fingers and a thumb.
const N = 16;
export const LIMB = `#version 300 es
precision highp float;out vec4 o;uniform vec4 U[32];
#define uSpine(i) U[1+(i)]
#define uF(i) U[17+(i)]
#define uFr U[25]
#define uOpen U[26].x
#define uPalm U[27]
#define uRoot U[28].rgb
#define uMid U[29].rgb
#define uTip U[30].rgb
#define uLight U[31].rgb

float cone(vec2 p,vec2 a,vec2 b,float r,float q,out float h){vec2 d=b-a;h=clamp(dot(p-a,d)/max(dot(d,d),1e-4),0.,1.);return length(p-a-d*h)-mix(r,q,h);}
float smin(float a,float b,float k){float h=max(k-abs(a-b),0.)/k;return min(a,b)-h*h*k*.25;}
float finger(vec2 p,int i){float h,k;vec4 a=uF(i*2),b=uF(i*2+1);float r=uFr[i];float d=cone(p,a.xy,a.zw,r*1.02,r,h);return smin(d,cone(p,a.zw,b.xy,r,r*.8,k),2.);}
void main(){vec2 p=vec2(gl_FragCoord.x-U[0].x,U[0].z-gl_FragCoord.y+U[0].y)/U[0].z*512.;
 float arm=1e3,u=0.,h;for(int i=0;i<${N - 1};i++){float d=cone(p,uSpine(i).xy,uSpine(i+1).xy,uSpine(i).z,uSpine(i+1).z,h);if(d<arm)u=(float(i)+h)/${N - 1}.;arm=min(arm,d);}
 vec2 q=p-uPalm.xy;float c=cos(uPalm.z),s=sin(uPalm.z);q=vec2(c*q.x+s*q.y,-s*q.x+c*q.y);vec2 pr=vec2(uPalm.w*1.12,uPalm.w);
 float palm=(length(q/pr)-1.)*pr.y;float f0=finger(p,0),f1=finger(p,1),f2=finger(p,2),th=finger(p,3);
 float k=mix(7.,4.6,uOpen),fs=smin(smin(f0,f1,k*.55),f2,k*.55),hand=smin(smin(palm,fs,9.),th,7.);
 float d=smin(arm,hand,12.),w=smoothstep(-3.,9.,arm-hand);u=mix(u*.8,1.,w);
 float soft=mix(11.,1.1,smoothstep(.1,.72,u)),a=1.-smoothstep(-soft,soft*.75,d);
 vec2 g=vec2(dFdx(d),-dFdy(d));g/=max(length(g),1e-4);float R=mix(13.,8.5,w),t=clamp(-d/R,0.,1.),nz=sqrt(1.-(1.-t)*(1.-t));vec3 n=normalize(vec3(g*(1.-t),nz*.95+.05));
 vec3 col=mix(mix(uRoot,uMid,smoothstep(.0,.42,u)),uTip,smoothstep(.34,.95,u));
 float key=clamp(dot(n,normalize(vec3(.55,-.7,.5))),0.,1.),rim=pow(1.-nz,2.2);
 col=mix(col,uLight,.5*key*key);col*=.86+.16*nz;col=mix(col,uLight,.5*rim*smoothstep(.2,.8,u));
 // The lines round the fingers: strong on a mitten, gone where the fingers really part.
 float e1=abs(f0-f1),e2=abs(f1-f2),deep=smoothstep(3.5,-4.,min(max(f0,f1),max(f1,f2)))*smoothstep(-1.5,5.,palm+4.);
 float line=(1.-smoothstep(.55,1.7,min(max(f0,f1)<4.?e1:9.,max(f1,f2)<4.?e2:9.)))*smoothstep(.6,-1.,hand)*smoothstep(-2.,6.,palm);
 float edge=(1.-smoothstep(.5,1.5,abs(d+1.3)))*w*.55;float pale=smoothstep(.72,.95,dot(uTip,vec3(.3,.59,.11)));col=mix(col,mix(vec3(1.,.995,.97),mix(uMid,uTip,.25)*.93,pale),clamp(line*.85+edge*(1.-.35*pale),0.,1.));
a*=mix(1.,smoothstep(-.02,.3,u),.85);float glow=exp(-max(d,0.)/9.)*.36*smoothstep(.1,.6,u)*(1.-a);
 o=vec4(col*a+mix(uTip,uLight,.25)*glow,a+glow*.75); }`;
const mix = (a, b, t) => a + (b - a) * t;
// The list the shader reads: 0 where it stands, 1 the arm, 17 fingers and thumb, 25 how thick those
// are, 26 open, 27 the palm, 28 its four colours.
const REACH = 46; // past this its glow is nothing
export const newLimb = () => ({
  list: new Float32Array(128),
  box: [0, 0, 0, 0],
});
let U,
  box,
  ox = 0,
  oy = 0,
  way = 1,
  z = 1;
const put = (at, x, y, r) => {
  const X = ox + x * way * z;
  const Y = oy + y * z;
  U[at] = X;
  U[at + 1] = Y;
  const m = r * z + REACH;
  if (X - m < box[0]) {
    box[0] = X - m;
  }
  if (Y - m < box[1]) {
    box[1] = Y - m;
  }
  if (X + m > box[2]) {
    box[2] = X + m;
  }
  if (Y + m > box[3]) {
    box[3] = Y + m;
  }
};
// The line through shoulder, elbow and wrist, rounded at the elbow, and how thick it is where.
function arm(p, thick) {
  const {
    shoulder: [sx, sy],
    elbow: [ex, ey],
    wrist: [wx, wy],
  } = p;
  const ax = ex - sx;
  const ay = ey - sy;
  const bx = wx - ex;
  const by = wy - ey;
  const bent = Math.abs(Math.atan2(ax * by - ay * bx, ax * bx + ay * by));
  const Ax = mix(sx, ex, 0.42);
  const Ay = mix(sy, ey, 0.42);
  const Bx = mix(ex, wx, 0.52);
  const By = mix(ey, wy, 0.52);
  const cx = mix(ex, mix(Ax, Bx, 0.5), -0.12);
  const cy = mix(ey, mix(Ay, By, 0.5), -0.12);
  const thin = 1 / Math.sqrt(Math.max(0.6, p.stretch ?? 1));
  for (let i = 0; i < N; i++) {
    const t = i / (N - 1);
    let x;
    let y;
    if (t < 0.26) {
      x = mix(sx, Ax, t / 0.26);
      y = mix(sy, Ay, t / 0.26);
    } else if (t > 0.76) {
      x = mix(Bx, wx, (t - 0.76) / 0.24);
      y = mix(By, wy, (t - 0.76) / 0.24);
    } else {
      const v = (t - 0.26) / 0.5;
      const a = (1 - v) ** 2;
      const b = 2 * v * (1 - v);
      const c = v * v;
      x = a * Ax + b * cx + c * Bx;
      y = a * Ay + b * cy + c * By;
    }
    // Full at the shoulder, a soft forearm, a real wrist. A bent elbow swells, as flesh does.
    let r = mix(21, 13.2, Math.min(1, t / 0.6));
    r += 1.5 * Math.exp(-(((t - 0.68) / 0.13) ** 2));
    r -= 3.4 * Math.exp(-(((t - 1) / 0.13) ** 2));
    r += 1.3 * Math.min(1, bent / 1.6) * Math.exp(-(((t - 0.5) / 0.12) ** 2));
    r *= thin * thick;
    put(4 + 4 * i, x, y, r);
    U[6 + 4 * i] = r * z;
  }
}
// Bones of the hand: a palm, three fingers in two parts, a thumb. `open` spreads, `curl` folds.
const LONG = [8.6, 10.6, 8.2];
const THICK = [6.7, 7.1, 6.5, 6];
function bone(i, x, y, r1, l1, r2, l2) {
  const mx = x + Math.sin(r1) * l1;
  const my = y - Math.cos(r1) * l1;
  const r = THICK[i];
  put(68 + 8 * i, x, y, r);
  put(70 + 8 * i, mx, my, r);
  put(72 + 8 * i, mx + Math.sin(r2) * l2, my - Math.cos(r2) * l2, r);
  U[100 + i] = r * z;
}
function hand(p) {
  const [wx, wy] = p.wrist;
  const a = p.palm;
  const o = p.open ?? 0;
  const k = p.curl ?? 0;
  const f = p.fingers;
  const flip = p.flip ?? 1;
  const ax = Math.sin(a);
  const ay = -Math.cos(a);
  const nx = -ay;
  const ny = ax;
  const cx = wx + ax * 9;
  const cy = wy + ay * 9;
  for (let j = 0; j < 3; j++) {
    const i = j - 1;
    const sp = i * (0.03 + 0.3 * o);
    const off = i * 7.6;
    const L = LONG[j] * (1 - 0.42 * k);
    const b = f ? f[j] : 0;
    bone(
      j,
      cx + nx * off + ax * 4,
      cy + ny * off + ay * 4,
      a + sp + b * 0.6 - flip * 0.12 * (1 - o),
      L,
      a + sp * 1.12 + b * 1.3 - flip * (0.22 * (1 - o) + 2.1 * k),
      L * 0.8
    );
  }
  const t = p.thumb ?? 0.4;
  bone(
    3,
    cx - nx * 10 * flip - ax * 2,
    cy - ny * 10 * flip - ay * 2,
    a - flip * (0.35 + 0.95 * t),
    7,
    a - flip * (0.1 + 0.75 * t),
    5.5
  );
  put(108, cx + ax, cy + ay, 13.6 * 1.12);
  U[110] = way * a;
  U[111] = 13.6 * z;
}
/** Fills `to` for one arm at (x, y) of the Soul's 512 wide square: its list, and in `box` how far it reaches. */
export function limb(to, p, side, x, y, scale, [root, mid, tip, light]) {
  U = to.list;
  box = to.box;
  ox = x;
  oy = y;
  z = scale;
  way = side;
  box[0] = box[1] = 1e4;
  box[2] = box[3] = -1e4;
  arm(p, p.thick);
  hand(p);
  U[104] = p.open ?? 0;
  U.set(root, 112);
  U.set(mid, 116);
  U.set(tip, 120);
  U.set(light, 124);
}
