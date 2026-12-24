// How a Soul is drawn. His body is light in mist: dense in the middle, thin at the edge, lit from inside by
// lights that drift. Crisp are his head, his eyes and one fine line along his outline.
// He is one piece of clay underneath: arms run over into his sides in any pose (as Pixar rigged OOOOO,
// SIGGRAPH 2025). What stands before the light throws a soft shadow, what comes near darkens.
import { BALL, FREE, OPEN, PADDLE, THUMB, joints } from "./geometry.js";
import { len, sub, unit } from "./math.js";

/** How many places along an arm are known, and how many things can press on him. */
export const ARM = 14;
export const TOUCH = 7;
/** In how many arcs his outline is told, for where his arms run over into him. */
export const ARCS = 9;
export const LAMPS = 6;
export const HEAD_LAMPS = 5;
/** How many things can grow on his head, and how many rings can run over his skin at once. */
export const CROWN = 8;
export const RINGS = 4;
/** And how many on the floor, where something of him came down. */
export const POOLS = 4;
/** How many of those who stand close to him shine on him. */
export const KIN = 6;
/** How many hanging arms a picture of several can have, each with the slit beside it that you look through. */
export const SLITS = 24;

// One list of numbers for one Soul, sent once a frame and shared by all that draws him.
const places = [
  ["uVP", 4, "mat4"], ["uEye", 1], ["uRoot", 4, "mat4"], ["uSoft", 1], ["uBend", 1], ["uBelly", 1],
  ["uHead", 4, "mat4"], ["uFace", 1], ["uGaze", 1], ["uLidL", 1], ["uLidR", 1], ["uFormL", 1], ["uFormR", 1],
  ["uHeart", 1], ["uLook", 1], ["uMist", 1], ["uHeadBall", 1], ["uChest", 1], ["uBellyBall", 1], ["uScreen", 1],
  ["uHandL", 4, "mat4"], ["uHandR", 4, "mat4"], ["uBackL", 4, "mat4"], ["uBackR", 4, "mat4"],
  ["uLine", ARCS + 1, "list"], ["uCut", 1], ["uHalf", 1], ["uMelt", 1], ["uSkin", 1], ["uForm", 1], ["uTurn", 1], ["uTurnB", 1],
  ["uArm", ARM * 2, "list"], ["uArmX", ARM * 2, "list"], ["uDigit", 14, "list"], ["uTouch", TOUCH, "list"], ["uCap", 12, "list"],
  ["uLamp", LAMPS, "list"], ["uTint", LAMPS, "list"], ["uHLamp", HEAD_LAMPS, "list"], ["uHTint", HEAD_LAMPS, "list"],
  ["uTintB", LAMPS, "list"], ["uHTintB", HEAD_LAMPS, "list"], ["uRing", RINGS, "list"], ["uRingB", RINGS, "list"], ["uCrown", CROWN * 4, "list"],
  ["uPool", POOLS, "list"], ["uPlace", 1],
  // Two colours at once: which pattern (0: none) and how it is turned, for who he is and who he is turning into; how large
  // those two are; and the second set of colours of each.
  ["uPat", 1], ["uDims", 1], ["uFoot", 1],
  ["uTwo", LAMPS, "list"], ["uTwoB", LAMPS, "list"], ["uHTwo", HEAD_LAMPS, "list"], ["uHTwoB", HEAD_LAMPS, "list"],
  // From the brush (paint.js): where his painting lies on the page they are all painted on, and how he runs out at his picture's end.
  ["uPage", 1], ["uOut", 1],
  // Where his head sits on him, and how his skin goes along with it (`seated`, below; `nest` in rig.js).
  ["uTop", 1], ["uGo", 1], ["uIn", 1], ["uAxis", 1], ["uEgg", 3, "list"], ["uHood", 1], ["uDome", 1], ["uDomeB", 1], ["uFit", 1], ["uRim", 1],
  // Whoever stands close to him (KINDRED): how many, how warm it is among them, how large his floor is, how golden the rings on it;
  // and where that warmth comes from.
  ["uKin", 1], ["uWarm", 1], ["uKinA", KIN, "list"], ["uKinB", KIN, "list"], ["uKinC", KIN, "list"],
  ["uFront", 1], // his belly: how far it comes forward, and at what height
  // From the brush as well: when a picture is made of several moments, how far his head, his two hands and his body go from one to the
  // next, in pixels. Each moment runs out over that far, so that together they are one stroke, and not so many outlines.
  ["uApart", 1],
];
export const slots = {};
let next = 0;
let names = "";
for (const [name, n, kind] of places) {
  slots[name] = next * 4;
  if (kind === "mat4") names += `#define ${name} mat4(U[${next}],U[${next + 1}],U[${next + 2}],U[${next + 3}])\n`;
  else if (kind === "list") names += `#define ${name}(i) U[${next}+(i)]\n`;
  else names += `#define ${name} U[${next}]\n`;
  next += n;
}
export const SIZE = next * 4;

const HEADER = `#version 300 es
precision highp float;precision highp int;
layout(std140) uniform Soul{vec4 U[${next}];};
${names}
#define ARM ${ARM}
#define ROOT ${slots.uRoot / 4}
#define TIME uEye.w
float sq(float x){return x*x;}
float sat(float x){return clamp(x,0.,1.);}
${/* Where in his own picture this is, from 0 to 1. uPlace: where that picture lies on the canvas, and how far he runs out at its sides. */ ""}
#define HERE ((gl_FragCoord.xy-uPlace.xy)/uScreen.xy)
${/* And where that is on the page that all of them are painted on. */ ""}
#define THERE (uPage.xy+HERE*uPage.zw)
${/* Nothing of him is cut off by the end of his picture: over so much of it (side, top, bottom) he has run out before that. */ ""}
float leaving(vec2 s,vec3 e){if(e.x<=0.)return 1.;return smoothstep(0.,e.x,min(s.x,1.-s.x))*smoothstep(0.,e.y,1.-s.y)*smoothstep(0.,e.z,s.y);}
${/* uMist.x: he comes out of the floor. What of him is still below it lies flat on it, a pool of light. */ ""}
void risen(inout vec3 p,inout vec3 n){if(uMist.x<=0.)return;float y=p.y;p.y=mix(y,.5*(y+sqrt(y*y+.004)),uMist.x);n=normalize(mix(n,vec3(0.,.6,.8),uMist.x*(1.-smoothstep(-.12,.10,y))));}
${/* The deeper it lies, the less of its light comes through: 1 above the floor, nothing far below it. */ ""}
float shown(float y){return uMist.x<=0.?1.:mix(1.,smoothstep(-.80,-.04,y-.001/max(y,1e-5)),uMist.x);}
`;

// ---------------------------------------------------------------- one skin
// How far every place on him is from his heart, over his skin: round his body, over his shoulder down an arm to his
// fingers, up his neck to his crown. Whatever runs over him runs along this, so nothing on him is a part apart.
const WAY = `
${/* uTurnB.w at 1: from his crown down to his foot instead, as something runs that was poured over him. */ ""}
float wayBody(vec3 r){vec3 d=normalize(vec3(r.x,r.y-uForm.x*.5,r.z)+1e-5);return mix(acos(clamp(dot(d,vec3(0.,.25164,.96782)),-1.,1.))*1.02,3.1-2.2*r.y/uForm.x,uTurnB.w);}
${/* His arms and his head are as far from his heart as the part of his body they are beside: so all of him turns as one, and nobody */ ""}
${/* ever stands there with the arms of yesterday. */ ""}
float wayHead(vec3 q){return mix(.94+.17*acos(clamp(-q.y+.25*q.z,-1.,1.)),.45-.45*q.y,uTurnB.w);}
float wayArm(float u){return mix(1.02+.42*u,1.3+u,uTurnB.w);}
float torn(vec3 r){float a=uTurnB.x;return uTurnB.y*(.17*sin(r.x*4.7+r.y*3.1+a)*sin(r.y*5.9-r.z*3.7+a*1.7)+.085*sin(r.x*12.1+r.z*8.3-a)*sin(r.y*10.7-r.x*4.9+a*.6)+.04*sin(r.y*27.+r.x*19.)*sin(r.z*23.-r.y*17.+a));}
${/* uTurn: how far the new skin has come, how much the skin swells before it, how far the swelling is, its light. */ ""}
float turned(float way){float e=mix(.32,.13,uTurnB.w);return smoothstep(-e,e,uTurn.x-way);} ${/* what is poured has an edge */ ""}
${/* His shape goes over more slowly than his light: it flows where that runs. */ ""}
${/* uForm.y from 2 to 3: it goes over everywhere at once, by as much as that is above 2. So a drop divides to both sides alike (working.js). */ ""}
${/* What is furthest from his heart does not wait for it: the tip of a tail would still hang out at the side when the new skirt is there. It goes */ ""}
${/* in with his belly, before all the rest. Unless it is poured over him: that comes where it comes. */ ""}
float early(float way){return mix(max(way-1.65*max(way-1.45,0.),min(way,.35)),way,uTurnB.w);}
float shaped(float way){return uForm.y>1.5?uForm.y-2.:smoothstep(-.8,.8,uTurn.x-early(way)*.86-.1);}
float swell(float way){return uTurn.y*uForm.z*exp(-sq((uTurn.z-way)/.17));}
${/* Rings that run over his skin from where something happened. x: how far it lifts him there, y: how much light it carries. */ ""}
${/* Soft before and behind: with an edge at its front it would be a plate on his belly. */ ""}
vec2 rings(vec3 p){vec2 r=vec2(0);for(int i=0;i<4;i++){vec4 a=uRing(i),b=uRingB(i);if(a.w<-90.)continue;float d=length(p-a.xyz)-a.w;r+=b.xz*exp(-sq(d/(d>0.?b.y*1.25:b.y*1.6)));}return r;}
`;

