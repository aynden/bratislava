import * as THREE from 'three';
import { COMMON_FRAG, COMMON_VERT, U } from './env.ts';

const FRAG = COMMON_FRAG + /* glsl */ `
varying vec3 vW; varying vec2 vL; uniform float uMode,uMaskLo; uniform sampler2D uShore; uniform vec4 uShoreBox; uniform float uInland;
vec3 wn(vec2 p,float s){ vec2 w=uWind; float t=uTime*.012; vec2 a=p*.011+w*t*1.1,b=p*.027-w.yx*t*.7+.37,c=p*.0041+w*t*.5; float e=1./256.;
  float ax=noise(a+vec2(e,0.))-noise(a-vec2(e,0.)),ay=noise(a+vec2(0.,e))-noise(a-vec2(0.,e)); float bx=noise(b+vec2(e,0.))-noise(b-vec2(e,0.)),by=noise(b+vec2(0.,e))-noise(b-vec2(0.,e)); float cx=noise(c+vec2(e,0.))-noise(c-vec2(e,0.)),cy=noise(c+vec2(0.,e))-noise(c-vec2(0.,e));
  return normalize(vec3(-(ax*.9+bx*.6+cx*1.4)*s,1.,-(ay*.9+by*.6+cy*1.4)*s)); }
void main(){
  if(uMode>1.5){ vec2 c=floor((vec2(vL.x,-vL.y)+2000.)/1000.); if(c.x>=0.&&c.x<4.&&c.y>=0.&&c.y<4.){ float b=c.y*4.+c.x; if(mod(floor(uMaskLo/exp2(b)),2.)>.5) discard; } }
  vec3 V=normalize(cameraPosition-vW); float px=max(length(dFdx(vW)),length(dFdy(vW))); float chop=mix(.45,1.7,uWave)*(uInland>.5?.5:1.); float fade=1./(1.+px*.09);
  vec3 N=wn(vW.xz,chop*(.25+.75*fade)*1.7);
  float sd=texture(uShore,(vW.xz-uShoreBox.xy)/uShoreBox.zw).r; if(uInland>.5) sd=.12;
  vec3 shallow=vec3(.105,.205,.215), mid=vec3(.046,.122,.152), deep=vec3(.024,.070,.104); vec3 wc=mix(shallow,mid,smoothstep(0.,.13,sd)); wc=mix(wc,deep,smoothstep(.2,1.,sd)); wc*=.94+.12*noise(vW.xz*.0006+uCloudOff*.3);
  float fr=.025+.975*pow(1.-max(dot(N,V),0.),5.); vec3 R=reflect(-V,N); R.y=abs(R.y);
  float sh=shadowAt(vW,vec3(0.,1.,0.))*cloudShadow(vW);
  vec3 c=wc*(uSunCol*(.22+.5*max(uSunDir.y,0.))*(.35+.65*sh)+uSkyCol*1.05); c=mix(c,sky(R)*(.72+.28*sh),clamp(fr*1.25+.06,0.,1.));
  vec3 Hv=normalize(V+uSunDir); float sp=pow(max(dot(N,Hv),0.),mix(90.,420.,fade)); float gl=pow(max(dot(wn(vW.xz*2.3+9.,chop*2.4),Hv),0.),600.)*fade; c+=uSunCol*(sp*.5+gl*2.6)*sh*(1.-uCloud*.8)*smoothstep(-.02,.1,uSunDir.y);
  vec3 Hm=normalize(V+uMoonDir); c+=vec3(.5,.6,.85)*uMoon*pow(max(dot(N,Hm),0.),160.)*.35;
  ${'' /* city glow lies along the shore after dark */}
  vec2 vd=normalize(cameraPosition.xz-vW.xz); vec2 rp=vec2(dot(vW.xz,vec2(-vd.y,vd.x)),dot(vW.xz,vd)); float st=noise(vec2(rp.x*.011,rp.y*.0010)+N.xz*.2)*noise(vec2(rp.x*.051,rp.y*.004)+N.zx*.2+.3); c+=vec3(1.,.60,.28)*uLamps*(uInland>.5?.03:.21)*exp(-sd*46.)*smoothstep(.05,.8,st)*(.6+.8*N.x*N.x*40.);
  if(uInland<.5){ float foam=smoothstep(.035,.0,sd)*smoothstep(.42,.75,noise(vW.xz*.02+vec2(uTime*.01,sin(uTime*.4)*.02)))*smoothstep(14.,2.,px); c+=vec3(.8)*foam*.22*(uSunCol*.2+uSkyCol);
    float cap=smoothstep(.80-uWave*.16,.94-uWave*.1,noise(vW.xz*.016+uWind*uTime*.006)*.6+noise(vW.xz*.06-uWind*uTime*.02)*.4)*smoothstep(8.,1.,px)*uWave; c+=vec3(.75)*cap*(uSunCol*.18+uSkyCol*.5); }
  if(uXray>.01) c=mix(c,c*.3+vec3(.008,.016,.026),uXray);
  gl_FragColor=vec4(fog(c,vW,cameraPosition),1.);
}`;
const VERT = COMMON_VERT + 'attribute vec4 pos4; varying vec3 vW; varying vec2 vL; void main(){ vec4 w=modelMatrix*vec4(pos4.xyz,1.); vW=w.xyz; vL=pos4.xz*2047.9375; gl_Position=projectionMatrix*viewMatrix*w; }';
export const shore = { uShore: { value: null as THREE.Texture | null }, uShoreBox: { value: new THREE.Vector4(0, 0, 1, 1) } };
export function waterMaterial(kind: 'sea' | 'inland' | 'far') {
  const m = new THREE.ShaderMaterial({ uniforms: { ...U, ...shore, uInland: { value: kind === 'sea' ? 0 : 1 }, uMode: { value: kind === 'far' ? 2 : 0 }, uMaskLo: { value: 0 } }, vertexShader: VERT, fragmentShader: FRAG });
  if (kind === 'sea') { m.polygonOffset = true; m.polygonOffsetFactor = 2.5; m.polygonOffsetUnits = 16; } else m.side = THREE.DoubleSide;
  return m;
}
