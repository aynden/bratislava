import * as THREE from 'three';

const FS = 'varying vec2 vUv; void main(){ vUv=uv; gl_Position=vec4(position.xy,0.,1.); }';
/** HDR pipeline: scene → AO → bloom pyramid → grade, with a tilt-shift focal plane for the miniature feel. */
export class Post {
  private quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2)); private scene = new THREE.Scene(); private cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  rt!: THREE.WebGLRenderTarget; private ao!: THREE.WebGLRenderTarget; private ao2!: THREE.WebGLRenderTarget; private mips: THREE.WebGLRenderTarget[] = []; private ups: THREE.WebGLRenderTarget[] = [];
  aoOn = true; bloomOn = true; dof = 1; dofMax = 1; samples = 4; w = 1; h = 1;
  private mDown = this.mat(`uniform sampler2D t; uniform vec2 px; uniform float first; varying vec2 vUv; void main(){ vec3 c=vec3(0.); float w=0.; for(int x=-1;x<=1;x++)for(int y=-1;y<=1;y++){ vec2 o=vec2(x,y); vec3 s=texture2D(t,vUv+o*px).rgb; if(first>.5){ s=min(s,vec3(24.)); } float k=(x==0?2.:1.)*(y==0?2.:1.); if(first>.5) k/=1.+dot(s,vec3(.3)); c+=s*k; w+=k; } gl_FragColor=vec4(c/w,1.); }`, { t: null, px: new THREE.Vector2(), first: 0 });
  private mUp = this.mat(`uniform sampler2D t,b; uniform vec2 px; varying vec2 vUv; void main(){ vec3 c=vec3(0.); float w=0.; for(int x=-1;x<=1;x++)for(int y=-1;y<=1;y++){ float k=(x==0?2.:1.)*(y==0?2.:1.); c+=texture2D(t,vUv+vec2(x,y)*px).rgb*k; w+=k; } gl_FragColor=vec4(texture2D(b,vUv).rgb+c/w,1.); }`, { t: null, b: null, px: new THREE.Vector2() });
  private mAo = this.mat(`precision highp float; uniform highp sampler2D d; uniform vec2 px; uniform mat4 ip; uniform float rad,near,far; varying vec2 vUv;
    vec3 vp(vec2 u){ u=(floor(u/px+.25)+.5)*px; float z=texture2D(d,u).r; vec4 p=ip*vec4(vec3(u,z)*2.-1.,1.); return p.xyz/p.w; }
    void main(){ float z=texture2D(d,vUv).r; if(z>=.99999){ gl_FragColor=vec4(1.); return; } vec3 P=vp(vUv); vec3 r=vp(vUv+vec2(px.x,0.))-P,l=P-vp(vUv-vec2(px.x,0.)),u=vp(vUv+vec2(0.,px.y))-P,b=P-vp(vUv-vec2(0.,px.y)); vec3 dx=abs(r.z)<abs(l.z)?r:l,dy=abs(u.z)<abs(b.z)?u:b; vec3 N=normalize(cross(dx,dy));
      float a=fract(52.9829*fract(dot(gl_FragCoord.xy,vec2(.06711056,.00583715))))*6.283; float occ=0.; float sr=clamp(rad/(-P.z)*.9*(1./px.y),3.,64.)*1.;
      for(int i=0;i<11;i++){ float t=(float(i)+.5)/11.; float an=a+float(i)*2.39996; vec2 o=vec2(cos(an),sin(an))*sr*sqrt(t)*px; vec3 v=vp(vUv+o)-P; float L=length(v); float k=max(0.,dot(N,v/max(L,1e-3))-.07); occ+=k*smoothstep(1.,.0,L/(rad*2.4)); }
      gl_FragColor=vec4(vec3(clamp(1.-occ/11.*2.5,0.,1.)),1.); }`, { d: null, px: new THREE.Vector2(), ip: new THREE.Matrix4(), rad: 20, near: 1, far: 2 });
  private mBlur = this.mat(`uniform sampler2D t; uniform highp sampler2D d; uniform vec2 px; uniform float near,far; varying vec2 vUv; float lz(float z){return near*far/(far-z*(far-near));} void main(){ float c=0.,w=0.,z0=lz(texture2D(d,vUv+px*.12).r); for(int x=-2;x<=1;x++)for(int y=-2;y<=1;y++){ vec2 u=vUv+(vec2(x,y)+.5)*px; float z=lz(texture2D(d,u+px*.12).r); float k=exp(-abs(z-z0)/(z0*.006)); c+=texture2D(t,u).r*k; w+=k; } gl_FragColor=vec4(vec3(c/max(w,1e-4)),1.); }`, { t: null, d: null, px: new THREE.Vector2(), near: 1, far: 2 });
  private mOut = this.mat(`precision highp float; uniform sampler2D t,a,b,m1,m2; uniform highp sampler2D d; uniform float bloom,aoK,night,dof,time,expo,warm,near,far,foc,flash; uniform vec2 res; varying vec2 vUv;
    float lz(float z){return near*far/(far-z*(far-near));}
    vec3 agx(vec3 v){ const mat3 M=mat3(.842479062253094,.0423282422610123,.0423756549057051,.0784335999999992,.878468636469772,.0784336,.0792237451477643,.0791661274605434,.879142973793104); v=M*v; v=clamp((log2(max(v,1e-10))+12.47393)/16.5,0.,1.); vec3 x2=v*v,x4=x2*x2; v=15.5*x4*x2-40.14*x4*v+31.96*x4-6.868*x2*v+.4298*x2+.1191*v-.00232; float l=dot(v,vec3(.2126,.7152,.0722)); v=pow(max(v,0.),vec3(mix(1.36,1.16,night))); v=l+(v-l)*mix(1.30,1.55,night); v=clamp(v,0.,1.); const mat3 I=mat3(1.19687900512017,-.0528968517574562,-.0529716355144438,-.0980208811401368,1.15190312990417,-.0980434501171241,-.0990297440797205,-.0989611768448433,1.15107367264116); return I*v; }
    void main(){ vec2 p=vUv-.5; float z=lz(texture2D(d,vUv).r); vec3 c=texture2D(t,vUv).rgb; float ao=mix(1.,texture2D(a,vUv).r,aoK); c*=mix(vec3(1.),vec3(ao,ao*.985+.015,ao*.96+.04),1.);
      float df=dof*.8*smoothstep(.2,.7,abs(z-foc)/foc*1.6+abs(p.y)*.34-.10); if(df>.01){ vec3 b1=texture2D(m1,vUv).rgb,b2=texture2D(m2,vUv).rgb; vec3 bl=mix(c,b1,smoothstep(0.,.55,df)); bl=mix(bl,b2,smoothstep(.55,1.2,df)); c=bl; }
      vec3 g=texture2D(b,vUv).rgb; c+=g*bloom; c*=expo; c+=flash*vec3(.05,.055,.07);
      float v=dot(p*vec2(.9,1.),p*vec2(.9,1.)); c*=1.-v*.42; c=agx(c); c=mix(c,c*vec3(1.03,1.0,.955)+vec3(.0,.002,.006),warm); c=clamp(c,0.,1.); c=pow(c,vec3(1.));
      float n=fract(sin(dot(gl_FragCoord.xy+fract(time)*61.,vec2(12.9898,78.233)))*43758.5453); c+=(n-.5)*.0125; gl_FragColor=vec4(c,1.); }`,
    { t: null, a: null, b: null, m1: null, m2: null, d: null, bloom: 0.05, aoK: 1, night: 0, dof: 1, time: 0, expo: 1, warm: 1, near: 1, far: 2, foc: 1, res: new THREE.Vector2(), flash: 0 });
  constructor(private r: THREE.WebGLRenderer) { this.quad.frustumCulled = false; this.scene.add(this.quad); }
  private mat(fs: string, u: Record<string, any>) { return new THREE.ShaderMaterial({ vertexShader: FS, fragmentShader: fs, uniforms: Object.fromEntries(Object.entries(u).map(([k, v]) => [k, { value: v }])), depthTest: false, depthWrite: false, toneMapped: false }); }
  size(w: number, h: number) {
    this.w = w; this.h = h; for (const x of [this.rt, this.ao, this.ao2, ...this.mips, ...this.ups]) x?.dispose();
    const mk = (a: number, b: number, extra: any = {}) => new THREE.WebGLRenderTarget(Math.max(1, a | 0), Math.max(1, b | 0), { type: THREE.HalfFloatType, depthBuffer: false, ...extra });
    this.rt = mk(w, h, { depthBuffer: true, samples: this.samples }); this.rt.depthTexture = new THREE.DepthTexture(w, h, THREE.UnsignedIntType); this.ao = mk(w / 2, h / 2, { type: THREE.UnsignedByteType }); this.ao2 = mk(w / 2, h / 2, { type: THREE.UnsignedByteType });
    this.mips = []; this.ups = []; let a = w / 2, b = h / 2; for (let i = 0; i < 6 && a > 8 && b > 8; i++, a /= 2, b /= 2) { this.mips.push(mk(a, b)); this.ups.push(mk(a, b)); }
  }
  private pass(m: THREE.ShaderMaterial, to: THREE.WebGLRenderTarget | null) { this.quad.material = m; this.r.setRenderTarget(to); this.r.render(this.scene, this.cam); }
  render(scene: THREE.Scene, cam: THREE.PerspectiveCamera, o: { night: number; dist: number; time: number; expo: number; flash: number }) {
    const r = this.r; r.setRenderTarget(this.rt); r.clear(); r.render(scene, cam); const D = this.rt.depthTexture;
    if (this.aoOn) { let u = this.mAo.uniforms; u.d.value = D; u.px.value.set(1 / this.w, 1 / this.h); u.ip.value.copy(cam.projectionMatrixInverse); u.rad.value = Math.min(90, 10 + o.dist * 0.0035); this.pass(this.mAo, this.ao); u = this.mBlur.uniforms; u.t.value = this.ao.texture; u.d.value = D; u.px.value.set(2 / this.w, 2 / this.h); u.near.value = cam.near; u.far.value = cam.far; this.pass(this.mBlur, this.ao2); }
    let src: THREE.WebGLRenderTarget = this.rt; this.mips.forEach((m, i) => { const u = this.mDown.uniforms; u.t.value = src.texture; u.px.value.set(1 / src.width, 1 / src.height); u.first.value = i === 0 ? 1 : 0; this.pass(this.mDown, m); src = m; });
    let up = this.mips[this.mips.length - 1]; for (let i = this.mips.length - 2; i >= 0; i--) { const u = this.mUp.uniforms; u.t.value = up.texture; u.b.value = this.mips[i].texture; u.px.value.set(1 / up.width, 1 / up.height); this.pass(this.mUp, this.ups[i]); up = this.ups[i]; }
    const u = this.mOut.uniforms; u.t.value = this.rt.texture; u.d.value = D; u.a.value = this.ao2.texture; u.b.value = up.texture; u.m1.value = this.mips[0].texture; u.m2.value = (this.mips[1] ?? this.mips[0]).texture; u.bloom.value = this.bloomOn ? 0.014 + 0.062 * o.night : 0; u.aoK.value = this.aoOn ? 0.92 - 0.35 * o.night : 0; u.night.value = o.night; u.dof.value = this.dof * this.dofMax; u.time.value = o.time; u.expo.value = o.expo; u.warm.value = 1 - o.night * 0.5; u.near.value = cam.near; u.far.value = cam.far; u.foc.value = o.dist; u.flash.value = o.flash; u.res.value.set(this.w, this.h);
    this.pass(this.mOut, null);
  }
}