// ---------------------------------------------------------------- how his body gives
const BODY = `
${/* Squash and stretch keep his volume, and most of it goes to his belly. He breathes in his chest. His belly */ ""}
${/* hangs behind when he moves, and he bends as a whole, from where he sits. */ ""}
vec4 gBent=vec4(1.,0.,1.,0.); ${/* how he is turned and bent there: cosine and sine of each, */ ""}
vec2 gOver=vec2(0.); ${/* and which way he bends */ ""}
vec3 soft(vec3 p){
 float H=uBend.w,h=p.y/H,s=uSoft.x,w=1./sqrt(max(s,.3));
 float chest=exp(-sq((h-.7)/.27)),low=smoothstep(-.02,.3,h)*(1.-smoothstep(.42,.95,h));
 p.xz*=1.+(w-1.)*mix(1.4,.62,sat(h));
 p.xz*=1.+uSoft.y*chest;p.y=p.y*s+uSoft.y*.3*H*smoothstep(.3,1.,h);
 p+=uBelly.xyz*low*(.62+.38*smoothstep(-.6,.9,p.z));
 p.xz*=1.+uBelly.w*low;
 p.x+=uSoft.w*sin(sat(h)*3.14159*1.5)*(1.-.35*h);
 float t=uSoft.z*h*h,c=cos(t),n=sin(t);p.xz=vec2(c*p.x+n*p.z,-n*p.x+c*p.z);gBent=vec4(c,n,1.,0.);
 ${/* The bend is a piece of a circle: his middle keeps its length. */ ""}
 vec2 b=uBend.xy;float l=length(b);
 if(l>1e-4){vec2 d=b/l;float a=l*max(h,0.),y=p.y,q=dot(p.xz,d),up=a>1e-3?sin(a)/a:1.,on=a>1e-3?(1.-cos(a))/a:a*.5;gBent.zw=vec2(cos(a),sin(a));gOver=d;
  vec2 rest=p.xz-d*q;p.y=up*y-q*sin(a);p.xz=rest+d*(on*y+q*cos(a));}
 return p;}
${/* His skin goes along with his head: the same as nested and seated in rig.js, where it is said how. uTop: the top of him at rest, */ ""}
${/* and how far down from there anything goes along. uGo: how far his skin goes with his head, and how much thinner his neck gets. */ ""}
${/* uIn: the middle of his head, and how much he holds it in him. uEgg: which way his head lies, over how large it is. uFit: how close to that egg his head really is. uHood: how high on his head the rim of the hood lies, how much lower in front, and whether his head ends there (uRim: the same line for his head). */ ""}
float gTop=0.; ${/* how far this place is from the top of him */ ""}
vec3 nested(vec3 P){gTop=length(P-uTop.xyz);if(uDomeB.y<=0.||gTop>=uDome.x)return P;
 float s=gTop/uDome.x,k=uDomeB.y*(1.-smoothstep(.6,1.,s));
 return vec3(P.x,mix(P.y,uDome.z-uDome.w*s*s,k),P.z)*vec2(mix(1.,uDome.y*s*(1.+uDomeB.x*(1.-s*s))/max(length(P.xz),1e-4),k),1.).xyx;}
vec3 seated(vec3 p){if(uIn.w<=0.&&gTop>=uTop.w)return p;vec3 d=p-uIn.xyz,a=uAxis.xyz;
 if(gTop<uTop.w){float t=sat((gTop-uDomeB.z)/(uTop.w-uDomeB.z)),e=1.-t;d+=uGo.xyz*e*e*e*(1.+3.*t*uDomeB.w);d-=(d-a*dot(d,a))*uGo.w*e*e;}
 if(uIn.w>0.){vec3 Y=uEgg(1).xyz,q=vec3(dot(d,uEgg(0).xyz),dot(d,Y),dot(d,uEgg(2).xyz));float y=q.y,sq_=uAxis.w;q.y*=y<0.?uEgg(2).w:1.;float l=length(q);l=max(mix(l,sqrt(length(q*q)),sq_),1e-3);
  if(l<5.){float c=q.y/l,rim=uHood.x-uHood.y*q.z/l,from=min(rim,0.),under=c<from?smoothstep(-.8,.1,gTop-uEgg(0).w):1.,at=max(max(c,from),-.8),fits=uFit.x+at*(uFit.y+at*(uFit.z+at*uFit.w)),fold=uEgg(1).w*(1.-.85*smoothstep(-.6,.4,c));vec3 to=d;
   if(under>0.){float deep=rim-c*max(l,1.),x=smoothstep(0.,.7,deep),lies=fits+.035*x,k=fold*x*(1.-smoothstep(.5,3.2,deep))+1e-3,over=max(k-abs(l-lies),0.);
    to*=mix(1.,mix(max(l,lies)+over*over/(4.*k),min(l,.8),smoothstep(0.,.22,c-rim)*(1.-smoothstep(1.,1.1,l)))/l,under*(1.-smoothstep(.86,.97,-c)));}
   if(under<1.){float deep=rim-q.y,x=smoothstep(0.,.7,deep),f=from*from,lies=fits*mix(sqrt(1.-f),sqrt(sqrt(1.-f*f)),sq_)+.035*x,r=max(mix(length(q.xz),sqrt(length(q.xz*q.xz)),sq_),1e-3),k=fold*x*(1.-smoothstep(.5,3.2,deep))+1e-3,over=max(k-abs(r-lies),0.);
    to+=(d-Y*(y/dot(Y,Y)))*(((max(r,lies)+over*over/(4.*k))/r-1.)*(1.-under));}
   d=mix(d,to,uIn.w);}}
 return uIn.xyz+d;}
${/* When only his head is left, his body has been drawn up into it: his shoulders first, and what he sits on last. */ ""}
vec3 placed(vec3 P,vec3 N,float way){
 vec3 p=(uRoot*vec4(seated(soft(nested(P))),1.)).xyz,n=normalize(mat3(uRoot)*N);p+=n*(swell(way)+rings(p).x);
 ${/* Where something presses he gives way, and swells a little round it. Round a thin neck that would be a ring: there it only gives way. */ ""}
 for(int i=0;i<${TOUCH};i++){vec4 t=uTouch(i);if(t.w<=0.)continue;float d=length(p-t.xyz)-t.w;
  if(d<.5){float g=.04*log(1.+exp(-d/.04));p-=n*g;p+=n*(i==0?.052*(1.-uDomeB.w)*exp(-sq((d-.10)/.13)):.03*exp(-sq((d-.12)/.08))*smoothstep(.02,.1,t.w));}}
 if(uCut.w>0.){float e=smoothstep(0.,1.,uCut.w*2.1-1.1*(1.-sat(P.y/uBend.w)));p=mix(p,uHeadBall.xyz-vec3(0.,uHeadBall.w*.3,0.),e);p.xz=mix(p.xz,uHeadBall.xz,sat(uCut.w*1.6)*(1.-e)*.35);}
 return p;}
${/* Where an arm grows out of him the two run over into one another, as clay does. Each side goes to the same */ ""}
${/* curve: the line where both skins and a soft fold between them would lie. */ ""}
${/* How wide an arm runs over into him, in the measures of the stage: a small one has a small fold. */ ""}
#define BIG uForm.z
#define FOLD (.42*uBend.z*BIG*(1.-smoothstep(.0,.25,uCut.w)))
float melt(int s){return s==0?uMelt.x:uMelt.y;}
${/* In the crook of his arm two parts of it are equally near: there which way and how far along go over from one to the other. */ ""}
float armField(vec3 p,int s,out vec3 g,out float u){float d=1e3,all=1e-20;g=vec3(0.,1e-20,0.);u=0.;int n=melt(s)>.001?ARM-1:10;
 for(int i=0;i<n;i++){vec4 a=uArm(s*ARM+i),b=uArm(s*ARM+i+1);vec3 e=b.xyz-a.xyz;float h=clamp(dot(p-a.xyz,e)/max(dot(e,e),1e-6),0.,1.);
  vec3 q=p-a.xyz-e*h;float l=length(q),r=mix(a.w,b.w,h),k=exp(-22.*clamp((l-r)/BIG,-1.,1.8));d=min(d,l-r);g+=q*(k/max(l,1e-5));u+=k*(float(i)+h);all+=k;}
 g=normalize(g);u/=all*float(ARM-1);return d;}
${/* How soft the fold is there: always at his shoulder, and a little of it all the way to where a hand begins; all along the arm while it */ ""}
${/* lies melted into his side. Where an arm hangs beside him (idle) that is so on top, where neck, shoulder and arm are one line; under it */ ""}
${/* (rest), in his armpit, it is short, and there the slit begins. */ ""}
float foldAt(float u,float m,float rest,float idle){return FOLD*mix(max((1.-smoothstep(mix(.28,.06,rest),mix(.74,.32,rest),u))*mix(.42,1.,smoothstep(0.,.16,u)),.3*(1.-idle)*(1.-smoothstep(.52,.78,u))),1.,smoothstep(.0,1.,m));}
${/* How far a place is from his body, and which way out is. q: where it is on him at rest. His outline is a few arcs: each begins at A.xy, is */ ""}
${/* 1./A.z long and as bent as A.w says. */ ""}
float bodyField(vec3 p,mat4 back,out vec3 g,out vec3 q){q=(back*vec4(p,1.)).xyz;float F=uForm.w,D=uCut.x,z=q.z/D;bool even=abs(F-2.)<.01;
 z-=uFront.x/D*exp(-sq((q.y-uFront.y)*2.))*smoothstep(-1.,1.,z/max(length(vec2(q.x,z)),1e-3));
 float r=max(even?length(vec2(q.x,z)):pow(pow(abs(q.x),F)+pow(abs(z),F),1./F),1e-4),near=1e3,h=0.;vec2 c=vec2(r,q.y),t=vec2(0,1),m=t;
 for(int i=0;i<${ARCS};i++){vec4 A=uLine(i);vec2 e=uLine(i+1).xy-A.xy,a=e*A.z,w=c-A.xy;float L=dot(e,a),x=dot(w,a),y=w.x*a.y-w.y*a.x,s=clamp((x+A.w*y*L)/max(1.+2.*A.w*y,.2),0.,L);
  vec2 k=vec2(x-s,y-A.w*s*(L-s));float l=dot(k,k);if(l<near){near=l;m=k;t=a;h=A.w*(L-2.*s);}}
 vec2 n=normalize(vec2(t.y,-t.x)-t*h),e=even?vec2(q.x,z)/r:sign(vec2(q.x,z))*pow(abs(vec2(q.x,z))/r,vec2(F-1.));
 g=normalize(transpose(mat3(back))*vec3(e.x*n.x,n.y,e.y*n.x/D));return sqrt(near)*(m.y>m.x*h?1.:-1.);}
${/* Puts a point of either skin on the clay both make together. mine: 0 it is his body's, 1 it is the arm's. */ ""}
${/* Where the two run on in the same direction there is no fold, so nothing swells there. */ ""}
float gFold=0.; ${/* how deep in such a fold this place lies: no light from behind comes there */ ""}
vec3 gBody; ${/* and which way out of his body is there */ ""}
${/* ga, u, far: what armField says of where it begins, when that is known already (far below 99). */ ""}
void fold(inout vec3 q,out vec3 G,int s,mat4 back,float mine,vec3 ga,float u,float far){vec3 o,up=normalize(U[ROOT+1].xyz);float m=melt(s),idle=s==0?uMelt.z:uMelt.w,eb=0.,ea=0.;
 for(int i=0;i<3;i++){float b=bodyField(q,back,gBody,o),r=i==0&&far<99.?far:armField(q,s,ga,u);
  ${/* Its own skin lies where it lies: by so much as the few arcs, or the straight pieces of an arm, are off it here, they are moved. */ ""}
  if(i==0){eb=(1.-mine)*b;ea=mine*r;}b-=eb;r-=ea;
  float c=dot(gBody,ga),k=foldAt(u,m,idle*(1.-m)*(1.-smoothstep(-.30,.45,dot(normalize(gBody+ga+vec3(0.,1e-4,0.)),up))),idle)*clamp(.03+sqrt(max(1.-c,0.)),.12*m,1.15)*(1.-.66*smoothstep(.6,1.,m))+.004,x=max(k-abs(b-r),0.)/k,f=min(b,r)-x*x*k*.25;
  ${/* Where there is no fold between the two, what lies in the other goes on a little way in there: skin exactly on skin, and light would come through. */ ""}
  if(f<0.)f=min(f+(1.-x)*sat(1.-20.*k)*.012*BIG,0.);
  G=mix(gBody,ga,b<r?.5*x:1.-.5*x);q-=G*f/max(dot(G,G),.25);gFold=x*smoothstep(.02,.12*BIG,k)*smoothstep(.04,.66,1.-c);}G=normalize(G);}
${/* So far from an arm nothing of him takes notice of it. u: about where along the arm that is. */ ""}
float reach(int s,float u){return min(FOLD*1.2,1.16*foldAt(u,melt(s),0.,s==0?uMelt.z:uMelt.w)+.01*BIG);}
${/* Most of him is nowhere near an arm: that is told from its two bones alone. */ ""}
bool alone(vec3 p,int s){vec4 a=uCap(s*6),b=uCap(s*6+1);vec3 c=uCap(s*6+3).xyz,e=b.xyz-a.xyz,f=c-b.xyz,w=p-a.xyz,v=p-b.xyz;w-=e*clamp(dot(w,e)/max(dot(e,e),1e-5),0.,1.);v-=f*clamp(dot(v,f)/max(dot(f,f),1e-5),0.,1.);
 return min(dot(w,w),dot(v,v))>sq(FOLD*1.2+max(a.w,b.w)+.14*BIG);}
struct Skin{vec3 p,n;float way,fold;};
${/* About which way out is, where only one place is known: as at rest, and turned and bent with him. */ ""}
vec3 roughly(vec3 n){n.xz=vec2(gBent.x*n.x+gBent.y*n.z,-gBent.y*n.x+gBent.x*n.z);float q=dot(n.xz,gOver);n.xz+=gOver*((gBent.z-1.)*q+gBent.w*n.y);n.y=gBent.z*n.y-gBent.w*q;return normalize(mat3(uRoot)*n);}
${/* a: where this place is on who he is, b: on who he is turning into. The change comes by, and it goes from one to the other. */ ""}
vec3 form(vec3 a,vec3 b,out float way){way=wayBody(a)+torn(a);return uForm.y<.5?a:mix(a,b,shaped(way-torn(a)*uTurnB.w));} ${/* what is poured has a ragged edge, and what it makes of him has not */ ""}
${/* The same for a place right beside it. Where nothing changes nobody asks how far that one is from his heart. */ ""}
vec3 beside_(vec3 a,vec3 b,float way,out float w){if(uForm.y<.5&&uTurn.y==0.){w=way;return a;}return form(a,b,w);}
Skin skin(vec3 aP,vec3 aN,vec3 aT,vec3 bP,vec3 bN,vec3 bT){
 Skin z;float e=.014*uForm.z,w0,w1,w2;vec3 P=form(aP,bP,w0),N=normalize(mix(aN,bN,uForm.y*shaped(w0))+1e-5),a=placed(P,N,w0);
 z.p=a;z.way=w0;z.fold=0.;z.n=roughly(N);bool far=uCut.w>.24||(alone(a,0)&&alone(a,1));
 ${/* Unless an arm is near it: where that runs over into him his skin goes elsewhere, and the slit beside it has to end where it always did. */ ""}
 if(far&&away_(a,z.n))return z;
 vec3 aB=cross(aN,aT),bB=cross(bN,bT),Pt=beside_(aP+aT*e,bP+bT*e,w0,w1),Pb=beside_(aP+aB*e,bP+bB*e,w0,w2),b=placed(Pt,N,w1),c=placed(Pb,N,w2),n=normalize(cross(b-a,c-a)+1e-9);z.n=n;
 if(!far)for(int s=0;s<2;s++){if(alone(a,s))continue;vec3 g,q=a,G;float u,d=armField(a,s,g,u);z.fold=max(z.fold,1.-smoothstep(.03*BIG,.22*BIG,d));if(d>reach(s,u))continue;
  fold(q,G,s,s==0?uBackL:uBackR,0.,g,u,d);float deep=smoothstep(-.03*BIG,-.13*BIG,d),near=1.-smoothstep(FOLD*.8,FOLD*1.2,d);
  z.p=mix(mix(a,q,near),a-n*.03*BIG,deep);z.n=normalize(n+(G-gBody)*near);z.fold=max(z.fold,gFold*near);}
 return z;}
`;

