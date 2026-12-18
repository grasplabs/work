import { ink, preset } from "./engine.ts";
import type { Parts } from "./engine.ts";

// The Orb on the GPU: the Orb kit's WebGL 2 renderer (Orb-Kit/Web/
// orb-agent.js, `orbGPU`), its shaders as they are. It shades the shell,
// the eyes and the shadow in one pass. Here it draws into the stage's one
// shared canvas (stage.ts), in its lower-left corner at the size of the
// Orb being painted, which the stage then copies into that Orb's own
// canvas: one WebGL context for every Orb on the page.

const vertex = `#version 300 es
void main(){
  vec2 xy=vec2(gl_VertexID==1?3.:-1.,gl_VertexID==2?3.:-1.);
  gl_Position=vec4(xy,0.,1.);
}`;

const fragment = `#version 300 es
precision highp float;
uniform int count;
uniform vec4 stage,skin,light,face;
uniform vec3 ink;
uniform vec4 orb[4],lens[4];
uniform vec3 tint[4];
uniform mat3 view[4];
out vec4 result;
float sat(float x){return clamp(x,0.,1.);}
vec4 over(vec4 back,vec3 rgb,float a){return vec4(rgb*a,a)+back*(1.-a);}
void main(){
  vec2 pos=(gl_FragCoord.xy-stage.xy)/stage.z;
  vec2 p=pos/skin.xy;
  if(count==1 && (abs(p.x)>1.35||abs(pos.y)>1.85)){
    result=vec4(0.);return;
  }
  float aa=.69/stage.z;
  vec4 bg=vec4(0.);
  float q=-99.,peak=-99.,seam=0.;
  int id=0;
  vec2 dir=vec2(0.);
  vec3 color=vec3(0.);
  for(int i=0;i<4;i++){
    if(i>=count)break;
    vec4 b=orb[i];
    float r=b.z;
    vec2 d=p-b.xy;
    float dist2=dot(d,d);
    float v=r*r-dist2;
    if(v>peak){peak=v;id=i;}
    float width=lens[i].w;
    float h=sat(.5+.5*(v-q)/width);
    q=mix(q,v,h)+width*h*(1.-h);
    dir=mix(dir,d,h);
    color=mix(color,tint[i],h);
    seam=max(seam*(1.-h),4.*h*(1.-h));
    if(b.w>0.){
      float yy=-1.205*stage.w+(i==0?0.:.29+.24*b.y);
      vec2 delta=vec2(d.x/(.89*r+.13),(pos.y-yy)/(.127*r+.022));
      float sh=length(delta);
      float opacity=sh<.42?mix(1.,.52,sh/.42):.52*sat((1.-sh)/.58);
      float shadowAlpha=sat(light.z*b.w*(i==0?1.-b.y*.9:.54-.28*b.y)*min(1.,r*2.9));
      bg=over(bg,mix(vec3(.176,.153,.204),vec3(.29,.25,.29),sat(sh)),opacity*shadowAlpha);
      float fog=sat((sqrt(dist2)/r-.91)/.43);
      float falloff=fog<.31?mix(.275,.102,fog/.31):.102*(1.-fog)/.69;
      bg=over(bg,tint[i],falloff*light.y*b.w);
    }
  }
  vec4 b=orb[id];
  float alpha=sat(.5+q/(aa*3.1*b.z));
  if(alpha==0.){result=bg;return;}
  vec3 n=normalize(vec3(dir,sqrt(max(q,0.))+.000001));
  float diffuse=sat(.54+dot(vec3(-.25,.39,.12),n));
  float l=sat(dot(vec3(-.43,.53,.716),n));
  float rim=1.-n.z;
  float shine=light.y*rim*(.57*rim+.18+.11*n.y)+(.052+.058*light.w)*pow(l,8.);
  if(light.w>1.5)shine+=.43*pow(l,48.);
  float haze=.057*(1.-diffuse)*light.y;
  vec3 rgb=mix(color*(.896+.175*diffuse-.072*seam),vec3(1.,.992,1.),vec3(shine)+haze*vec3(0.,.41,1.));
  vec2 xy=(p-b.xy)/b.z;
  vec3 eye=view[id]*vec3(xy,sqrt(max(0.,1.-dot(xy,xy))));
  if(eye.z>.48 && b.w>.001){
    float exposure=sat((eye.z-.48)*5.)*b.w*(1.-seam);
    float side=sign(eye.x);
    vec2 u=eye.xy-vec2(side*skin.z,.047+face.y);
    u.y+=side*u.x*face.w;
    float a=lens[id].x,h=lens[id].y*(1.-side*face.z);
    float r=min(a,h);
    vec2 ext=vec2(a,h)-r;
    vec2 uv=u;
    uv.y-=face.x*(1.-2.*min(1.,u.x*u.x/(a*a)));
    float d=length(max(abs(uv)-ext,vec2(0.)))-r;
    float edge=max(.001,aa/b.z);
    float aura=light.x*exposure*(.225/(1.+175.*d*d)+.107/(1.+39.*d*d))*sat(3.2-10.*d);
    float line=sat(1.-abs(d-.017)/.029);
    float wall=dot(vec2(.46,-.82),uv-clamp(uv,-ext,ext))/r;
    float bevel=skin.w*exposure*line*line*(2.25-2.95*wall);
    rgb=mix(rgb,ink,aura)*(1.-bevel);
    if(d<edge*2.){
      vec2 du=u-skin.w/max(.19,n.z)*(view[id][2].xy-eye.xy*n.z);
      du.y-=face.x*(1.-2.*min(1.,du.x*du.x/(a*a)));
      float inside=length(max(abs(du)-ext,vec2(0.)))-r+skin.w*.46;
      float cut=1.-smoothstep(-edge,edge,d);
      float gap=max(inside,d+.21*skin.w),edge2=edge+skin.w*.19;
      float lamp=(1.-smoothstep(-edge2,edge2,gap))*exposure;
      float occlusion=sat(.40+.34*wall+.18*light.x);
      rgb=mix(rgb,vec3(.54,.44,.54)*color+ink*occlusion,cut*exposure*(.59+.24*light.x));
      float fade=sat(1.+gap/.043);
      rgb=mix(rgb,ink*(1.-(.24-.13*light.x)*fade*fade),lamp);
    }
  }
  result=over(bg,clamp(rgb,0.,1.),alpha);
}`;

