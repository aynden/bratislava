import * as THREE from 'three';
import { U, makeNoise } from './env.ts';
import { City } from './tiles.ts';
import { CameraRig } from './camera.ts';
import { Post } from './post.ts';
import { depthMaterial } from './buildings.ts';
import { SETTINGS, TIERS, guessTier, type Tier } from './device.ts';
import { treeUniforms } from './trees.ts';

export class SoftwareOnly extends Error {}
/** Renderer, shadow pass and frame loop. Knows nothing about data. */
export class Engine {
  r: THREE.WebGLRenderer; scene = new THREE.Scene(); city = new City(); rig: CameraRig; post: Post;
  private sCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 2); private sRT!: THREE.WebGLRenderTarget; private sScene = new THREE.Scene();
  onFrame: ((dt: number, t: number) => void)[] = []; casters: THREE.Object3D[] = []; fps = 60; frameMs = 16; night = 0; exposure = 1; time = 0; tier: Tier = 'high'; gpu = ''; private scale = 1; private auto = true; private slow = 0; private fast = 0; private ceiling = 3; private settle = 0; get quality() { return this.tier; } flash = 0; paused = false;
  frustum = new THREE.Frustum();
  constructor(public canvas: HTMLCanvasElement, allowSoftware = false) {
    this.r = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance', stencil: false, depth: false }); this.r.autoClear = false; this.r.outputColorSpace = THREE.LinearSRGBColorSpace; this.r.toneMapping = THREE.NoToneMapping; this.r.info.autoReset = false; this.r.sortObjects = true;
    const gl = this.r.getContext(), dbg = gl.getExtension('WEBGL_debug_renderer_info'); this.gpu = String(gl.getParameter(dbg ? dbg.UNMASKED_RENDERER_WEBGL : gl.RENDERER) ?? ''); if (guessTier(this.gpu) === 'software' && !allowSoftware) { this.r.dispose(); throw new SoftwareOnly(this.gpu); }
    this.post = new Post(this.r); U.uNoise.value = makeNoise(); this.rig = new CameraRig(canvas, (ray, o) => this.city.ground(ray, o), (x, z) => (this.city.heightData ? this.city.height(x, z) : 5)); this.scene.add(this.city.group); this.scene.matrixAutoUpdate = false;
    const bg = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({ uniforms: { ...U, ip: { value: new THREE.Matrix4() } }, depthTest: false, depthWrite: false, vertexShader: 'varying vec3 vD; uniform mat4 ip; void main(){ vec4 a=ip*vec4(position.xy,1.,1.); vD=a.xyz/a.w-cameraPosition; gl_Position=vec4(position.xy,1.,1.); }', fragmentShader: `precision highp float; varying vec3 vD; uniform vec3 uHorizon,uZenith,uFogCol,uSunDir,uSunCol,uMoonDir; uniform float uNight,uMoon,uCloud; float h(vec3 p){return fract(sin(dot(p,vec3(12.9,78.2,37.7)))*43758.5);} void main(){ vec3 d=normalize(vD); vec3 c=mix(uFogCol,mix(uHorizon,uZenith,1.-exp(-max(d.y,0.)*4.)),smoothstep(-.02,.10,d.y)); float s=max(dot(d,uSunDir),0.); c+=uSunCol*(pow(s,1800.)*8.+pow(s,24.)*.12)*(1.-uCloud*.8); vec3 q=floor(d*420.); float st=step(.9975,h(q)); c+=st*uNight*(1.-uCloud)*.5*smoothstep(0.,.2,d.y); c+=vec3(.8,.85,1.)*smoothstep(.99985,.9999,dot(d,uMoonDir))*uNight*2.*uMoon; gl_FragColor=vec4(c,1.); }` }));
    bg.frustumCulled = false; bg.renderOrder = -100; bg.onBeforeRender = (_r, _s, cam) => { (bg.material as THREE.ShaderMaterial).uniforms.ip.value.multiplyMatrices(cam.matrixWorld, (cam as THREE.PerspectiveCamera).projectionMatrixInverse); }; this.scene.add(bg);
    addEventListener('resize', () => this.resize()); new ResizeObserver(() => this.resize()).observe(canvas.parentElement!);
  }
  private setShadow(n: number) { this.sRT?.dispose(); this.sRT = new THREE.WebGLRenderTarget(n, n, { depthBuffer: true }); const d = new THREE.DepthTexture(n, n, THREE.UnsignedIntType); d.compareFunction = THREE.LessEqualCompare; d.minFilter = d.magFilter = THREE.LinearFilter; this.sRT.depthTexture = d; U.uShadowMap.value = d; U.uShadowTexel.value = 1 / n; /* allocate now: at night the shadow pass may never run, and an unallocated depth texture makes every draw invalid */ this.r.setRenderTarget(this.sRT); this.r.clear(); this.r.setRenderTarget(null); }
  setQuality(q: Tier | 'auto') { this.auto = q === 'auto'; const g = q === 'auto' ? guessTier(this.gpu) : q; this.ceiling = 3; this.apply(g === 'software' ? 'mini' : g); }
  private apply(t: Tier) { const c = SETTINGS[t]; this.tier = t; this.post.aoOn = c.ao; this.post.samples = c.samples; this.post.dofMax = c.dof; this.city.quality = c.city; this.city.budget = c.budget; treeUniforms.uA2C.value = c.samples ? 1 : 0; if (this.sRT?.width !== c.shadow) this.setShadow(c.shadow); this.scale = 1; this.slow = this.fast = 0; this.settle = performance.now() + 2500; this.resize(); }
  resize() { const p = this.canvas.parentElement!, w = Math.max(1, p.clientWidth), h = Math.max(1, p.clientHeight), dpr = Math.min(devicePixelRatio, SETTINGS[this.tier].dpr) * this.scale; this.r.setPixelRatio(dpr); this.r.setSize(w, h, false); this.post.size(Math.round(w * dpr), Math.round(h * dpr)); this.rig.resize(w, h); U.uPx.value = (2 * Math.tan((this.rig.cam.fov * Math.PI) / 360)) / (h * dpr); }
  /** metres per CSS pixel at the focus */
  get mpp() { return (this.rig.pose.dist * 2 * Math.tan((this.rig.cam.fov * Math.PI) / 360)) / this.canvas.clientHeight; }
  private sTick = 0; private sPos = new THREE.Vector3(); private sDist = 0;
  private shadow() {
    // the map stays valid in world space, so refresh it at half rate unless the view jumped
    const jump = this.sPos.distanceTo(this.rig.focus) > this.rig.pose.dist * 0.04 || Math.abs(this.sDist / this.rig.pose.dist - 1) > 0.06; if (!jump && ++this.sTick % SETTINGS[this.tier].shadowEvery) return; this.sPos.copy(this.rig.focus); this.sDist = this.rig.pose.dist;
    const on = (U.uSunCol.value.x + U.uSunCol.value.y) * 0.5 > 0.06; U.uShadowOn.value = on ? 1 : 0; if (!on) return;
    const p = this.rig.pose, R = Math.min(Math.max(420, p.dist * 0.44), 14000) * Math.max(1, this.rig.cam.aspect * 0.62), L = U.uSunDir.value, c = this.sCam, f = this.rig.focus;
    // bias coverage away from the camera, where a tilted view sees more ground
    const a = (p.az * Math.PI) / 180, k = Math.cos((p.tilt * Math.PI) / 180) * R * 0.3, cx = f.x + Math.sin(a) * k, cz = f.z - Math.cos(a) * k; c.left = c.bottom = -R; c.right = c.top = R; c.near = 10; c.far = R * 6 + 4000; c.position.set(cx + L.x * (R * 3 + 1000), L.y * (R * 3 + 1000), cz + L.z * (R * 3 + 1000)); c.up.set(0, 1, 0); c.lookAt(cx, 0, cz); c.updateMatrixWorld(true); c.updateProjectionMatrix();
    const tx = (2 * R) / this.sRT.width, o = new THREE.Vector3(0, 0, 0).applyMatrix4(c.matrixWorldInverse), dx = o.x - Math.round(o.x / tx) * tx, dy = o.y - Math.round(o.y / tx) * tx, right = new THREE.Vector3().setFromMatrixColumn(c.matrixWorld, 0), up = new THREE.Vector3().setFromMatrixColumn(c.matrixWorld, 1); c.position.addScaledVector(right, dx).addScaledVector(up, dy); c.updateMatrixWorld(true); U.uShadowMat.value.multiplyMatrices(c.projectionMatrix, c.matrixWorldInverse); U.uShadowWorld.value = tx;
    const list = [...this.city.casters, ...this.casters.filter((o) => o.visible)], saved: [any, any, any, boolean][] = []; for (const o of list as any[]) { saved.push([o, o.material, o.parent, o.visible]); o.material = o.userData.depth ?? depthMaterial; o.visible = true; } this.sScene.children = list as any; this.sScene.matrixWorldAutoUpdate = false; this.r.setRenderTarget(this.sRT); this.r.clear(); this.r.render(this.sScene, c); this.sScene.children = []; for (const [o, m, , v] of saved) { o.material = m; o.visible = v; }
  }
  /** Advance and draw one frame. `manual` is used by the media recorder for deterministic capture. */
  frame(dt: number, now: number) { this.time += dt; U.uTime.value = this.time % 3600; this.r.info.reset(); this.rig.update(dt); const cam = this.rig.cam; this.frustum.setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse)); U.uFocusDist.value = this.rig.pose.dist; this.city.update(cam, this.frustum, this.rig.focus); for (const f of this.onFrame) f(dt, now); this.shadow(); this.post.render(this.scene, cam, { night: this.night, dist: this.rig.pose.dist, time: now / 1000, expo: this.exposure, flash: this.flash }); }
  manual = false;
  start() {
    let last = performance.now(), acc = 0, n = 0; const loop = () => {
      requestAnimationFrame(loop); if (document.hidden || this.manual) { last = performance.now(); acc = n = 0; return; } const now = performance.now(), raw = now - last; last = now; const dt = Math.min(0.1, raw / 1000); acc += raw; n++; if (acc > 500) { this.fps = (n * 1000) / acc; this.frameMs = acc / n; acc = 0; n = 0; this.adapt(now); } this.frame(dt, now);
    }; loop();
  }
  /** Every half second: shed resolution, then a tier, when frames run long; try one tier up after a long smooth spell. */
  private adapt(now: number) {
    if (!this.auto || now < this.settle || this.city.pending > 6) return; const c = SETTINGS[this.tier], i = TIERS.indexOf(this.tier);
    if (this.frameMs > 31) { this.slow += this.frameMs > 60 ? 2 : 1; this.fast = 0; } else if (this.frameMs < 18.5) { this.fast++; this.slow = Math.max(0, this.slow - 1); } else this.slow = this.fast = 0;
    if (this.slow >= 5) { this.slow = 0; if (this.scale > c.minScale + 0.01) { this.scale = Math.max(c.minScale, this.scale - 0.125); this.settle = now + 900; this.resize(); } else if (i > 0) { this.ceiling = i - 1; this.apply(TIERS[i - 1]); } }
    else if (this.fast >= 24) { this.fast = 0; if (this.scale < 1) { this.scale = Math.min(1, this.scale + 0.125); this.resize(); } else if (i < this.ceiling) this.apply(TIERS[i + 1]); }
  }
}