// ---------------------------------------------------------------- light
// What takes long to find out about a place, and is almost the same a little further on: how much of the sky and of each light comes
// there, what colour it has there, and what shines on it from those round him. Every corner finds that out, and between them it goes on
// evenly. His triangles are hardly larger than a pixel or two, and for each of them a graphics card asks four pixels, eight or twelve:
// so asked pixel by pixel all of this was worked out ten times as often. What changes fast, his edge and his eyes, is still asked there.
// vLight: the sky, and his three lights. vBase: his colour, and how near an arm is. vGlow: what shines there besides, and how close an arm
// lies beside it.
const KNOWN = `vec4 vLight,vBase,vGlow;
`;
// Whoever stands close to him, one or all of them in a hug (together.js). Each is one thick line from his foot to his crown, and
// the colour he shows this way. Where he is near he keeps the sky away as an arm would, and shines there himself: so between two
// who touch there is a soft dark crease, and beside it each has the light of the other. Nobody there: nothing is worked out.
const KINDRED = `
vec3 kindred(vec3 p,vec3 n,vec3 base,inout Shade s){vec3 c=vec3(0),mine=base/max(max(base.r,max(base.g,base.b)),.05);
 for(int i=0;i<int(uKin.x);i++){vec4 a=uKinA(i),b=uKinB(i),k=uKinC(i);vec3 e=b.xyz-a.xyz,w=p-a.xyz;float h=sat(dot(w,e)/max(dot(e,e),1e-5)),r=mix(a.w,b.w,h);vec3 d=w-e*h;float l=max(length(d),1e-4),gap=max(l-r,0.);
  ${/* How much of him is seen from here, and how near he is: right where they touch it is dark, a little further on there is his light. */ ""}
  float o=sat(.12-.88*dot(n,d)/l)*sq(r/max(l,r))*k.w,dark=o*exp(-sq(gap/.13)),near=exp(-sq(gap/.42));
  s.sky*=1.-.60*o-.30*dark;s.key*=1.-k.w*.42*(1.-limbShade(p,KEY,a,b,1.7));
  c+=deeper(k.rgb,.35)*(mine*.75+.25)*o*(.12+.44*near)*(1.-.62*dark);}
 ${/* And the warmth among them, from the middle of them all. */ ""}
 if(uWarm.w>0.){vec3 d=uWarm.xyz-p;float l=max(length(d),1e-3);c+=mix(base,vec3(1.),.45)*vec3(1.15,.60,.30)*uWarm.w*sat(.40+.66*dot(n,d)/l)*exp(-sq(l/1.45));}
 return c;}
`;
const GLOW = `
${/* Where the second of his two colours lies, 0 to 1. r: the place on him at rest, across and deep in halves of his width, up in */ ""}
${/* his height. limb: along his arm, 0 at his shoulder, 1 at his wrist, or less than nought elsewhere. head: 1 on his head. */ ""}
float soft_(float x,float w){return smoothstep(-w,w,x);}
float pattern(float kind,float a,vec3 r,float limb,float head){
 if(kind<.5)return 0.;
 bool arm=limb>=0.;float w=.055,at=atan(r.x,r.z+1e-4);
 if(kind<1.5)return soft_(r.x+.17*sin(r.y*3.6+a)*(1.-.4*head),w); ${/* halves */ ""}
 if(kind<2.5)return 1.-soft_(r.y-.40-.045*sin(at*2.+a)-.025*sin(at*5.-a),.045); ${/* dipped */ ""}
 if(kind<3.5)return arm?0.:max(head,soft_(r.y-.74-.03*sin(at*3.+a),.04)); ${/* a hood */ ""}
 if(kind<4.5)return arm||head>.5?0.:(1.-soft_(length(vec2(r.x/.60,(r.y-.37)/.33))-1.,.2))*smoothstep(0.,.3,r.z); ${/* his belly */ ""}
 if(kind<5.5)return arm?soft_(limb-.72,.10):head>.5?0.:1.-soft_(r.y-.15-.02*sin(at*3.+a),.035); ${/* his hands and his foot */ ""}
 if(kind<6.5)return soft_(sin((arm?limb*4.2:at+r.y*6.4)+a)+.1,.30); ${/* round him */ ""}
 if(kind<7.5)return soft_(sin(r.x*2.9+a)*sin(r.y*4.4+a*1.7)+.62*sin(r.x*4.7-r.z*3.3+a*2.3)*sin(r.y*6.3+r.z*3.9-a)-.06,.13); ${/* marble */ ""}
 if(kind<8.5)return head; ${/* his head */ ""}
 return arm?1.-soft_(limb-.84,.07):head>.5?0.:soft_(r.y-.44-.02*sin(at*3.+a),.04);} ${/* a jumper */ ""}
vec2 gPat=vec2(0.);
void dressed(vec3 A,vec3 B,float limb,float head){gPat=vec2(pattern(uPat.x,uPat.y,A,limb,head),pattern(uPat.z,uPat.w,B,limb,head));}
void onLimb(int side,float u){float s=side==0?-1.:1.;vec3 r=vec3(s*(.80+.3*u),.80-.46*u,.12);dressed(r,r,u,0.);}
${/* uFoot.z: how far the two colours of his head have been stirred round. */ ""}
void onHead(vec3 q){float c=cos(uFoot.z),s=sin(uFoot.z);q.xy=vec2(c*q.x-s*q.y,s*q.x+c*q.y);vec3 r=vec3(q.x*.42,1.02+q.y*.17,q.z*.4);dressed(r,r,-1.,1.);}
const vec3 KEY=vec3(.440,.705,.556),RIM_L=vec3(-.80,.32,-.51),RIM_R=vec3(.68,.50,-.54);
vec3 lin(vec3 c){return pow(max(c,0.),vec3(2.2));}
vec3 deeper(vec3 c,float k){float y=dot(c,vec3(.21,.72,.07));return max(mix(vec3(y),c,1.+k),0.);}
${/* Two colours lie on him with an edge between them: that is asked in every pixel. */ ""}
bool dyed(){return uPat.x+uPat.z>.5;}
${/* How bright he is, and how golden among others. */ ""}
vec3 much(){return uWarm.w<0.?vec3(uLook.x):uLook.x*mix(vec3(1.),vec3(1.13,1.02,.88),uKin.y);}
${/* uWarm.w below nought: he is dark, and his light goes on from one place (uWarm.xyz). So far from there it has come by now; behind that he */ ""}
${/* is as he always is, and before it there is only what others shine on him. */ ""}
float woken(vec3 p){return uWarm.w>=0.?1.:1.-smoothstep(0.,.62,length(p-uWarm.xyz)+uWarm.w+.62);}
${/* How much of the sky a ball or a limb takes away, and how softly it stands before a light. */ ""}
float ballOcc(vec3 p,vec3 n,vec3 c,float r){vec3 d=c-p;float l=max(length(d),r*.96),h=dot(n,d);
 if(h<r)h=pow(clamp((h+r)/(2.*r),0.,1.),1.5)*r;return 1.-clamp(h*r*r/(l*l*l),0.,1.);}
float limbOcc(vec3 p,vec3 n,vec4 a,vec4 b){vec3 e=b.xyz-a.xyz,w=p-a.xyz;float h=clamp(dot(w,e)/max(dot(e,e),1e-5),0.,1.),r=mix(a.w,b.w,h);vec3 d=w-h*e;float l=max(length(d),1e-4);vec3 u=-d/l;
 l=max(l,r*.98);return 1.-sat(max(0.,.12+.88*dot(u,n))*r*r/(l*l));}
float ballShade(vec3 p,vec3 l,vec3 c,float r,float k){vec3 o=p-c;float b=dot(o,l),d=sqrt(max(dot(o,o)-b*b,0.))-r;return b>0.?1.:mix(1.,smoothstep(-.35,1.,k*d/max(-b,1e-3)),smoothstep(0.,.25*r,-b));}
float limbShade(vec3 p,vec3 l,vec4 a,vec4 b,float k){vec3 e=b.xyz-a.xyz,o=p-a.xyz;float od=dot(o,l),de=dot(l,e),ee=dot(e,e),oe=dot(o,e);
 float h=clamp((oe-od*de)/max(ee-de*de,1e-4),0.,1.);vec3 m=a.xyz+e*h-p;float t=dot(m,l),r=mix(a.w,b.w,h);if(t<0.)return 1.;
 ${/* What is only just before the light throws no shadow yet: or where two hands touch it would end in a hard line. The same goes for a ball. */ ""}
 return mix(1.,smoothstep(-.45,1.,k*(length(m-l*t)-r)/max(t,1e-3)),smoothstep(0.,.5*r,t));}
struct Shade{float sky,key;vec2 rim;};
float gNear=0.; ${/* how much of the sky an arm keeps from his body here, or his body from an arm */ ""}
float gHead=1.; ${/* and how much his head leaves of it */ ""}
${/* Whether he himself is behind this place, seen from the eye, rather than the air. */ ""}
float before(vec3 p,vec3 v,vec4 b){return 1.-smoothstep(.95,1.32,length(cross(b.xyz-p,v))/max(b.w,1e-3));}
${/* me: 0 body, 1 head, 2 left arm, 3 right arm. */ ""}
Shade shades(vec3 p,vec3 n,int me){Shade s=Shade(1.,1.,vec2(1.));
 if(me!=1){gHead=ballOcc(p,n,uHeadBall.xyz,uHeadBall.w);s.sky*=mix(1.,gHead,.62);s.key*=mix(1.,ballShade(p,KEY,uHeadBall.xyz,uHeadBall.w,1.5),.42);}
 if(me!=0){float c=ballOcc(p,n,uChest.xyz,uChest.w),b=ballOcc(p,n,uBellyBall.xyz,uBellyBall.w);s.sky*=mix(1.,min(c,b),me==1?.86:.62);
  if(me!=1){gNear=1.-min(c,b);s.key*=mix(1.,min(ballShade(p,KEY,uChest.xyz,uChest.w,1.6),ballShade(p,KEY,uBellyBall.xyz,uBellyBall.w,1.6)),.6);
   ${/* An arm before his body: the lights at his back do not come round him. */ ""}
   vec3 a=normalize(RIM_L),z=normalize(RIM_R);s.rim=vec2(min(ballShade(p,a,uChest.xyz,uChest.w,1.8),ballShade(p,a,uBellyBall.xyz,uBellyBall.w,1.8)),min(ballShade(p,z,uChest.xyz,uChest.w,1.8),ballShade(p,z,uBellyBall.xyz,uBellyBall.w,1.8)));
   vec3 v=normalize(uEye.xyz-p);s.rim*=1.-.88*max(before(p,v,uChest),before(p,v,uBellyBall));}}
 for(int a=0;a<2;a++){if(me==2+a)continue;float o=1.,k=1.;for(int i=0;i<3;i++){if(me==0&&i==((a==0?uMelt.x:uMelt.y)<.5?0:2))continue;vec4 A=uCap(a*6+i*2),B=uCap(a*6+i*2+1);o*=limbOcc(p,n,A,B);k=min(k,limbShade(p,KEY,A,B,2.2));}
  ${/* Where two parts of an arm come together over him it does not get dark twice: in the crook of an arm it is deeper, and no dark spot. */ ""}
  o=max(o,.30+.42*o);if(me==0)gNear=max(gNear,1.-o);
  s.sky*=mix(1.,o,me==0?.62:.80);s.key*=mix(1.,k,me==0?.5-.38*smoothstep(.25,.7,1.-o):.5);
  ${/* An arm that hangs beside him stands before the light at his back on that side. */ ""}
  if(me==0){vec3 l=normalize(a==0?RIM_L:RIM_R);float z=1.;if(dot(n,l)>-.3)for(int i=0;i<3;i++)z=min(z,limbShade(p,l,uCap(a*6+i*2),uCap(a*6+i*2+1),1.5));z=mix(1.,z,.9);if(a==0)s.rim.x*=z;else s.rim.y*=z;}}
 return s;}
${/* What of that his arms take from a place on an arm: the same as in shades(p,n,0), for where nothing else of it counts. */ ""}
void nearArms(vec3 p,vec3 n){for(int a=0;a<2;a++){float o=1.;for(int i=0;i<3;i++)if(i!=((a==0?uMelt.x:uMelt.y)<.5?0:2))o*=limbOcc(p,n,uCap(a*6+i*2),uCap(a*6+i*2+1));gNear=max(gNear,1.-max(o,.30+.42*o));}}
${/* The lights inside him, seen from p looking in: near ones and ones in the line of sight count most. */ ""}
float gNew=0.,gEdge=0.; ${/* how far this place has turned into what he is becoming, and how near the change is */ ""}
void change(float way){
 ${/* It begins as a glow in his heart that comes up as it spreads. A small round spot with an edge would be a navel. */ ""}
 float born=mix(smoothstep(-.20,.70,uTurn.x),1.,uTurnB.w);gNew=turned(way)*born;gEdge=.8*exp(-sq((uTurn.x+.10-way)/.27))*mix(.25,1.,born);}
${/* However far away it is, as his hand in a very wide hug, it still has the colour of the nearest of them. */ ""}
vec3 inner(vec3 p,vec3 v,float deep,float wide){vec3 c=vec3(0);float s=1e-28;
 for(int i=0;i<${LAMPS};i++){vec4 b=uLamp(i),k=uTint(i);vec3 h=b.xyz-p;h+=v*clamp(dot(h,-v),0.,deep);float w=b.w*exp(-min(dot(h,h)*k.w*wide,60.));c+=mix(mix(k.rgb,uTwo(i).rgb,gPat.x),mix(uTintB(i).rgb,uTwoB(i).rgb,gPat.y),gNew)*w;s+=w;}return c/s;}
vec3 inner(vec3 p,vec3 v,float deep){return inner(p,v,deep,1.);}
vec3 headInner(vec3 q){float t=TIME*.35;q.xy+=vec2(sin(q.y*2.3+t),cos(q.x*2.1-t*.8))*.09;vec3 c=vec3(0);float s=1e-28;
 for(int i=0;i<${HEAD_LAMPS};i++){vec4 b=uHLamp(i),k=uHTint(i);vec3 h=b.xyz-q;float w=b.w*exp(-min(dot(h,h)*k.w,60.));c+=mix(mix(k.rgb,uHTwo(i).rgb,gPat.x),mix(uHTintB(i).rgb,uHTwoB(i).rgb,gPat.y),gNew)*w;s+=w;}return c/s;}
${KINDRED}
${/* His head and his body are one light. Close to each other they take on each other's colour, and where one keeps */ ""}
${/* the sky from the other it shines there itself: under his chin it is never dark. */ ""}
vec3 headSkin(vec3 p){mat4 M=uHead;vec3 d=p-M[3].xyz,q=vec3(dot(M[0].xyz,d)/dot(M[0].xyz,M[0].xyz),dot(M[1].xyz,d)/dot(M[1].xyz,M[1].xyz),dot(M[2].xyz,d)/dot(M[2].xyz,M[2].xyz))/uHalf.xyz;q/=max(length(q),1e-3);vec2 mine=gPat;onHead(q);vec3 c=headInner(q);gPat=mine;return c;}
vec3 bodyBase(vec3 p,vec3 n,vec3 v,float off,vec3 head){float k=uCut.z*uForm.z;vec3 c=inner(p-n*.12*k,v,.55*k);return mix(c,head,.42*exp(-sq(max(off,0.)/.20)));}
${/* Further from his head than this nothing of its colour is left on what is not his body. */ ""}
vec3 bodyBase(vec3 p,vec3 n,vec3 v){float off=length(p-uHeadBall.xyz)-uHeadBall.w;return bodyBase(p,n,v,off,off<.55?headSkin(p):vec3(0.));}
vec3 armBase(vec3 p,vec3 n,vec3 v,float u,int side){vec3 c=inner(p-n*.1*uCut.y*uForm.z,v,.35*uCut.y*uForm.z,.55),l=mix(mix(uTint(0).rgb,uTwo(0).rgb,gPat.x),mix(uTintB(0).rgb,uTwoB(0).rgb,gPat.y),gNew);return mix(c,l,smoothstep(.4,1.2,u)*(side==1?.22:.10));}
`;
// A corner says what it knows. more: what else shines there, and beside: how close an arm lies.
const TOLD = `
void told(vec3 p,vec3 n,vec3 base,Shade s,vec3 more,float beside){vec3 kin=uKin.x>0.?kindred(p,n,base,s):vec3(0.);vLight=vec4(s.sky,s.key,s.rim);vBase=vec4(base,gNear);vGlow=vec4(kin*much()+more,beside);}
${/* What looks away from you is never seen, so nobody has to know more of it. A little further round it still counts: a triangle has three corners. */ ""}
bool away_(vec3 p,vec3 n){return dot(n,normalize(uEye.xyz-p))<-.3;}
void untold(){vLight=vec4(.5,.5,1.,1.);vBase=vec4(uTint(0).rgb,0.);vGlow=vec4(0.);}
`;
const LIT = `
${/* thick: how much mist the eye looks through, 0 to 1. crisp: a skin (his head) or none (his body). deep: how deep in a fold of his skin */ ""}
${/* this place lies: the lights at his back do not reach it. */ ""}
vec3 lit(vec3 base,vec3 p,vec3 n,vec3 v,float thick,float crisp,float deep){
 ${/* Beside the last triangle of an edge these go on a little further than any corner said. */ ""}
 vec4 s=clamp(vLight,0.,1.);
 float nv=sat(dot(n,v)),nl=dot(n,KEY),night=uLook.w,f=1.-nv;
 vec3 ao=pow(vec3(s.x),1.75-1.05*base);
 ${/* In mist light goes round: the far side is not dark but deep. */ ""}
 float form=smoothstep(mix(-1.15,-.75,crisp),1.,nl);vec3 key=mix(vec3(.30,.27,.52),vec3(1.06,1.02,.98),form*mix(.45,1.,s.y));
 vec3 c=mix(deeper(base,.55),base,sat(form*1.3))*key*mix(vec3(1.),ao,.92);
 c+=base*vec3(.05,.07,.14)*(n.y*.5+.5)*ao;
 ${/* His heart, from the inside. */ ""}
 vec3 h=uHeart.xyz-uEye.xyz;float off=length(h+v*dot(h,-v));vec3 warm=mix(mix(uTint(1).rgb,uTintB(1).rgb,gNew),vec3(1.),.25);
 c+=warm*uHeart.w*(exp(-sq(off/(.34*uCut.z*uForm.z)))*.085+exp(-sq(off/(.85*uCut.z*uForm.z)))*.085)*nv*ao*(1.-.6*crisp);
 ${/* Two lights at his back, cool and warm, that fan out in his edge as in a prism. */ ""}
 float rl=smoothstep(-.3,.9,dot(n,normalize(RIM_L)))*s.z,rr=smoothstep(-.3,.9,dot(n,normalize(RIM_R)))*s.w;
 vec3 fan=vec3(pow(f,1.9),pow(f,2.6),pow(f,2.2))*mix(1.,.55,crisp);
 ${/* uMist.w: how much of his own colour they have. Pink light on a green skin goes grey. */ ""}
 vec3 mine=base/max(max(base.r,max(base.g,base.b)),.05);
 c+=(mix(vec3(1.05,.42,.95),mine*.95,uMist.w)*rl*.95+mix(vec3(.66,.96,1.10),mine,uMist.w*.6)*rr*.85)*fan*uLook.y*mix(.12,1.,s.x*s.x)*mix(.8,1.15,night)*(1.-.9*deep);
 ${/* What is thin lets the light behind it through. */ ""}
 c+=deeper(base,.4)*(1.-thick)*(.10+.26*pow(f,1.4)*(1.-.8*deep))*mix(.5,1.,s.x);
 vec3 hv=normalize(KEY+v);float nh=sat(dot(n,hv));
 c+=vec3(1.,.98,.95)*(pow(nh,9.)*mix(.07,.05,crisp)+crisp*pow(nh,26.)*.16)*s.y;
 ${/* Where an arm lies on him the two shine into each other: there it is never dark, only deeper. */ ""}
 c+=deeper(base,.45)*sat(vBase.a)*.17;
 ${/* Where he is changing, light breaks out from under his skin. */ ""}
 ${/* On a white page it keeps more of its colour: white on white, his hand would be gone for a moment. */ ""}
 ${/* What is light already gets least of it. */ ""}
 vec3 more=mix(mix(warm,mine,.7),warm,night)*(uTurn.w*gEdge*mix(.5,1.,night)+rings(p).y*mix(.8,1.,night))*mix(1.-.9*sat(dot(c,vec3(.3,.59,.11))*1.15),1.,night);
 c+=more;if(uWarm.w<0.){float on=woken(p);c=c*on+mix(base,warm,.5)*on*(1.-on)*1.5;}
 return c*much()+max(vGlow.rgb,0.);}
`;
const FILM = `
${/* One fine line of light just inside his outline. It comes and goes along the way. */ ""}
float outline(float nv,vec3 q,float at){float w=max(fwidth(nv),1e-4),l=1.-smoothstep(w*.55,w*1.45,abs(nv-at));
 return l*smoothstep(.05,.8,.5+.5*sin(q.y*2.6+q.x*1.3+1.2+sin(TIME*.4+q.z*2.)*.6))*(1.-smoothstep(.02,.09,w));}
${/* No banding: the last step of 1/255 is shaken loose. */ ""}
float grain(vec2 p){return fract(52.9829189*fract(dot(p,vec2(.06711056,.00583715))))-.5;}
vec3 shaken(vec3 c){return min(c+grain(gl_FragCoord.xy)/255.,1.);}
vec3 film(vec3 c){return shaken(toned(c));}
float mist(float nv,float dense){return 1.-exp(-dense*nv*(1.+nv));}
`;
const TONE = `
vec3 toned(vec3 c){c=max(c,0.);float m=max(c.r,max(c.g,c.b));c*=(1.+m*.10)/(1.+m*m*.17+m*.10);return pow(c,vec3(1./2.2));}
`;
const LIGHT = `${WAY}${GLOW}in ${KNOWN}${LIT}${TONE}${FILM}`;
/** What a corner needs to find all that out. */
const CORNER = `out ${KNOWN}${GLOW}${TOLD}`;
// What is only painted to be softened is finished in its corners altogether, all but the last step of its colour. Unless two colours meet on him.
const WHOLE = `${LIT}${TONE}out vec3 vDone;void undone(){untold();vDone=toned(uTint(0).rgb*.55*uLook.x);}`;