/** The kit's GPU painter on the layer, and its release. */
export interface GpuPaint {
  /** Paints one Orb's frame at `w`×`h` device pixels into the layer's lower-left corner. */
  paint: (
    frame: Parts,
    s: number,
    X: number,
    Y: number,
    w: number,
    h: number
  ) => void;
  /** Gives back its program and its context: the layer holds nothing after. */
  dispose: () => void;
}

/** The kit's GPU painter on `layer`; undefined where WebGL 2 is missing or its program won't link. */
export const orbGpu = (layer: HTMLCanvasElement): GpuPaint | undefined => {
  const gl = layer.getContext("webgl2", {
    alpha: true,
    antialias: false,
    depth: false,
    stencil: false,
    premultipliedAlpha: true,
    preserveDrawingBuffer: false,
  });
  if (gl === null) {
    return undefined;
  }
  const shader = (type: number, source: string) => {
    const made = gl.createShader(type);
    if (made !== null) {
      gl.shaderSource(made, source);
      gl.compileShader(made);
    }
    return made;
  };
  const program = gl.createProgram();
  const parts = [
    shader(gl.VERTEX_SHADER, vertex),
    shader(gl.FRAGMENT_SHADER, fragment),
  ];
  for (const part of parts) {
    if (part !== null) {
      gl.attachShader(program, part);
    }
  }
  gl.linkProgram(program);
  const dispose = () => {
    for (const part of parts) {
      gl.deleteShader(part);
    }
    gl.deleteProgram(program);
    gl.getExtension("WEBGL_lose_context")?.loseContext();
  };
  if (gl.getProgramParameter(program, gl.LINK_STATUS) !== true) {
    dispose();
    return undefined;
  }
  gl.useProgram(program);
  const at = (name: string) => gl.getUniformLocation(program, name);
  const u = {
    count: at("count"),
    stage: at("stage"),
    skin: at("skin"),
    light: at("light"),
    ink: at("ink"),
    face: at("face"),
    orb: at("orb"),
    view: at("view"),
    lens: at("lens"),
    tint: at("tint"),
  };
  const spheres = new Float32Array(16);
  const eyes = new Float32Array(16);
  const angles = new Float32Array(36);
  const colors = new Float32Array(12);
  const paint: GpuPaint["paint"] = (
    { parts: shown, sx, sy, fx, shadow },
    s,
    X,
    Y,
    w,
    h
  ) => {
    gl.viewport(0, 0, w, h);
    gl.uniform1i(u.count, shown.length);
    gl.uniform4f(u.stage, X, h - Y, s, preset.height * 0.01);
    gl.uniform4f(
      u.skin,
      sx,
      sy,
      preset.spacing * 0.00251,
      preset.depth * 0.00055
    );
    gl.uniform4f(
      u.light,
      preset.glow * 0.01,
      preset.rim * 0.01,
      shadow ? preset.shadow * 0.0037 : 0,
      preset.finish
    );
    gl.uniform4f(u.face, fx.bend, fx.shift, fx.asym, fx.droop);
    gl.uniform3f(u.ink, ink[0] / 255, ink[1] / 255, ink[2] / 255);
    for (const [i, b] of shown.entries()) {
      const j = i * 4;
      spheres[j] = b.x;
      spheres[j + 1] = b.y;
      spheres[j + 2] = b.r;
      spheres[j + 3] = b.face;
      angles.set(b.rotation, i * 9);
      eyes[j] = b.ew;
      eyes[j + 1] = b.eh;
      eyes[j + 2] = b.len;
      eyes[j + 3] = b.blend || 0.31;
      for (let k = 0; k < 3; k += 1) {
        colors[3 * i + k] = (b.color[k] ?? 0) / 255;
      }
    }
    gl.uniform4fv(u.orb, spheres);
    gl.uniform4fv(u.lens, eyes);
    gl.uniformMatrix3fv(u.view, false, angles);
    gl.uniform3fv(u.tint, colors);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };
  return { paint, dispose };
};