// How what is crisp runs out into his soft edge: uSkin.y is how far in he is still see-through. The edge itself is made
// when the painting is laid down, one for all of him.
const EDGE = `
${/* The last pixel before a surface turns away is only half his: seen from the side, the square of nv goes evenly to nothing. */ ""}
float last(float nv,float apart){float q=nv*nv;return sat(q/max(length(vec2(dFdx(q),dFdy(q)))*(1.2+apart),1e-5));}
float ends(float nv,float wide,float apart){return smoothstep(0.,max(uSkin.y*wide,.015),nv)*last(nv,apart);}
${/* At night the light in the air also lies over his body (see lay). What is crisp gets the same, or his hands would be duller than his arms. */ ""}
uniform sampler2D uNear,uWidely;
void lay(vec3 c,float a){vec2 q=THERE;vec3 g=(texture(uNear,q).rgb*.60+texture(uWidely,q).rgb*.62)*uSkin.z;g=max(mix(vec3(dot(g,vec3(.3,.59,.11))),g,1.5),0.)*.07*uLook.w;a*=leaving(HERE,uOut.xyz);o=vec4(min(film(c)+g,1.)*a,a);}
`;
const OUT = `out vec4 o;void give(vec3 c,float a){o=vec4(film(c)*a,a);}`;
const DONE = `in vec3 vDone;out vec4 o;void give(vec3 toned_,float a){o=vec4(shaken(toned_)*a,a);}`;
// What is crisp asks the painting under it: how far away he is there, and what colour. Nothing is cut off
// by his body; it sinks into it.
const UNDER = `
uniform sampler2D uPaint;uniform highp sampler2D uDeep; ${/* how far away: a phone would read it far too roughly otherwise */ ""}
float away(float z){return 2.*.5*60./(60.+.5-(z*2.-1.)*(60.-.5));}
float seen(float slack,float width){vec2 s=vec2(textureSize(uDeep,0)),q=THERE*s-.5,f=fract(q);ivec2 i=ivec2(floor(q)),m=ivec2(s)-1;float mine=away(gl_FragCoord.z);
 vec4 z=vec4(away(texelFetch(uDeep,clamp(i,ivec2(0),m),0).r),away(texelFetch(uDeep,clamp(i+ivec2(1,0),ivec2(0),m),0).r),away(texelFetch(uDeep,clamp(i+ivec2(0,1),ivec2(0),m),0).r),away(texelFetch(uDeep,clamp(i+ivec2(1,1),ivec2(0),m),0).r)),w=vec4((1.-f.x)*(1.-f.y),f.x*(1.-f.y),(1.-f.x)*f.y,f.x*f.y);
 ${/* Where all four lie on one surface it goes on evenly between them, or the line where two of them meet would be a stair. Where one thing ends */ ""}
 ${/* before another, each of them has its say. */ ""}
 float lo=min(min(z.x,z.y),min(z.z,z.w)),hi=max(max(z.x,z.y),max(z.z,z.w));
 return mix(smoothstep(-width,0.,dot(z,w)+slack-mine),dot(smoothstep(-width,0.,z+slack-mine),w),smoothstep(.08,.24,hi-lo));}
`;
const FORMS = `layout(location=0) in vec3 aP;layout(location=1) in vec3 aN;layout(location=2) in vec3 aT;layout(location=3) in vec3 bP;layout(location=4) in vec3 bN;layout(location=5) in vec3 bT;
`;
const BESIDE = `
${/* Right beside an arm that lies against him it is a little darker. */ ""}
float beside(vec3 p){float c=0.;for(int s=0;s<2;s++){float m=s==0?uMelt.x:uMelt.y;if(m<.02)continue;float d=9.;for(int i=2;i<ARM-2;i++){vec4 a=uArm(s*ARM+i),b=uArm(s*ARM+i+1);vec3 e=b.xyz-a.xyz,w=p-a.xyz;float h=clamp(dot(w,e)/max(dot(e,e),1e-6),0.,1.);d=min(d,length(w-e*h)-mix(a.w,b.w,h));}c+=m*exp(-max(d,0.)/(.07*uForm.z));}return min(c,1.);}
`;
const body = {
  vertex: `${HEADER}${WAY}${CORNER}${WHOLE}${BODY}${BESIDE}${FORMS}
out vec3 vP,vN,vA,vB;out float vWay,vH,vFold;
void main(){vA=aP*uDims.xyx;vB=bP*uDims.zwz;Skin k=skin(aP,aN,aT,bP,bN,bT);risen(k.p,k.n);vP=k.p;vN=k.n;vH=mix(k.p.y/BIG,mix(aP.y,bP.y,uForm.y*shaped(k.way)),uMist.x);vWay=k.way;vFold=k.fold;gl_Position=uVP*vec4(k.p,1.);
 vec3 p=vP,n=vN;vDone=vec3(0.);if(away_(p,n)){undone();return;}
 vec3 v=normalize(uEye.xyz-p);change(vWay);dressed(vA,vB,-1.,0.);float off=length(p-uHeadBall.xyz)-uHeadBall.w;vec3 head=headSkin(p),base=bodyBase(p,n,v,off,head);Shade s=shades(p,n,0);
 told(p,n,base,s,head*(((1.-gHead)*.34+.10*exp(-sq(off/.34))*uLook.z)*woken(p)),beside(p));
 if(!dyed())vDone=toned(lit(base,p,n,v,.9,0.,vFold)*(1.-.16*vGlow.a));}`,
  fragment: `${HEADER}${LIGHT}${DONE}
in vec3 vP,vN,vA,vB;in float vWay,vH,vFold;
void main(){vec3 c=vDone;if(dyed()){vec3 n=normalize(vN),v=normalize(uEye.xyz-vP);change(vWay);dressed(vA,vB,-1.,0.);c=toned(lit(bodyBase(vP,n,v),vP,n,v,.9,0.,vFold)*(1.-.16*sat(vGlow.a)));}
 give(c,mix(smoothstep(-.03,uMist.y,vH),1.,sat(uCut.w*2.))*shown(vP.y));}`,
};

const ARM_SKIN = `
vec4 armPlace(int s,int i){return uArm(s*ARM+clamp(i,0,ARM-1));}
${/* u: how far along (0 shoulder, 1 wrist). r: which way round. e: over the round end, -1 to 1. */ ""}
void armSkin(int s,float u,vec2 r,float e,out vec3 p,out vec3 n,out float way,out float deepest){deepest=0.;way=wayArm(u);vec3 T;vec3 lie=vec3((s==0?-1.:1.)*(.8+.3*u)+r.x*.17*(1.-u*u),1.42-1.08*u,.06+r.y*.17*(1.-u*u));float x=u*float(ARM-1);int i=int(min(floor(x),float(ARM-2)));float f=x-float(i);
 vec4 a_=armPlace(s,i-1),b=armPlace(s,i),c=armPlace(s,i+1),d_=armPlace(s,i+2);if(i==0)a_=2.*b-c;if(i==ARM-2)d_=2.*c-b;
 ${/* How much it bends goes over evenly from place to place (a B-spline). Where that jumps, the skin inside a bend would be jagged. */ ""}
 float e_=1.-f;vec4 q=(a_*e_*e_*e_+b*(4.+f*f*(3.*f-6.))+c*(1.+3.*f*(1.+f*e_))+d_*f*f*f)/6.,t=.5*(b*f*(3.*f-4.)+c*(1.+f*(2.-3.*f))+d_*f*f-a_*e_*e_);
 T=normalize(t.xyz);vec3 X=mix(uArmX(s*ARM+i).xyz,uArmX(s*ARM+i+1).xyz,f);X=normalize(X-T*dot(X,T));vec3 Y=cross(T,X);
 ${/* Inside a tight bend the skin cannot go further than the middle of that bend, or it would come out again on the other side. */ ""}
 vec3 dd=mix(a_-2.*b+c,b-2.*c+d_,f).xyz,K=(dd-T*dot(dd,T))/max(dot(t.xyz,t.xyz),1e-6);
 float k=e*1.5708;vec3 o=X*r.x+Y*r.y;float tight=pow(max(q.w*dot(o,K),0.)/.8,4.);q.w/=pow(1.+tight,.25);vec3 a=q.xyz+q.w*(o*cos(k)+T*sin(k));n=normalize(o*cos(k)+T*sin(k)-T*(abs(e)>0.?0.:t.w/max(length(t.xyz),1e-4)));p=a;
 float m=melt(s),hangs=s==0?uMelt.z:uMelt.w,beside=0.;if(u<.78+.22*hangs||m>.001){vec3 g,z,w=a,G;mat4 back=s==0?uBackL:uBackR;float d=bodyField(a,back,g,z);beside=(1.-smoothstep(.04*BIG,.28*BIG,d))*(1.-smoothstep(mix(.6,.45,hangs),mix(.78,1.,hangs),u));
  if(d<FOLD*1.2){float near=(1.-smoothstep(FOLD*.8,FOLD*1.2,d))*mix(1.-smoothstep(.68,.78,u),1.,min(m*6.,1.));
   if(d<reach(s,u)){fold(w,G,s,back,1.,vec3(0.),0.,99.);p=mix(mix(a,w,near),a-n*.03*BIG,smoothstep(-.03*BIG,-.13*BIG,d));n=normalize(mix(n,G,near));deepest=gFold*near;}
   float k=max(1.-smoothstep(.02,.36,u),m*m);way=mix(way,wayBody(z),k);lie=mix(lie,z,k);}}
 deepest=max(deepest,beside);way+=torn(lie);p+=n*(swell(way)+rings(p).x*.6);}
`;
// At his shoulder it is still his body, in colour and in light; further on it is its own. own: how much it is that.
const LIMB = `
uniform int uSide;
vec3 limbBase(vec3 p,vec3 n,vec3 v,float u,float own){vec3 base=vec3(0.);if(own<1.)base=bodyBase(p,n,v)*(1.-own);if(own>0.)base+=armBase(p,n,v,u,uSide)*own;return base;}
`;
const LIMB_CORNER = `
void limb(vec3 p,vec3 n,float u,float own,float o){vec3 v=normalize(uEye.xyz-p);
 Shade s=shades(p,n,2+uSide);if(o<1.){Shade t=shades(p,n,0);s.sky=mix(t.sky,s.sky,o);s.key=mix(t.key,s.key,o);}else nearArms(p,n);told(p,n,limbBase(p,n,v,u,own),s,vec3(0.),0.);}
`;
const armShape = {
  vertex: `${HEADER}${WAY}${CORNER}${WHOLE}${BODY}${ARM_SKIN}${LIMB}${LIMB_CORNER}
layout(location=0) in vec4 aT;out vec3 vP,vN;out float vU,vWay,vFold;
void main(){armSkin(uSide,aT.x,aT.yz,aT.w,vP,vN,vWay,vFold);risen(vP,vN);vU=aT.x;gl_Position=uVP*vec4(vP,1.);vDone=vec3(0.);
 if(away_(vP,vN)){undone();return;}
 change(vWay);onLimb(uSide,vU);float o=smoothstep(.03,.42,vU),own=o*(1.-melt(uSide));limb(vP,vN,vU,own,o);
 if(!dyed())vDone=toned(lit(vBase.rgb,vP,vN,normalize(uEye.xyz-vP),mix(.9,.55,own),0.,vFold));}`,
};
const arm = { vertex: armShape.vertex, fragment: `${HEADER}${LIGHT}${DONE}${LIMB}
in vec3 vP,vN;in float vU,vWay,vFold;
float melt(int s){return s==0?uMelt.x:uMelt.y;}
void main(){vec3 c=vDone;if(dyed()){vec3 n=normalize(vN),v=normalize(uEye.xyz-vP);change(vWay);onLimb(uSide,vU);float own=smoothstep(.03,.42,vU)*(1.-melt(uSide));
  c=toned(lit(limbBase(vP,n,v,vU,own),vP,n,v,mix(.9,.55,own),0.,vFold));}
 give(c,shown(vP.y));}` };

const f = (x) => (Number.isInteger(x) ? `${x}.` : `${+x.toFixed(5)}`);
const v2 = (p) => `vec2(${p.map(f).join(",")})`;
const v3 = (p) => `vec3(${p.map(f).join(",")})`;
const { thumb: rest } = joints(OPEN);
const four = (list) => list.map((_, i) => `vec2(${f(PADDLE.wide[i])},${f(PADDLE.thick[i])})`);
const [W0, W1, W2, W3] = four(PADDLE.wide);
// look: how much of the way to his colour is gone in the corners.
const handShape = (look) => `${HEADER}${WAY}${CORNER}${LIMB}${LIMB_CORNER}${look}
${/* aP: where it is when his hand is stretched out: across and deep as shares of how wide and thick the hand is there, and how far along. */ ""}
${/* aW: how much it belongs to his thumb, and how far along that. aR: the same place in his hand's own measures. */ ""}
layout(location=0) in vec3 aP;layout(location=1) in vec2 aW;layout(location=2) in vec3 aR;
out float vClear,vWay;
float handWay(float u){vec3 lie=vec3((uSide==0?-1.:1.)*1.1,.34,.06);return wayArm(1.)+u*mix(.18,.25,uTurnB.w)+mix(torn(lie),torn(lie-vec3(0.,u,0.)),.25);}
const float LONG=${f(PADDLE.long)},HOLD=${f(PADDLE.hold)};
vec4 D(int i){return uDigit(uSide*7+i);}
float tipped(){return ${f(PADDLE.round)}-${f(BALL[2])}*D(2).w;} ${/* how long its round end is, for its width */ ""}
${/* Half his width and thickness there (s: how far from his wrist, less than nought is his arm), and how that changes along the way. It */ ""}
${/* begins as thick as his arm ends, whatever arm that is, and under his arm's own skin. Closed it is round: a soft ball, not a bar. */ ""}
void girth(float s,out vec2 r,out vec2 dr){float a=D(0).w,m=-D(1).w;if(s<0.){r=vec2(a+(m-.06*s)*s);dr=vec2(m-.12*s);return;}
 float u=s/LONG,q=max(1.-s/HOLD,0.),c=q*q*q,o=c*(q*(6.*q-15.)+10.),d=-30.*q*q*(1.-q)*(1.-q)/HOLD;
 m*=length(D(0).xyz)/LONG;vec2 b=${W1}/LONG,k=m-b,e=a-${W0}-${v2(BALL.slice(0, 2))}*D(2).w;
 r=${W0}+${v2(BALL.slice(0, 2))}*D(2).w+u*(${W1}+u*(${W2}+u*${W3}))+e*o+k*s*c;dr=b+u*(2.*${W2}+3.*u*${W3})/LONG+e*d+k*(c-3.*s*q*q/HOLD);}
${/* The one line that the end of his arm and his mitt lie round. A: where that is, V: which way it goes, K: how it bends. */ ""}
void line(float s,out vec3 A,out vec3 V,out vec3 K){vec3 a=D(0).xyz;if(s<0.){vec3 t=normalize(a),b=D(3).xyz;A=s*t+.5*s*s*b;V=t+s*b;K=b;return;}
 float u=min(s/LONG,1.);vec3 b=D(1).xyz,c=D(2).xyz;A=u*(a+u*(b+u*c));V=(a+u*(2.*b+3.*u*c))/LONG;K=(2.*b+6.*u*c)/(LONG*LONG);}
${/* How far a place is from the skin round it, and which way out is. s: about where along the line that is; it comes back exact. */ ""}
float mitt(vec3 p,inout float s,out vec3 g){vec3 A,V,K;line(s,A,V,K);vec3 w=p-A;float v=dot(V,V);s=clamp(s+dot(w,V)/max(v-dot(w,K),.35*v),-.32,LONG);line(s,A,V,K);
 vec2 r,d;girth(s,r,d);v=length(V);vec3 T=V/v,X=normalize(vec3(1.,0.,0.)-T*T.x),N=cross(X,T);w=p-A;vec3 q=vec3(dot(w,X),dot(w,T),dot(w,N)),R=vec3(r.x,r.x*tipped(),r.y),h=q/R,e=h/R;
 ${/* It rounds off little by little: a plain half ball would show as a line across his hand where it begins. */ ""}
 h.y=max(h.y,0.);e.y=${f(PADDLE.blunt)}*pow(h.y,${f(2 * PADDLE.blunt - 1)})/R.y;h.y=pow(h.y,${f(PADDLE.blunt)});
 float k=max(length(h),1e-3);g=normalize(X*e.x+N*e.z+T*(e.y-(s<LONG?(e.x*h.x*d.x+e.z*h.z*d.y)/v:0.)));return k*(k-1.)/length(e);}
float cone(vec3 p,vec3 a,vec3 b,float r,float q,out vec3 g,out float h){vec3 d=b-a,w=p-a;h=clamp(dot(w,d)/max(dot(d,d),1e-7),0.,1.);w-=d*h;float l=max(length(w),1e-5);g=w/l;return l-mix(r,q,h);}
${/* Two skins run into each other, softly over k. */ ""}
float both(float a,vec3 ga,float b,vec3 gb,float k,out vec3 g){float h=max(k-abs(a-b),0.)/k;g=a<b?mix(ga,gb,.5*h):mix(gb,ga,.5*h);return min(a,b)-h*h*k*.25;}
float skin(vec3 p,inout float s,out vec3 g){vec3 a,b,c,d;float i,j,m=mitt(p,s,a);if(D(6).w<.001){g=a;return m;}float t=cone(p,D(4).xyz,D(5).xyz,${f(THUMB.r[0])},${f(THUMB.r[1])},b,i),e=cone(p,D(5).xyz,D(6).xyz,${f(THUMB.r[1])},${f(THUMB.r[2])},c,j);
 t=both(t,b,e,c,.03,d);return both(m,a,t,d,D(4).w*(1.-D(6).w*smoothstep(1.,2.,i+j)),g);}
${/* From how a bone of his thumb lay to how it lies now. */ ""}
vec3 bone(vec3 p,vec3 a,vec3 e,float l,vec3 A,vec3 B){vec3 E=B-A;float L=max(length(E),1e-4);E/=L;vec3 w=p-a;w+=e*dot(w,e)*(L/l-1.);vec3 c=cross(e,E);float q=dot(e,E);return A+w*q+cross(c,w)+c*dot(c,w)/(1.+max(q,-.95));}
void main(){float s=min(aP.y,LONG);vec3 A,V,K;line(s,A,V,K);vec2 r,d;girth(s,r,d);float v=length(V);vec3 T=V/v,X=normalize(vec3(1.,0.,0.)-T*T.x),N=cross(X,T);
 ${/* Inside a tight bend the skin comes no further than the middle of that bend, or it would come out again on the other side. */ ""}
 float n=aP.z*r.y,k=max(n*dot(K,N)/(v*v),0.)/.75;n/=sqrt(sqrt(1.+k*k*k*k));
 vec3 p=A+X*(aP.x*r.x)+N*n+T*((aP.y-s)*r.x*tipped());
 ${/* At rest his thumb is in there, and its skin lies on that of his mitt. */ ""}
 if(aW.x*D(6).w>0.){const vec3 a=${v3(rest[0])},b=${v3(rest[1])},e=${v3(unit(sub(rest[1], rest[0])))},g=${v3(unit(sub(rest[2], rest[1])))};
  p=mix(p,mix(bone(aR,a,e,${f(len(sub(rest[1], rest[0])))},D(4).xyz,D(5).xyz),bone(aR,b,g,${f(len(sub(rest[2], rest[1])))},D(5).xyz,D(6).xyz),aW.y),aW.x*min(D(6).w*${f(1 / FREE)},1.));}
 ${/* Where the thumb runs over into the rest the two make one skin, and it goes there. */ ""}
 mat4 M=uSide==0?uHandL:uHandR;vec3 g;for(int i=0;i<5;i++){float d=skin(p,s,g);if(i==4||abs(d)<.0005)break;p-=g*clamp(d,-.06,.06)/max(dot(g,g),.4);}
 vP=(M*vec4(p,1.)).xyz;vN=normalize(mat3(M)*g);float on=s+(aP.y-min(aP.y,LONG))*r.x;vU=s<0.?s*D(5).w:on;vClear=smoothstep(-.06,.2,vU+.5*max(p.x-.12,0.));risen(vP,vN);gl_Position=uVP*vec4(vP,1.);vWay=handWay(vU);
 if(away_(vP,vN)){unseen();return;}
 change(vWay);onLimb(uSide,1.+vU);float own=1.-(uSide==0?uMelt.x:uMelt.y);limb(vP,vN,1.+vU/1.08,own,own);finish(own);}`;
const HAND_LIT = `
vec3 handLit(vec3 base,vec3 n,vec3 v,float own){return lit(base,vP,n,v,mix(.9,.55,own),0.,0.)+mix(base,vec3(1.),.35)*smoothstep(.2,.5,vU)*own*.06;}
`;
const HAND_LOOK = `${LIMB}
in vec3 vP,vN;in float vU,vClear,vWay;
float melt(int s){return s==0?uMelt.x:uMelt.y;}${HAND_LIT}
vec3 look(vec3 n,vec3 v){vec3 base=vBase.rgb;change(vWay);float own=1.-melt(uSide);
 if(dyed()){onLimb(uSide,1.+vU);base=limbBase(vP,n,v,1.+vU/1.08,own);}return handLit(base,n,v,own);}`;
const hand = { vertex: handShape(`${WHOLE}out vec3 vP,vN;out float vU;${HAND_LIT}void unseen(){undone();}void finish(float own){vDone=vec3(0.);if(!dyed())vDone=toned(handLit(vBase.rgb,vN,normalize(uEye.xyz-vP),own));}`), fragment: `${HEADER}${LIGHT}${DONE}${HAND_LOOK}
void main(){vec3 c=vDone;if(dyed())c=toned(look(normalize(vN),normalize(uEye.xyz-vP)));give(c,shown(vP.y));}` };
const handCrisp = { vertex: handShape("out vec3 vP,vN;out float vU;void unseen(){untold();}void finish(float own){}"), fragment: `${HEADER}${LIGHT}${OUT}${UNDER}${EDGE}${HAND_LOOK}
void main(){vec3 n=normalize(vN),v=normalize(uEye.xyz-vP),c=look(n,v);float nv=sat(dot(n,v)),a=ends(nv,mix(3.,.7,vClear),uSide==0?uApart.y:uApart.z)*seen(.06,.05)*sq(1.-melt(uSide))*vClear*(1.-smoothstep(.55,.95,uSide==0?uMelt.z:uMelt.w))*shown(vP.y);if(a<.004)discard;lay(c,a);}` };

const HEAD_SKIN = `
${/* A ring that runs over his head lifts him less there than on his body; what presses from one place does so all the way. The skin leans with */ ""}
${/* it, so it has its own light and shade. */ ""}
void lifted(inout vec3 p,inout vec3 n){vec3 g=vec3(0);float up=0.;for(int i=0;i<4;i++){vec4 a=uRing(i),b=uRingB(i);if(a.w<-90.)continue;
 vec3 e=p-a.xyz;float l=max(length(e),1e-4),d=l-a.w,w=d>0.?b.y*1.25:b.y*1.6,k=b.x*exp(-sq(d/w))*mix(1.,.35,sat(a.w*8.));up+=k;g-=e*(2.*d*k/(w*w*l));}
 p+=n*up;n=normalize(n-g+n*dot(g,n));}
${/* When he smiles his cheeks come up under his eyes. */ ""}
vec3 cheek(vec3 p){for(int s=-1;s<2;s+=2){vec3 c=vec3(float(s)*.6,-.27,.72)*uHalf.xyz;float d=length(p-c)/uHalf.x;p+=normalize(vec3(float(s)*.35,.75,.75))*uFace.x*.17*uHalf.x*exp(-sq(d/.38));}return p;}
vec3 headNormal(vec3 n){mat4 M=uHead;return normalize(M[0].xyz*n.x/dot(M[0].xyz,M[0].xyz)+M[1].xyz*n.y/dot(M[1].xyz,M[1].xyz)+M[2].xyz*n.z/dot(M[2].xyz,M[2].xyz));}`;
const HEAD_BASE = `
${/* The same mist as his body, a little denser. Low down his body shines into it: under says how much. */ ""}
vec3 headBase(vec3 p,vec3 n,vec3 v,vec3 q,out vec3 under){vec3 r=vec3(q.x*.3,.95,q.z*.3);dressed(r,r,-1.,0.);float near=1.-ballOcc(p,n,uChest.xyz,uChest.w);under=inner(p-vec3(0.,.24,0.)*uForm.z-n*.05,v,.3);onHead(q);
 vec3 base=mix(headInner(q),under,sat(near*1.5)*.72*(1.-uCut.w));under*=near*.42*(1.-uCut.w)*woken(p);return base;}
`;
/** His head ends where the rim of the hood lies on it (`nestle` in rig.js): more than nought above it. */
const RIM = `float rimmed(vec3 q){return q.y*(q.y>0.?uRim.z:uRim.w)-uRim.x+uRim.y*q.z;}
`;
const headShape = {
  vertex: `${HEADER}${WAY}${CORNER}${HEAD_SKIN}${HEAD_BASE}${FORMS}
out vec3 vP,vN,vQ;out float vWay;
vec3 form(vec3 a,vec3 b){return uForm.y<.5?a:mix(a,b,shaped(wayHead(normalize(a/uHalf.xyz))));}
void main(){float e=.006;vec3 P=form(aP,bP),a=cheek(P),b=cheek(form(aP+aT*e,bP+bT*e)),c=cheek(form(aP+cross(aN,aT)*e,bP+cross(bN,bT)*e));
 vP=(uHead*vec4(a,1.)).xyz;vN=headNormal(normalize(cross(b-a,c-a)));vP+=vN*swell(wayHead(normalize(P/uHalf.xyz))+torn(P+vec3(0.,2.2,.25)))*.7;lifted(vP,vN);vQ=P/uHalf.xyz;risen(vP,vN);gl_Position=uVP*vec4(vP,1.);vWay=wayHead(normalize(vQ))+torn(P+vec3(0.,2.2,.25));
 if(away_(vP,vN)){untold();return;}
 change(vWay);Shade s=shades(vP,vN,1);vec3 under,base=headBase(vP,vN,normalize(uEye.xyz-vP),vQ,under);s.sky=mix(s.sky,1.,.62);s.key=mix(s.key,1.,.3);told(vP,vN,base,s,under,0.);}`,
};
const HEAD_LOOK = `${HEAD_BASE}
in vec3 vP,vN,vQ;in float vWay;
float smax(float a,float b,float k){float h=max(k-abs(a-b),0.)/k;return max(a,b)+h*h*k*.25;}
${/* One eye. lid: how far open, how far the upper and the lower lid come over it, how the upper one slants. */ ""}
${/* form: half its width and height, how it bends (up is a smile), how square it is. */ ""}
float eye(vec2 p,float side,vec4 lid,vec4 form){p.x*=side;float w=form.x,h=max(form.y*lid.x,.016);
 p.y-=form.z*(.32-sq(min(abs(p.x)/w,1.12)))*.5*form.y;
 vec2 q=abs(p)/vec2(w,h);float n=mix(2.,4.5,form.w),l=pow(pow(q.x,n)+pow(q.y,n),1./n);vec2 g=pow(q/max(l,1e-4),vec2(n-1.))/vec2(w,h);float d=max((l-1.)/max(length(g),1e-4),max(abs(p.x)-w,abs(p.y)-h));
 float top=p.y-(form.y*(1.-2.*lid.y)+lid.w*p.x*1.1-.25*sq(p.x)/w),low=(-form.y*(1.-2.*lid.z)-.35*sq(p.x)/w)-p.y;
 if(lid.y>.001||abs(lid.w)>.001)d=smax(d,top,.022);if(lid.z>.001)d=smax(d,low,.022);return d;}
${/* sharp: 1 as he is seen, 0 in the painting, where his eyes only shine. */ ""}
vec3 look(float sharp,out float nv){vec3 n=normalize(vN),v=normalize(uEye.xyz-vP),q=vQ;nv=sat(dot(n,v));change(vWay);vec3 under,base=vBase.rgb;if(dyed())base=headBase(vP,n,v,q,under);
 ${/* His eyes lie on the head itself: they turn with it, and slide over it when he looks aside. */ ""}
 vec2 e=vec2(atan(q.x,max(q.z,.02)),asin(clamp(q.y,-1.,1.)))-uGaze.xy;float face=smoothstep(-.05,.2,q.z)*uFace.y;
 float dl=eye(e-vec2(-uGaze.w,uFace.w),-1.,uLidL,uFormL),dr=eye(e-vec2(uGaze.w,uFace.w),1.,uLidR,uFormR),d=min(dl,dr),px=max(fwidth(d),1e-4);
 ${/* A soft hollow round them, and their light on his cheeks. */ ""}
 base=mix(base,deeper(base,.5)*.72,exp(-sq(max(d,0.)/.09))*.36*face);
 vec3 c=lit(base,vP,n,v,.94,.32,0.);
 c+=vec3(.86,.95,1.)*(exp(-max(d,0.)/.030)*.36+exp(-max(d,0.)/.12)*.17)*uGaze.z*face;
 vec3 white=mix(vec3(.78,.92,1.),vec3(1.),smoothstep(-.10,.05,e.y-uFace.w+.02))*1.25;
 return mix(c,white*mix(1.,uGaze.z,.4),smoothstep(px*(.75+.5*uApart.x),-px*(.75+.5*uApart.x),d)*face);}`;
const headWhole = { vertex: headShape.vertex, fragment: `${HEADER}${LIGHT}${OUT}${HEAD_LOOK}${RIM}
void main(){if(uHood.z>.5&&rimmed(vQ)<0.)discard;float nv;vec3 c=look(0.,nv);give(c,shown(vP.y));}` };
const head = { vertex: headShape.vertex, fragment: `${HEADER}${LIGHT}${OUT}${UNDER}${EDGE}${HEAD_LOOK}${RIM}
void main(){float nv;vec3 c=look(1.,nv);float a=ends(nv,1.25,uApart.x)*seen(.06-fwidth(away(gl_FragCoord.z)),.10)*shown(vP.y); ${/* seen edge-on half a pixel of him may count as much too near: a dark speck under his chin */ ""}
 if(uHood.z>0.){float r=rimmed(vQ),px=max(fwidth(r),1e-4);a*=mix(1.,smoothstep(-px,px,r),uHood.z);}if(a<.004)discard;lay(c,a);}` };

// ---------------------------------------------------------------- the floor
const floor = {
  vertex: `${HEADER}
layout(location=0) in vec2 aQ;out vec3 vP;void main(){vP=vec3(uRoot[3].x+uFront.z+aQ.x*4.2*max(uKin.z,1.),0.,uRoot[3].z+uFront.w+aQ.y*3.*max(uKin.z,1.));gl_Position=uVP*vec4(vP,1.);}`,
  fragment: `${HEADER}${WAY}${GLOW}${TONE}${FILM}
in vec3 vP;out vec4 o;
${/* Where he touched the floor a ring of light runs out over it, and a smaller one after that, as on water. It stays where it was. */ ""}
float pools(vec2 p){float r=0.;for(int i=0;i<4;i++){vec4 a=uPool(i);if(a.w<=0.)continue;float w=.07+.11*a.z,d=length(p-a.xy)-a.z;
 r+=a.w*(exp(-sq(d/(d>0.?w*.7:w)))+.42*exp(-sq((d+2.7*w)/(w*.9)))+.16*exp(-sq((d+5.*w)/(w*.8))));}return r;}
${/* uFront.zw: so far from his foot his weight is, when he leans on somebody; uFoot.w: and so much higher than his foot is he hangs there (together/people.js). */ ""}
void main(){vec3 n=vec3(0,1,0);vec2 at=uRoot[3].xz+uFront.zw;float only=uCut.w,g=mix(uCut.z*uForm.z,uHeadBall.w*1.15,only);vec2 d=(vP.xz-mix(at,uHeadBall.xz,only))/vec2(1.,.86)/g;
 ${/* Of someone who is only a head it is the head that lights the floor, when it is near enough. */ ""}
 float up=max(mix(uRoot[3].y+uFoot.w,uHeadBall.y-uHeadBall.w,only),0.)/g,r=length(d),low=mix(1.,exp(-sq(up/2.4)),only);
 float under=exp(-sq(r/(.72+up*.7)))/(1.+up*3.2),wide=exp(-sq(r/(1.35+up)))/(1.+up*1.6);
 float a=sat(under*.50+wide*.26*(.4+.6*(1.-ballOcc(vP,n,uBellyBall.xyz,uBellyBall.w))));
 float fade=1.-smoothstep(.55,1.,max(abs(vP.x-at.x)/4.2,abs(vP.z-at.y)/3.)/max(uKin.z,1.)),night=uLook.w;
 if(uPlace.z>0.){vec2 s=HERE,m=min(s,1.-s);fade*=smoothstep(0.,uPlace.z,m.x)*smoothstep(0.,uPlace.z*.6,m.y);}
 vec3 t3=mix(mix(uTint(3).rgb,uTwo(3).rgb,uFoot.x),mix(uTintB(3).rgb,uTwoB(3).rgb,uFoot.y),uTurnB.z),t2=mix(mix(uTint(2).rgb,uTwo(2).rgb,uFoot.x),mix(uTintB(2).rgb,uTwoB(2).rgb,uFoot.y),uTurnB.z),deep=pow(t3,vec3(1./2.2)),dark=mix(deep*.72,vec3(.02,.015,.07),night),pool=mix(t2,t3,.4);
 float light=exp(-sq(r/2.0))*(1.-under*.8)*.42*night*uLook.z;
 low*=min(uKin.z,1.);a*=fade*mix(.55,.85,night)*low*(1.-uMist.x);light*=low;a+=grain(gl_FragCoord.xy)/255.*step(.002,a);
 vec3 own=mix(pow(pool,vec3(1./2.2)),vec3(1.,.70,.40),uKin.w);float ring=pools(vP.xz)*fade*min(uKin.z,1.)*uLook.z*mix(1.,exp(-sq((vP.z-uRoot[3].z)/2.1)),uKin.w),ink=min(ring*.34,.6)*(1.-night);
 o=vec4(dark*a*(1.-ink)+own*(light*fade+ring*.62*night+ink),a+ink-a*ink);}`,
};

// ---------------------------------------------------------------- what grows on his head
// Leaves, a horn, an ear, the lobes of a cloud. Each is a soft body of its own along a bent line, and its foot lies in his
// head, so that the two run over into each other.
const crownShape = (look) => `${HEADER}${WAY}${CORNER}${HEAD_SKIN}
layout(location=0) in vec2 aP;out vec3 vP,vN,vC;out float vS,vFree,vOwn,vWay;${look}
void main(){int i=gl_InstanceID;vec4 A=uCrown(i*4),T=uCrown(i*4+1),K=uCrown(i*4+2),C=uCrown(i*4+3);
 if(A.w<-.5||T.w<.004){gl_Position=vec4(2.,2.,2.,1.);return;}
 ${/* What stands on the end of another has a colour of its own all over; what comes out of his head begins with his. */ ""}
 vOwn=step(3.5,A.w);A.w-=4.*vOwn;vFree=step(2.5,A.w);vOwn=max(vOwn,vFree);
 float s=aP.x,L=T.w,W=K.w,k=.004,r=0.,q=0.;
 for(int j=0;j<2;j++){float t=clamp(s+(j==0?0.:-k),0.,1.),v=A.w<.5?(1.-.62*t)*sqrt(max(1.-pow(t,5.),0.)):A.w<1.5?pow(max(sin(3.14159*mix(.10,1.,pow(t,.82))),0.),.72):sqrt(max(1.-sq(2.*t-1.),0.));if(j==0)r=v*W;else q=(r-v*W)/k;}
 vec3 b=A.xyz*uHalf.xyz,d=normalize(T.xyz+2.*K.xyz*s),Z0=vec3(0.,.02,1.),Y=normalize(Z0-d*dot(Z0,d)),X=cross(d,Y),o=X*cos(aP.y),w=Y*sin(aP.y);
 vec3 p=b+(T.xyz*s+K.xyz*s*s)*L+o*r+w*r*C.w,n=normalize(o+w/max(C.w,.2)-d*clamp(q/L,-9.,9.));
 vP=(uHead*vec4(p,1.)).xyz;vN=headNormal(n);vC=C.rgb;vS=s;risen(vP,vN);gl_Position=uVP*vec4(vP,1.);vWay=wayHead(vec3(0.,1.,0.))+.1*vS;
 change(vWay);onHead(A.xyz);told(vP,vN,mix(headInner(A.xyz),vC,max(vOwn,smoothstep(.02,.55,vS))),Shade(mix(.8,1.,max(vOwn,vS)),1.,vec2(1.)),vec3(0.),0.);finish();}`;
const CROWN_LOOK = `
${/* free: it hangs over his head by itself, and has no foot in it. Then it is a light: white in its heart, and nowhere dark. */ ""}
vec3 look(vec3 n,vec3 v,float nv){return mix(lit(vBase.rgb,vP,n,v,.75,.15,0.),vC*(.72+.5*nv)+vec3(1.,.98,.94)*(.16+.62*pow(nv,2.6)),vFree*.9);}`;
const crown = { vertex: crownShape(`${WHOLE}${CROWN_LOOK}void finish(){vec3 v=normalize(uEye.xyz-vP);vDone=toned(look(vN,v,sat(dot(vN,v))));}`), fragment: `${HEADER}${LIGHT}${DONE}
in vec3 vP;void main(){give(vDone,shown(vP.y));}` };
const crownCrisp = { vertex: crownShape("void finish(){}"), fragment: `${HEADER}${LIGHT}${OUT}${UNDER}${EDGE}in vec3 vP,vN,vC;in float vS,vFree,vOwn,vWay;${CROWN_LOOK}
void main(){vec3 n=normalize(vN),v=normalize(uEye.xyz-vP);float nv=sat(dot(n,v));change(vWay);vec3 c=look(n,v,nv);float a=ends(nv,1.1,uApart.x)*seen(.06*(1.-uIn.w),mix(.08,.02,uIn.w))*max(vOwn,smoothstep(.04,.34,vS))*shown(vP.y);if(a<.004)discard;lay(c,a);}` };

// ---------------------------------------------------------------- the painting is softened, and laid down
// Every painting has a place of its own on the page. aTile: its lower left corner and its size, as shares of the page. Nothing is
// read from beyond it: next to it stands somebody else.
const tile = `#version 300 es
layout(location=0) in vec2 aQ;layout(location=1) in vec4 aTile;layout(location=2) in vec3 aWide;uniform vec2 uAlong;uniform vec3 uLevel;uniform sampler2D uPaint;
out vec2 vS;flat out vec4 vIn;flat out vec2 vStep;
void main(){vS=aTile.xy+(aQ*.5+.5)*aTile.zw;vec2 h=.5/vec2(textureSize(uPaint,0));vIn=vec4(aTile.xy+h,aTile.xy+aTile.zw-h);vStep=uAlong*dot(aWide,uLevel);gl_Position=vec4(vS*2.-1.,0.,1.);}`;
const blur = {
  vertex: tile,
  fragment: `#version 300 es
precision highp float;in vec2 vS;flat in vec4 vIn;flat in vec2 vStep;out vec4 o;uniform sampler2D uPaint;
vec4 at(vec2 s){return texture(uPaint,clamp(s,vIn.xy,vIn.zw));}
void main(){vec4 c=at(vS)*.1964825501511404;vec2 a=vStep*1.411764705882353,b=vStep*3.2941176470588234,d=vStep*5.176470588235294;
 c+=(at(vS+a)+at(vS-a))*.2969069646728344;c+=(at(vS+b)+at(vS-b))*.09447039785044732;c+=(at(vS+d)+at(vS-d))*.010381362401148057;o=c;}`,
};
// The next smaller page: every pixel the mean of the ones it stands for.
const less = {
  vertex: tile,
  fragment: `#version 300 es
precision highp float;in vec2 vS;flat in vec4 vIn;out vec4 o;uniform sampler2D uPaint;uniform vec2 uAlong;
void main(){vec4 c=vec4(0);for(int y=-1;y<2;y+=2)for(int x=-1;x<2;x+=2)c+=texture(uPaint,clamp(vS+vec2(x,y)*uAlong,vIn.xy,vIn.zw));o=c*.25;}`,
};
const lay = {
  vertex: `#version 300 es
layout(location=0) in vec2 aQ;uniform vec4 uIn;out vec2 vS;void main(){vS=mix(uIn.xy,uIn.zw,aQ*.5+.5);gl_Position=vec4(vS*2.-1.,0.,1.);}`,
  fragment: `#version 300 es
precision highp float;in vec2 vS;out vec4 o;uniform sampler2D uPaint,uSoftly,uNear,uWidely;uniform vec4 uGlow,uEdge,uEdgeB,uAt,uIn;uniform vec2 uPixel,uHang;uniform vec3 uFade;uniform int uSlits;uniform vec4 uSlit[${SLITS * 2}];
${/* Where several stand in one picture: 1 in the slit between an arm that hangs and its body, 0 between two people. Each arm is a line in two */ ""}
${/* parts, his body on its left; how far from it that slit may still be, in pixels of the picture, and how much the arm hangs. */ ""}
float slit(vec2 p){float s=0.;for(int i=0;i<uSlits;i++){vec4 l=uSlit[i*2],k=uSlit[i*2+1];vec2 d=l.zw-l.xy,e=p-l.xy,h=k.xy-l.zw,g=p-l.zw;
 float n=max(dot(d,d),1e-4),m=max(dot(h,h),1e-4),u=length(e-d*clamp(dot(e,d)/n,0.,1.)),w=length(g-h*clamp(dot(g,h)/m,0.,1.)),o=u<w?(d.x*e.y-d.y*e.x)/sqrt(n):(h.x*g.y-h.y*g.x)/sqrt(m);
 s=max(s,k.w*smoothstep(-.06*k.z,.12*k.z,o)*(1.-smoothstep(.85*k.z,k.z,min(u,w))));}return s;}
float grain(vec2 p){return fract(52.9829189*fract(dot(p,vec2(.06711056,.00583715))))-.5;}
${/* A place in his picture on one of the pages, and never anything that is not his: next to him stands somebody else. */ ""}
vec4 there(sampler2D t,vec2 q){vec2 h=.5/vec2(textureSize(t,0));return texture(t,clamp(uAt.xy+q*uAt.zw,uAt.xy+uIn.xy*uAt.zw+h,uAt.xy+uIn.zw*uAt.zw-h));}
${/* A small picture read as one smooth surface, without the steps of its pixels. */ ""}
vec4 smoothly(sampler2D t,vec2 q){vec2 s=vec2(textureSize(t,0)),lo=uAt.xy+uIn.xy*uAt.zw+.5/s,hi=uAt.xy+uIn.zw*uAt.zw-.5/s,c=(uAt.xy+q*uAt.zw)*s,i=floor(c-.5)+.5,f=c-i,e=1.-f;vec2 w0=e*e*e/6.,w1=(4.-6.*f*f+3.*f*f*f)/6.,w3=f*f*f/6.,g0=w0+w1,g1=1.-g0,a=clamp((i-1.+w1/g0)/s,lo,hi),b=clamp((i+1.+w3/g1)/s,lo,hi);
 return (texture(t,a)*g0.x+texture(t,vec2(b.x,a.y))*g1.x)*g0.y+(texture(t,vec2(a.x,b.y))*g0.x+texture(t,b)*g1.x)*g1.y;}
${/* The painting itself is small, and what runs across it slanting has steps in it. So it is read all round, and made clear again: but only */ ""}
${/* so that a slit gets clearer, for where it is thinner than a pixel it would be gone. */ ""}
float thin(vec2 q){vec2 e=.45/(vec2(textureSize(uPaint,0))*uAt.zw),g=vec2(e.x,-e.y);return clamp((.25*(smoothly(uPaint,q+e).a+smoothly(uPaint,q-e).a+smoothly(uPaint,q+g).a+smoothly(uPaint,q-g).a)-.2)*1.25,0.,1.);}
${/* He was softened by a known width, so how much of him is left somewhere tells how far that is from his outline. */ ""}
float inside(float a,float wide){float x=clamp(a,.004,.996)-.5,q=x*x;return wide*2.5066*x*(1.+1.0472*q*(1.+2.2*q+4.7*q*q));}
void main(){vec4 body=smoothly(uSoftly,vS),near=there(uNear,vS),wide=there(uWidely,vS);float night=uGlow.y;
 ${/* Among people who hold each other (uGlow.w) a hole no wider than a finger is none: it fills with the light of those round it. Nor is a */ ""}
 ${/* narrow one beside an arm that does something. Only an arm that hangs has that slit. uHang: how much each of them does. */ ""}
 ${/* Between two people a gap is no slit either: seen as sharply as that it would break up into beads. It ends like everything else of them, */ ""}
 ${/* with the light of both in it, and where it gets narrow it is shut. */ ""}
 float mine=uSlits<0||near.a<.5||body.a>.995?1.:slit(vS/uPixel);
 float fill=max(max(uGlow.w*smoothstep(.58,.78,near.a),(1.-mine)*smoothstep(.64,.82,near.a)),(1.-mix(uHang.x,uHang.y,smoothstep(.42,.58,vS.x)))*smoothstep(.76,.90,near.a));body+=vec4(near.rgb/max(near.a,.1),1.)*(1.-body.a)*fill;
 float softly=body.a;
 ${/* uEdge: how sharp, how far he fades inwards, the line and how thick it is. All of him has one edge: body, arms, hands and head. */ ""}
 float d=inside(body.a,uEdgeB.y),broad=max(.7,uEdgeB.w*.6),cut=smoothstep(-broad,broad,d);vec3 c=body.rgb/max(body.a,.03);
 ${/* How far in from his outline this is, felt out in eight directions: as wide round a bent elbow as along his side. Not beside a hole: */ ""}
 ${/* there he is all round, and has no outline. */ ""}
 float rim=max(uEdge.y*uEdgeB.z*1.5,1.),deep=rim,amid=smoothstep(.60,.84,near.a)*mine;vec2 px=uPixel*rim;
 if(cut>0.&&uEdge.y>.001&&amid<1.)for(int i=0;i<8;i++){float t=float(i)*.785398;deep=min(deep,rim+inside(there(uSoftly,vS+vec2(cos(t),sin(t))*px).a,uEdgeB.y));}
 float a=mix(body.a,cut,uEdge.x)*mix(1.,smoothstep(-.15,1.,deep/rim),min(uEdge.y*2.2,.85)*(1.-amid));
 ${/* Softened by that much a slit would be blunt at its ends, or gone. So there he is taken as he was painted. A hole like a pinprick is none. */ ""}
 if(amid>0.)a=mix(a,softly<.996?mix(thin(vS),1.,smoothstep(.955,.985,near.a)):1.,amid);
 a=mix(a,1.,fill);
 float open=1.-smoothstep(.54,.66,near.a),l=uEdge.z*open*cut*(1.-smoothstep(uEdge.w-.6-uEdgeB.w*.5,uEdge.w+.6+uEdgeB.w*.5,d)),halo=uEdge.z*open*cut*exp(-max(d,0.)/(uEdge.w*2.5))*.30;
 vec3 ink=mix(mix(c,vec3(1.),.88),c*c*.6,uEdgeB.x);float k=max(l,halo);c=mix(c,ink,k);a=max(a,l);
 body=vec4(c*a,a);
 ${/* On a light page the glow is his colour in the air, at night it is light that adds to what is there. */ ""}
 ${/* In a gap between his arm and his side there is light from all round, but it is still air, and does not shine as he does. */ ""}
 ${/* A corner, as beside his neck, is no gap. */ ""}
 vec4 g=near*uGlow.x*mix(.62,.60,night)+wide*uGlow.x*mix(.30,.62,night);float y=dot(g.rgb,vec3(.3,.59,.11));
 g=vec4(max(mix(vec3(y),g.rgb,mix(1.12,1.5,night)),0.),min(g.a,1.)*mix(1.,.10,night));
 ${/* Through a slit, as beside an arm that hangs, you look right through: by day at the paper, at night at the dark with a little of his */ ""}
 ${/* light in it, less and less from the opening under his arm upwards. So it is always a hole, and never a line drawn on him. */ ""}
 float shut=mix(.95*smoothstep(.64,.90,near.a),.66*smoothstep(.64,.92,near.a),night)*mine;
 vec4 z=body+g*((1.-body.a)*(1.-shut)+.07*body.a*night);
 ${/* uGlow.z: beside others his light runs out before the side of his own picture. */ ""}
 if(uGlow.z>0.){vec2 m=min(vS,1.-vS);z*=smoothstep(0.,uGlow.z,m.x)*smoothstep(0.,uGlow.z*.6,m.y);}
 if(uFade.x>0.)z*=smoothstep(0.,uFade.x,min(vS.x,1.-vS.x))*smoothstep(0.,uFade.y,1.-vS.y)*smoothstep(0.,uFade.z,vS.y);
 ${/* Light that adds is more than what covers. By day there is none, and at night never so much that light and page together are more than */ ""}
 ${/* white: a browser that lays him over the page without a graphics card would begin at black again there, and he would have specks. */ ""}
 z.rgb=min(z.rgb,mix(vec3(z.a),vec3(.8+.2*z.a),night));
 z+=grain(gl_FragCoord.xy)/255.*step(.003,z.a);o=z;}`,
};

// All moments of one picture, which stand side by side, become that picture. uIn: which part of it that is. uWhere: the lower left
// corner of each on the page they stand on, uSize: how large each is, both as shares of that page.
const mean = {
  vertex: lay.vertex,
  fragment: `#version 300 es
precision highp float;in vec2 vS;out vec4 o;uniform sampler2D uPaint;uniform vec4 uIn;uniform vec2 uWhere[8],uSize;uniform int uMany;
void main(){vec2 h=.5/vec2(textureSize(uPaint,0)),q=clamp((vS-uIn.xy)/(uIn.zw-uIn.xy)*uSize,h,uSize-h);vec4 c=vec4(0);for(int i=0;i<uMany;i++)c+=texture(uPaint,uWhere[i]+q);o=c/float(uMany);}`,
};

export const programs = { body, arm, hand, handCrisp, headWhole, head, crown, crownCrisp, floor, less, blur, lay, mean };
