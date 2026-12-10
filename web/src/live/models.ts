import * as THREE from 'three';
import { COMMON_FRAG, COMMON_VERT, U } from '../engine/env.ts';

/** Procedural miniatures. Forward is -Z, origin on the ground at the centre, metres.
 *  Vertex colour alpha = how much the instance livery tints that part; `glow`: 0 none, 1 cabin windows, 2 headlamp, 3 tail, 4/5 red/green nav, 6 strobe, 7 deck lights */
class B {
  p: number[] = []; n: number[] = []; c: number[] = []; g: number[] = [];
  private tri(a: number[], b: number[], c: number[], col: number[], tint: number, glow: number) {
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]], n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]], l = Math.hypot(n[0], n[1], n[2]) || 1;
    for (const q of [a, b, c]) { this.p.push(...q); this.n.push(n[0] / l, n[1] / l, n[2] / l); this.c.push(...col, tint); this.g.push(glow); }
  }
  quad(a: number[], b: number[], c: number[], d: number[], col: number[], tint = 0, glow = 0) { this.tri(a, b, c, col, tint, glow); this.tri(a, c, d, col, tint, glow); return this; }
  /** box with optional taper of the top: tx,tz shrink the top face, dz shifts it */
  box(x: number, y: number, z: number, w: number, h: number, l: number, hex: string, o: { tint?: number; glow?: number; tx?: number; tz?: number; dz?: number } = {}) {
    const k = new THREE.Color(hex), col = [k.r, k.g, k.b], { tint = 0, glow = 0, tx = 0, tz = 0, dz = 0 } = o, X = w / 2, Z = l / 2, a = [x - X, y, z - Z], b = [x + X, y, z - Z], c = [x + X, y, z + Z], d = [x - X, y, z + Z], A = [x - X + tx, y + h, z - Z + tz + dz], B_ = [x + X - tx, y + h, z - Z + tz + dz], C = [x + X - tx, y + h, z + Z - tz + dz], D = [x - X + tx, y + h, z + Z - tz + dz];
    this.quad(A, D, C, B_, col, tint, glow); this.quad(a, A, B_, b, col, tint, glow); this.quad(b, B_, C, c, col, tint, glow); this.quad(c, C, D, d, col, tint, glow); this.quad(d, D, A, a, col, tint, glow); return this;
  }
  /** lathe along Z: rings of [z, radius, yCentre, squash] */
  tube(x: number, rings: [number, number, number, number?][], seg: number, hex: string | ((i: number, j: number) => string), o: { tint?: number | ((i: number, j: number) => number); glow?: (i: number, j: number) => number } = {}) {
    for (let i = 0; i < rings.length - 1; i++) for (let j = 0; j < seg; j++) {
      const P = (r: [number, number, number, number?], k: number) => { const a = (k / seg) * Math.PI * 2; return [x + Math.sin(a) * r[1], r[2] + Math.cos(a) * r[1] * (r[3] ?? 1), r[0]]; }, k = new THREE.Color(typeof hex === 'string' ? hex : hex(i, j));
      this.quad(P(rings[i], j), P(rings[i + 1], j), P(rings[i + 1], j + 1), P(rings[i], j + 1), [k.r, k.g, k.b], typeof o.tint === 'function' ? o.tint(i, j) : (o.tint ?? 0), o.glow?.(i, j) ?? 0);
    } return this;
  }
  flat(pts: number[][], th: number, hex: string, tint = 0) { const k = new THREE.Color(hex), c = [k.r, k.g, k.b]; for (let i = 1; i < pts.length - 1; i++) { this.tri(pts[0], pts[i + 1], pts[i], c, tint, 0); const D = (q: number[]) => [q[0], q[1] - th, q[2]]; this.tri(D(pts[0]), D(pts[i]), D(pts[i + 1]), c, tint, 0); } return this; }
  fin(pts: number[][], hex: string, tint = 0) { const k = new THREE.Color(hex), c = [k.r, k.g, k.b]; for (let i = 1; i < pts.length - 1; i++) { this.tri(pts[0], pts[i], pts[i + 1], c, tint, 0); this.tri(pts[0], pts[i + 1], pts[i], c, tint, 0); } return this; }
  /** 3D angled rod of half-width r between points a and b */
  strut(a: number[], b: number[], r: number, hex: string, tint = 0) {
    const k = new THREE.Color(hex), c = [k.r, k.g, k.b], dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2], L = Math.hypot(dx, dy, dz) || 1;
    const fx = dx / L, fy = dy / L, fz = dz / L;
    const rx = Math.abs(fx) < 0.9 ? 1 : 0, ry = Math.abs(fx) < 0.9 ? 0 : 1, rz = 0;
    let ux = ry * fz - rz * fy, uy = rz * fx - rx * fz, uz = rx * fy - ry * fx;
    const ul = Math.hypot(ux, uy, uz) || 1; ux = (ux / ul) * r; uy = (uy / ul) * r; uz = (uz / ul) * r;
    let vx = fy * uz - fz * uy, vy = fz * ux - fx * uz, vz = fx * uy - fy * ux;
    const vl = Math.hypot(vx, vy, vz) || 1; vx = (vx / vl) * r; vy = (vy / vl) * r; vz = (vz / vl) * r;
    const pt = (o: number[], su: number, sv: number) => [o[0] + su * ux + sv * vx, o[1] + su * uy + sv * vy, o[2] + su * uz + sv * vz];
    const a0 = pt(a, -1, -1), a1 = pt(a, 1, -1), a2 = pt(a, 1, 1), a3 = pt(a, -1, 1);
    const b0 = pt(b, -1, -1), b1 = pt(b, 1, -1), b2 = pt(b, 1, 1), b3 = pt(b, -1, 1);
    this.quad(a0, a1, b1, b0, c, tint).quad(a1, a2, b2, b1, c, tint).quad(a2, a3, b3, b2, c, tint).quad(a3, a0, b0, b3, c, tint).quad(a0, a3, a2, a1, c, tint).quad(b0, b1, b2, b3, c, tint);
    return this;
  }
  build() { const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(this.n, 3)); g.setAttribute('col', new THREE.Float32BufferAttribute(this.c, 4)); g.setAttribute('glow', new THREE.Float32BufferAttribute(this.g, 1)); g.computeBoundingBox(); return g; }
}
const glass = '#20262c', bandDark = '#1b1e23', winGlass = '#28323d', dark = '#2b2d30', bellowsCol = '#c4c8cd', busBellows = '#a8aeb4', white = '#f1efe9', pantoGold = '#f2b705';
/** Single-arm roof pantograph in yellow/amber (or custom color), dir=+1 elbow trails +Z */
function pantograph(b: B, z: number, yBase: number, col = pantoGold, dir = 1) {
  b.box(0, yBase, z, 1.05, 0.14, 1.05, '#35393f');
  const y0 = yBase + 0.14, yE = yBase + 0.92, zE = z + dir * 1.2, yT = yBase + 1.56, zT = z - dir * 0.12;
  b.strut([0, y0, z], [0, yE, zE], 0.065, col);
  b.strut([-0.28, yE, zE], [0.28, yE, zE], 0.055, col);
  b.strut([-0.26, yE, zE], [-0.42, yT, zT], 0.05, col).strut([0.26, yE, zE], [0.42, yT, zT], 0.05, col);
  b.box(0, yT - 0.03, zT, 1.25, 0.07, 0.24, col);
  b.box(0, yT + 0.03, zT - 0.08, 1.72, 0.07, 0.08, '#2b2e33').box(0, yT + 0.03, zT + 0.08, 1.72, 0.07, 0.08, '#2b2e33');
}
function railcar(l: number, w: number, h: number, body: string, band: 'full' | 'stripe', roof = '#8d9194') {
  const b = new B(); b.box(0, 0.3, 0, w * 0.8, 0.8, l * 0.94, dark); b.box(0, 1.0, 0, w, h - 1.25, l, body, { tint: band === 'full' ? 0.85 : 0 }); b.box(0, h - 0.25, 0, w, 0.45, l, roof, { tx: 0.45, tz: 0.2 });
  b.box(0, h * 0.5, 0, w + 0.06, h * 0.24, l * 0.95, glass, { glow: 1 }); if (band === 'stripe') b.box(0, 1.15, 0, w + 0.08, 0.5, l * 0.995, '#ffffff', { tint: 1 });
  b.box(0, h * 0.46, -l / 2 - 0.04, w * 0.8, h * 0.3, 0.1, glass); b.box(-w * 0.3, 1.2, -l / 2 - 0.06, 0.4, 0.3, 0.14, '#fff', { glow: 2 }).box(w * 0.3, 1.2, -l / 2 - 0.06, 0.4, 0.3, 0.14, '#fff', { glow: 2 }); b.box(-w * 0.3, 1.2, l / 2 + 0.06, 0.4, 0.3, 0.14, '#a00', { glow: 3 }).box(w * 0.3, 1.2, l / 2 + 0.06, 0.4, 0.3, 0.14, '#a00', { glow: 3 });
  for (const z of [-0.28, 0, 0.28]) b.box(0, h + 0.12, z * l, w * 0.5, 0.28, l * 0.12, '#73777a'); return b;
}
/** Multi-section low-floor articulated tram: livery lower skirt & roof fascia, dark charcoal window band, light-grey bellows, sloped cabs, yellow roof pantograph. */
function articTram(sections: 3 | 5) {
  const b = new B(), w = 2.52;
  const mods: [number, number][] = sections === 5
    ? [[-11.9, 6.2], [-5.45, 5.1], [0, 4.2], [5.45, 5.1], [11.9, 6.2]]
    : [[-7.35, 6.5], [0, 6.6], [7.35, 6.5]];
  const joints = sections === 5 ? [-8.4, -2.5, 2.5, 8.4] : [-3.7, 3.7];
  const halfL = sections === 5 ? 15.0 : 10.6;
  for (const zj of joints) {
    b.box(0, 0.30, zj, w - 0.16, 2.98, 0.84, bellowsCol);
    b.box(0, 0.32, zj, w - 0.12, 2.94, 0.14, '#9aa0a7');
  }
  for (let i = 0; i < mods.length; i++) {
    const [z, L] = mods[i], isFront = i === 0, isRear = i === mods.length - 1;
    const bodyL = isFront || isRear ? L - 0.75 : L;
    const bodyZ = isFront ? z + 0.375 : isRear ? z - 0.375 : z;
    // Bogie / underframe on wheeled modules
    if (isFront || isRear || (sections === 5 && (i === 1 || i === 3)) || sections === 3) {
      b.box(0, 0.08, bodyZ, w * 0.82, 0.28, Math.min(3.4, bodyL * 0.62), '#22252a');
    }
    // Livery lower skirt, dark charcoal upper band, glowing glass panes, livery roof cantrail & fairing
    b.box(0, 0.32, bodyZ, w, 0.72, bodyL, '#ffffff', { tint: 1 });
    b.box(0, 1.04, bodyZ, w, 1.72, bodyL, bandDark);
    b.box(0, 1.20, bodyZ, w + 0.04, 1.36, bodyL * 0.90, winGlass, { glow: 1 });
    b.box(0, 2.76, bodyZ, w, 0.56, bodyL, '#ffffff', { tint: 1 });
    b.box(0, 3.32, bodyZ, w - 0.14, 0.18, bodyL * 0.96, '#ffffff', { tint: 0.92, tx: 0.22, tz: 0.1 });
    b.box(0, 3.44, bodyZ, 1.45, 0.16, bodyL * 0.45, '#595e64');
  }
  // Sloped front cab (-Z) and rear cab (+Z)
  for (const sgn of [-1, 1]) {
    const endZ = sgn * halfL, cabZ = endZ - sgn * 0.42;
    b.box(0, 0.32, cabZ, w, 0.72, 0.88, '#ffffff', { tint: 1, tz: 0.18, dz: -sgn * 0.18, tx: 0.06 });
    b.box(0, 1.04, cabZ - sgn * 0.10, w - 0.06, 1.72, 0.74, bandDark, { tz: 0.26, dz: -sgn * 0.26, tx: 0.10 });
    b.box(0, 1.18, endZ + sgn * 0.02, w * 0.78, 1.32, 0.14, winGlass, { glow: 1 });
    b.box(0, 2.54, endZ + sgn * 0.05, 1.45, 0.22, 0.08, '#f5a623', { glow: 1 });
    b.box(0, 2.76, cabZ - sgn * 0.24, w - 0.10, 0.56, 0.56, '#ffffff', { tint: 1, tz: 0.18, dz: -sgn * 0.18, tx: 0.12 });
    const glow = sgn < 0 ? 2 : 3, lCol = sgn < 0 ? '#fff' : '#b80000';
    for (const sx of [-0.84, 0.84]) b.box(sx, 0.62, endZ + sgn * 0.04, 0.34, 0.22, 0.12, lCol, { glow });
  }
  pantograph(b, sections === 5 ? 5.2 : 0, 3.50, pantoGold, 1);
  return b;
}
/** Commuter / regional passenger coach: livery lower body & cantrail, light upper body, dark charcoal window band, glowing windows. */
function commuterCoach() {
  const b = new B(), l = 24.5, w = 3.05;
  b.box(0, 0.25, 0, w * 0.84, 0.75, l * 0.94, dark);
  b.box(0, 0.95, 0, w, 1.15, l, '#ffffff', { tint: 0.95 });
  b.box(0, 2.10, 0, w, 1.78, l, '#ecebe6', { tint: 0.08 });
  b.box(0, 2.16, 0, w + 0.03, 1.18, l * 0.96, bandDark);
  b.box(0, 2.28, 0, w + 0.06, 0.92, l * 0.92, winGlass, { glow: 1 });
  b.box(0, 3.50, 0, w + 0.02, 0.36, l * 0.995, '#ffffff', { tint: 0.9 });
  b.box(0, 3.88, 0, w, 0.38, l, '#8e9398', { tx: 0.42, tz: 0.2 });
  for (const z of [-7.0, 0, 7.0]) b.box(0, 4.22, z, 1.6, 0.24, 2.8, '#6c7075');
  for (const sx of [-0.95, 0.95]) b.box(sx, 1.25, l / 2 + 0.05, 0.36, 0.28, 0.12, '#a00', { glow: 3 });
  return b;
}
/** Commuter / regional lead locomotive or EMU cab car: aerodynamic livery nose, dark cab wrap, roof pantograph. */
function commuterLoco() {
  const b = new B(), l = 21.5, w = 3.05;
  b.box(0, 0.25, 0.4, w * 0.84, 0.75, l * 0.90, dark);
  b.box(0, 0.95, 0.9, w, 1.22, l - 1.8, '#ffffff', { tint: 0.98 });
  b.box(0, 2.17, 0.9, w, 1.72, l - 1.8, '#ecebe6', { tint: 0.12 });
  b.box(0, 2.22, 0.9, w + 0.03, 1.12, (l - 1.8) * 0.94, bandDark);
  b.box(0, 2.34, 0.9, w + 0.06, 0.86, (l - 1.8) * 0.88, winGlass, { glow: 1 });
  b.box(0, 3.50, 0.9, w + 0.02, 0.38, l - 1.8, '#ffffff', { tint: 0.92 });
  b.box(0, 3.89, 0.9, w, 0.36, l - 1.8, '#858a90', { tx: 0.42, tz: 0.25 });
  // Aerodynamic sloped front cab (-Z)
  b.box(0, 0.95, -l / 2 + 0.9, w, 1.45, 2.2, '#ffffff', { tint: 1, tz: 0.45, dz: 0.45, tx: 0.12 });
  b.box(0, 2.35, -l / 2 + 1.35, w - 0.16, 1.32, 1.6, bandDark, { tz: 0.55, dz: 0.55, tx: 0.22 });
  b.box(0, 2.52, -l / 2 + 0.52, w * 0.78, 0.95, 0.18, winGlass, { glow: 1 });
  b.box(0, 3.62, -l / 2 + 1.9, w - 0.36, 0.30, 1.0, '#ffffff', { tint: 0.95, tx: 0.25 });
  // Headlights (2 lower + 1 upper marker)
  for (const sx of [-0.95, 0.95]) b.box(sx, 1.40, -l / 2 - 0.08, 0.40, 0.28, 0.16, '#fff', { glow: 2 });
  b.box(0, 3.50, -l / 2 + 0.98, 0.36, 0.22, 0.14, '#fff', { glow: 2 });
  b.box(0, 4.22, -2.5, 1.65, 0.24, 4.2, '#696d72');
  pantograph(b, 4.2, 4.24, pantoGold, -1);
  return b;
}
/** Modern low-floor urban bus (12m standard or 18m articulated) or articulated trolleybus with twin angled roof poles. */
function bus(l: number, artic: boolean, tint: number, trolleybus = false) {
  const b = new B(), w = 2.55;
  const seg: [number, number][] = artic ? [[-l * 0.23, l * 0.54], [l * 0.31, l * 0.38]] : [[0, l]];
  if (artic) {
    const jz = l * 0.08;
    b.box(0, 0.36, jz, w - 0.14, 2.78, 1.54, busBellows);
    b.box(0, 0.38, jz, w - 0.10, 2.74, 0.16, '#777d84');
  }
  for (let si = 0; si < seg.length; si++) {
    const [z, L] = seg[si];
    // Dark chassis / lower sill
    b.box(0, 0.20, z, w - 0.18, 0.28, L * 0.96, '#23262a');
    // Livery lower body skirt
    b.box(0, 0.34, z, w, 0.78, L, '#ffffff', { tint });
    // Continuous dark charcoal upper window band + glowing tinted glass panes
    b.box(0, 1.12, z, w, 1.82, L, bandDark);
    b.box(0, 1.32, z, w + 0.04, 1.28, L * 0.92, winGlass, { glow: 1 });
    // Sleek livery roof cantrail
    b.box(0, 2.94, z, w - 0.04, 0.24, L * 0.98, '#ffffff', { tint: tint * 0.95, tx: 0.14, tz: 0.08 });
    // Roof equipment / HVAC pods
    if (artic && si === 0) {
      b.box(0, 3.16, z + L * 0.16, 2.08, 0.44, L * 0.54, '#ffffff', { tint: tint * 0.95, tx: 0.22, tz: 0.55 });
      b.box(0, 3.16, z - L * 0.36, 2.02, 0.26, L * 0.20, '#ffffff', { tint: tint * 0.92, tx: 0.20, tz: 0.25 });
    } else if (artic && si === 1) {
      b.box(0, 3.16, z - L * 0.24, 1.95, 0.24, L * 0.34, '#ffffff', { tint: tint * 0.92, tx: 0.18, tz: 0.22 });
      if (!trolleybus) b.box(0, 3.16, z + L * 0.28, 1.88, 0.24, L * 0.24, '#ffffff', { tint: tint * 0.92, tx: 0.18, tz: 0.22 });
    } else {
      b.box(0, 3.16, z + L * 0.06, 1.92, 0.34, L * 0.38, '#ffffff', { tint: tint * 0.92, tx: 0.20, tz: 0.35 });
    }
  }
  // Wheel arches & wheels (3 axles for articulated, 2 for standard)
  const axles = artic ? [-l * 0.35, -l * 0.03, l * 0.32] : [-l * 0.29, l * 0.29];
  for (const az of axles) {
    b.box(0, 0.06, az, w + 0.03, 0.88, 1.12, '#1f2226');
    b.box(0, 0.24, az, w + 0.06, 0.50, 0.56, '#9ca2a8');
  }
  // Front windshield, amber LED destination display, headlights & taillights
  b.box(0, 1.16, -l / 2 - 0.02, 2.34, 1.62, 0.08, winGlass, { glow: 1 });
  b.box(0, 2.62, -l / 2 - 0.05, 1.72, 0.24, 0.08, '#f5a623', { glow: 1 });
  for (const s of [-0.92, 0.92]) {
    b.box(s, 0.66, -l / 2 - 0.05, 0.36, 0.22, 0.10, '#fff', { glow: 2 });
    b.box(s, 0.88, l / 2 + 0.05, 0.30, 0.36, 0.10, '#b00', { glow: 3 });
  }
  // Twin angled trolley poles extending up & back from rear roof with yellow collector tips
  if (trolleybus) {
    const zBase = l * 0.19, yBase = 3.40;
    for (const sx of [-0.42, 0.42]) {
      b.box(sx, yBase - 0.06, zBase, 0.24, 0.14, 0.45, '#2b2e33');
      b.strut([sx, yBase + 0.04, zBase], [sx * 1.1, yBase + 1.78, zBase + 5.6], 0.055, '#cfd4d8');
      b.strut([sx * 1.1, yBase + 1.78, zBase + 5.6], [sx * 1.14, yBase + 2.28, zBase + 7.25], 0.055, '#f2c511');
      b.box(sx * 1.14, yBase + 2.24, zBase + 7.30, 0.18, 0.12, 0.24, '#2a2d32');
    }
  }
  return b;
}
function airliner(L: number, span: number, r: number, engines: number, o: { tProp?: boolean; tTail?: boolean; hump?: boolean } = {}) {
  const b = new B(), y = r + 1.2; b.tube(0, [[-L / 2, r * 0.08, y - r * 0.18], [-L * 0.47, r * 0.55, y - r * 0.08], [-L * 0.42, r * 0.88, y], [-L * 0.36, r, y], [L * 0.22, r, y], [L * 0.38, r * 0.62, y + r * 0.25], [L / 2, r * 0.12, y + r * 0.55]], 10, (i, j) => (i === 1 && (j === 0 || j === 9) ? glass : j >= 4 && j <= 5 ? '#c9cdd0' : white), { tint: (i) => (i >= 5 ? 0.9 : 0), glow: (i, j) => ((j === 2 || j === 7) && i >= 2 && i <= 4 ? 1 : 0) });
  const rc = L * 0.17, tc = rc * 0.3, sw = span * 0.23, z0 = -L * 0.1; for (const s of [-1, 1]) { b.flat(s > 0 ? [[0, y - r * 0.5, z0], [0, y - r * 0.5, z0 + rc], [s * span / 2, y + r * 0.15, z0 + sw + tc], [s * span / 2, y + r * 0.15, z0 + sw]] : [[0, y - r * 0.5, z0], [s * span / 2, y + r * 0.15, z0 + sw], [s * span / 2, y + r * 0.15, z0 + sw + tc], [0, y - r * 0.5, z0 + rc]], r * 0.14, '#cdd1d4'); b.box(s * span / 2, y + r * 0.1, z0 + sw + tc * 0.4, 0.5, 0.5, 0.8, '#fff', { glow: s < 0 ? 4 : 5 });
    const ty = o.tTail ? y + r * 3.1 : y + r * 0.5, ts = span * 0.17, tz = L * 0.37; b.flat(s > 0 ? [[0, ty, tz], [0, ty, tz + rc * 0.5], [s * ts, ty, tz + rc * 0.7], [s * ts, ty, tz + rc * 0.45]] : [[0, ty, tz], [s * ts, ty, tz + rc * 0.45], [s * ts, ty, tz + rc * 0.7], [0, ty, tz + rc * 0.5]], r * 0.1, '#cdd1d4');
    if (o.tProp) { b.tube(s * span * 0.2, [[z0 - 2.2, 0.15, y + r * 0.2], [z0 - 1.6, r * 0.42, y + r * 0.2], [z0 + rc * 0.5, r * 0.36, y + r * 0.2]], 8, '#d9dcde'); b.tube(s * span * 0.2, [[z0 - 1.9, 1.9, y + r * 0.2], [z0 - 1.85, 0.1, y + r * 0.2]], 10, '#7c8084'); }
    else if (o.tTail) b.tube(s * r * 1.5, [[L * 0.2, r * 0.4, y + r * 0.5], [L * 0.26, r * 0.48, y + r * 0.5], [L * 0.36, r * 0.3, y + r * 0.5]], 8, '#d4d7d9', { tint: 0.4 });
    else for (let e = 0; e < engines / 2; e++) { const ex = s * span * (0.17 + e * 0.13), ez = z0 + sw * (0.36 + e * 0.26) - L * 0.03; b.tube(ex, [[ez - r * 0.95, r * 0.5, y - r * 0.85], [ez - r * 0.5, r * 0.58, y - r * 0.85], [ez + r * 0.6, r * 0.46, y - r * 0.85], [ez + r * 1.1, r * 0.2, y - r * 0.85]], 9, '#d9dcdf', { tint: 0.35 }); } }
  b.fin([[0, y + r * 0.5, L * 0.28], [0, y + r * 3.3, L * 0.44], [0, y + r * 3.3, L * 0.5], [0, y + r * 0.6, L * 0.45]], white, 1); b.box(0, y - r - 0.15, 0, 0.5, 0.3, 0.8, '#f33', { glow: 6 }).box(0, y + r, -L * 0.05, 0.4, 0.3, 0.6, '#fff', { glow: 6 }); b.box(0, y - r * 0.3, -L * 0.49, r * 0.5, 0.3, 0.4, '#fff', { glow: 2 }); if (o.hump) b.box(0, y + r * 0.55, -L * 0.3, r * 1.2, r * 0.75, L * 0.26, white, { tx: r * 0.3, tz: 2.5 }); return b;
}
function hull(b: B, L: number, W: number, H: number, hex: string, tint = 0, bow = 0.28) { const k = new THREE.Color(hex), c = [k.r, k.g, k.b], st = L / 2, n = 6, rail: number[][] = []; for (let i = 0; i <= n; i++) { const t = i / n; rail.push([(W / 2) * Math.sqrt(1 - (1 - t) ** 2), H * (1 + 0.28 * (1 - t) ** 2), -L / 2 + t * L * bow]); } rail.push([W / 2, H, st]); for (let i = 0; i < rail.length - 1; i++) { const [a, d] = [rail[i], rail[i + 1]], lo = (q: number[]) => [q[0] * 0.8, -1.5, q[2] + (q[2] < -L / 2 + L * bow ? L * 0.02 : 0)]; b.quad(a, d, lo(d), lo(a), c, tint); const m = (q: number[]) => [-q[0], q[1], q[2]]; b.quad(m(d), m(a), m(lo(a)), m(lo(d)), c, tint); b.quad(a, m(a), m(d), d, [0.42, 0.38, 0.33], 0); } b.quad([W / 2, H, st], [-W / 2, H, st], [-W * 0.4, -1.5, st], [W * 0.4, -1.5, st], c, tint); }
function ferry() { const b = new B(); for (const s of [-2.9, 2.9]) b.box(s, -1, 0, 2, 2.6, 30, '#1f3d63', { tz: 0.6 }); b.box(0, 1.2, 0.5, 8.6, 0.7, 29, '#e9e7e0', { tz: -0.4 }); b.box(0, 1.9, 1.5, 7.8, 2.5, 22, '#f3f1ea', { tint: 0.0 }); b.box(0, 2.5, 1.5, 7.9, 1.1, 20.5, glass, { glow: 1 }); b.box(0, 4.4, 3, 6.8, 0.3, 18, '#ffffff', { tint: 1 }); b.box(0, 4.7, -3.2, 5.2, 2.1, 6, '#f3f1ea', { tz: 0.5, tx: 0.2 }); b.box(0, 5.3, -3.4, 5.3, 1, 5.6, glass, { glow: 1 }); b.box(0, 6.8, -2.5, 0.25, 3, 0.25, '#ddd').box(0, 9.6, -2.5, 0.5, 0.4, 0.5, '#fff', { glow: 6 }); b.box(-4.2, 2.6, -10, 0.4, 0.4, 0.6, '#f00', { glow: 4 }).box(4.2, 2.6, -10, 0.4, 0.4, 0.6, '#0f0', { glow: 5 }); return b; }
function container() { const b = new B(), L = 100; hull(b, L, 15, 5, '#27374a', 0.5); const pal = ['#9a4434', '#35627f', '#c08a3a', '#4b7256', '#7d8387', '#a8a294', '#5d3f55']; let k = 0; for (let z = -34; z < 34; z += 6.2) for (let x = -5.2; x <= 5.3; x += 2.6) { const h = 2 + ((k * 7) % 4); for (let y = 0; y < h; y++) b.box(x, 5 + y * 1.35, z, 2.4, 1.25, 5.6, pal[(k * 5 + y * 3) % pal.length]); k++; } b.box(0, 5, 40, 13, 12, 5, '#efeadf').box(0, 14, 39.6, 14.5, 1.6, 5, glass, { glow: 7 }); b.box(0, 17, 41, 2.6, 4, 2.6, '#27374a', { tint: 1 }); b.box(0, 8, -46, 0.4, 4, 0.4, '#ddd').box(0, 12, -46, 0.8, 0.8, 0.8, '#fff', { glow: 6 }); return b; }
function tanker() { const b = new B(); hull(b, 100, 16, 5, '#5c2b26', 0.4); b.box(0, 5.3, -6, 13, 0.6, 72, '#7c4a3d'); b.box(0, 5.9, -6, 1.2, 1, 70, '#8d8d86'); for (let z = -38; z < 28; z += 11) b.box(0, 5.8, z, 11, 0.5, 0.7, '#8d8d86'); b.box(0, 5, 38, 13.5, 10, 8, '#efeadf').box(0, 12.6, 37.4, 15, 1.6, 8, glass, { glow: 7 }); b.box(0, 15, 41, 2.6, 3.4, 2.6, '#333', { tint: 0.7 }); b.box(0, 6, -44, 0.4, 5, 0.4, '#ddd').box(0, 11, -44, 0.8, 0.8, 0.8, '#fff', { glow: 6 }); return b; }
function cruise() { const b = new B(); hull(b, 100, 13, 5, '#f4f3ee'); for (let i = 0; i < 6; i++) { b.box(0, 5 + i * 1.9, 2 + i * 0.6, 12.2 - i * 0.25, 1.9, 80 - i * 3.5, '#f7f5ef'); b.box(0, 5.6 + i * 1.9, 2 + i * 0.6, 12.4 - i * 0.25, 0.75, 78 - i * 3.5, glass, { glow: 7 }); } b.box(0, 16.4, 18, 4, 4.6, 7, '#2f5d8c', { tint: 1, tz: 1 }); b.box(0, 16.4, -20, 8, 0.4, 26, '#5fb2c2'); return b; }
function tug() { const b = new B(); hull(b, 28, 10, 3.2, '#23262b', 0.2); b.box(0, 3.2, 0, 7, 3, 12, '#a33f2c', { tint: 0.5 }).box(0, 6.2, -2, 5, 2.8, 5.5, '#efe9dc').box(0, 7, -2, 5.1, 1.1, 5.2, glass, { glow: 1 }).box(0, 6, 4, 2, 4, 2, '#23262b'); b.box(0, 9, -1, 0.3, 4, 0.3, '#ddd').box(0, 13, -1, 0.6, 0.6, 0.6, '#fff', { glow: 6 }); return b; }
function sail() { const b = new B(); hull(b, 14, 4, 1.3, '#f2efe6'); b.box(0, 1.3, 1, 2.4, 0.8, 5, '#d8c9a8'); b.box(0, 1.3, -0.6, 0.25, 17, 0.25, '#ddd'); b.fin([[0.05, 2.6, 0], [0.05, 17.5, -0.4], [0.5, 2.6, 6.2]], '#f7f4ea', 0); b.fin([[-0.05, 16, -0.8], [-0.4, 1.8, -6.4], [-0.1, 2.2, -0.8]], '#f1ede0', 0.25); return b; }
function boat() { const b = new B(); hull(b, 20, 6, 2, '#f0ede4', 0.35); b.box(0, 2, 1, 4.2, 2.2, 8, '#f4f1e9').box(0, 2.7, 0.8, 4.3, 0.9, 7.6, glass, { glow: 1 }).box(0, 4.2, 1.6, 3, 1.2, 4, '#e6e2d6'); b.box(0, 5.4, 1, 0.2, 2.2, 0.2, '#ddd').box(0, 7.5, 1, 0.5, 0.5, 0.5, '#fff', { glow: 6 }); return b; }
function fishing() { const b = new B(); hull(b, 24, 7, 2.6, '#2d5f6e', 0.3); b.box(0, 2.6, -4, 4.6, 3.4, 6, '#efe9dc').box(0, 4.2, -4.2, 4.7, 1.1, 5.7, glass, { glow: 1 }); for (const s of [-2.4, 2.4]) b.box(s, 2.6, 6, 0.3, 8, 0.3, '#c9b27a'); b.box(0, 10.2, 6, 5.2, 0.3, 0.3, '#c9b27a'); b.box(0, 6, -4, 0.25, 6, 0.25, '#ddd').box(0, 12, -4, 0.6, 0.6, 0.6, '#fff', { glow: 6 }); return b; }
function heli() { const b = new B(); b.tube(0, [[-5, 0.2, 2], [-4, 1.1, 2.1], [-1.5, 1.5, 2.4], [1.5, 1.3, 2.5], [3, 0.5, 2.9], [8, 0.18, 3.2]], 8, (i) => (i === 1 ? glass : '#e7e4dc'), { tint: (i) => (i > 2 ? 0.8 : 0.2) }); b.fin([[0, 3.1, 6.8], [0, 4.8, 8], [0, 4.8, 8.6], [0, 2.8, 8.2]], '#ddd', 1); b.box(0, 3.8, 0, 0.4, 0.8, 0.4, dark); b.box(0, 4.5, 0, 0.35, 0.1, 13.5, '#50555a').box(0, 4.5, 0, 13.5, 0.1, 0.35, '#50555a'); for (const s of [-1.1, 1.1]) b.box(s, 0.2, -0.5, 0.2, 0.2, 5.5, dark).box(s, 0.3, -1.5, 0.15, 0.9, 0.15, dark).box(s, 0.3, 1, 0.15, 0.9, 0.15, dark); b.box(0, 1.1, 0, 0.5, 0.3, 0.5, '#f33', { glow: 6 }); return b; }
function ga() { const b = new B(); b.tube(0, [[-4, 0.25, 1.4], [-3.6, 0.6, 1.5], [-1, 0.75, 1.8], [1, 0.55, 1.8], [4.2, 0.14, 1.9]], 7, white, { tint: (i) => (i > 1 ? 0.5 : 0) }); for (const s of [-1, 1]) b.flat(s > 0 ? [[0, 2.5, -1.3], [0, 2.5, 0.3], [5.4, 2.7, 0.2], [5.4, 2.7, -1]] : [[0, 2.5, -1.3], [-5.4, 2.7, -1], [-5.4, 2.7, 0.2], [0, 2.5, 0.3]], 0.15, '#e8e6df'); b.flat([[-1.7, 2, 3.4], [-1.7, 2, 4.2], [1.7, 2, 4.2], [1.7, 2, 3.4]], 0.1, '#e8e6df'); b.fin([[0, 1.9, 3], [0, 3.4, 4], [0, 3.4, 4.4], [0, 1.9, 4.3]], white, 1); b.box(0, 1.35, -4.1, 1.9, 0.1, 0.1, dark); b.box(0, 2.8, 0, 0.3, 0.2, 0.3, '#f33', { glow: 6 }); return b; }
export const MODELS: Record<string, { geo: THREE.BufferGeometry; len: number }> = Object.fromEntries(Object.entries({
  subway: [railcar(20, 3, 3.7, '#c9cccd', 'stripe'), 20], trolley: [articTram(3), 21.2], tram: [articTram(5), 30.0], coach: [commuterCoach(), 24.5], loco: [commuterLoco(), 21.5],
  bus: [bus(12.2, false, 1), 12.2], artic: [bus(18.2, true, 1), 18.2], trolleybus: [bus(18.2, true, 1, true), 18.2], shuttle: [bus(8, false, 0.9), 8], ferry: [ferry(), 30],
  narrow: [airliner(39, 35, 1.95, 2), 39], wide: [airliner(64, 60, 3, 2), 64], quad: [airliner(71, 66, 3.1, 4, { hump: true }), 71], regional: [airliner(32, 27, 1.4, 2, { tTail: true }), 32], prop: [airliner(22, 27, 1.2, 2, { tProp: true }), 22], bizjet: [airliner(20, 19, 1.05, 2, { tTail: true }), 20], ga: [ga(), 9], heli: [heli(), 13],
  container: [container(), 100], tanker: [tanker(), 100], cruise: [cruise(), 100], tug: [tug(), 28], sail: [sail(), 14], boat: [boat(), 20], fishing: [fishing(), 24],
} as Record<string, [B, number]>).map(([k, [b, l]]) => [k, { geo: b.build(), len: l }]));

const VS = COMMON_VERT + /* glsl */ `attribute vec4 col; attribute float glow; attribute vec3 iTint; attribute vec2 iState; varying vec3 vW; varying vec3 vN; varying vec4 vC; varying float vG; varying vec3 vT; varying vec2 vS;
void main(){ vec4 w=modelMatrix*instanceMatrix*vec4(position,1.); vW=w.xyz; vN=normalize(mat3(instanceMatrix)*normal); vC=col; vG=glow; vT=iTint; vS=iState; gl_Position=projectionMatrix*viewMatrix*w; }`;
const FS = COMMON_FRAG + /* glsl */ `varying vec3 vW; varying vec3 vN; varying vec4 vC; varying float vG; varying vec3 vT; varying vec2 vS; uniform float uGhost;
void main(){ vec3 N=normalize(vN); vec3 alb=mix(vC.rgb,vC.rgb*vT,vC.a); float g=floor(vG+.5); vec3 c=lit(alb,N,vW,mix(.7,1.,N.y*.5+.5)); vec3 V=normalize(cameraPosition-vW); vec3 R=reflect(-V,N); c+=sky(vec3(R.x,abs(R.y),R.z))*(g==1.?.28:.05)*pow(1.-max(dot(N,V),0.),2.)+uSunCol*pow(max(dot(R,uSunDir),0.),40.)*.12;
  c+=vT*vC.a*.10*(uSkyCol+.05); float L=uLamps; if(g==1.) c+=vec3(1.,.80,.50)*L*1.35; else if(g==7.) c+=vec3(1.,.78,.48)*L*1.5; else if(g==2.) c+=vec3(1.,.95,.82)*(L*7.+.25); else if(g==3.) c+=vec3(1.,.05,.02)*(L*3.+.1); else if(g==4.) c+=vec3(1.,.05,.04)*(L*6.+.3); else if(g==5.) c+=vec3(.1,1.,.3)*(L*5.+.3); else if(g==6.){ float s=smoothstep(.9,1.,sin(uTime*5.+vS.x*40.)); c+=vec3(1.,.9,.85)*s*(L*14.+2.); }
  c+=alb*L*.10*vC.a*vT; c+=(vec3(1.,.90,.62)*.9+c*.25)*vS.y*pow(1.-max(dot(N,V),0.),2.2);
  if(uGhost>.5){ float f=pow(1.-max(dot(N,V),0.),1.4); gl_FragColor=vec4(vT*(.40+.7*f)*(1.+uLamps*.35+uXray*1.4),(.26+.4*f)*(1.+uXray)); return; }
  gl_FragColor=vec4(fog(c,vW,cameraPosition),1.); }`;
export const vehicleMat = new THREE.ShaderMaterial({ uniforms: { ...U, uGhost: { value: 0 } }, vertexShader: VS, fragmentShader: FS });
export const ghostMat = new THREE.ShaderMaterial({ uniforms: { ...U, uGhost: { value: 1 } }, vertexShader: VS, fragmentShader: FS, transparent: true, depthTest: false, depthWrite: false, blending: THREE.NormalBlending });
export const vehicleDepth = new THREE.ShaderMaterial({ vertexShader: 'void main(){ gl_Position=projectionMatrix*viewMatrix*modelMatrix*instanceMatrix*vec4(position,1.); }', fragmentShader: 'void main(){}', colorWrite: false, polygonOffset: true, polygonOffsetFactor: 1.5, polygonOffsetUnits: 2 });

/** One GPU-instanced batch per miniature. */
export class Batch {
  mesh: THREE.InstancedMesh; n = 0; private tint: THREE.InstancedBufferAttribute; private state: THREE.InstancedBufferAttribute; cap: number;
  constructor(private geo: THREE.BufferGeometry, private ghost: boolean, private parent: THREE.Group, private reg: (o: THREE.Object3D) => void, cap = 32) { this.cap = cap; this.mesh = null!; this.tint = null!; this.state = null!; this.make(); }
  private make() {
    const g = new THREE.BufferGeometry(); for (const k of ['position', 'normal', 'col', 'glow']) g.setAttribute(k, this.geo.getAttribute(k)); this.tint = new THREE.InstancedBufferAttribute(new Float32Array(this.cap * 3), 3); this.state = new THREE.InstancedBufferAttribute(new Float32Array(this.cap * 2), 2); g.setAttribute('iTint', this.tint); g.setAttribute('iState', this.state);
    const m = new THREE.InstancedMesh(g, this.ghost ? ghostMat : vehicleMat, this.cap); m.frustumCulled = false; m.renderOrder = this.ghost ? 40 : 10; m.instanceMatrix.setUsage(THREE.DynamicDrawUsage); m.userData.depth = vehicleDepth; m.matrixAutoUpdate = false; if (this.mesh) { (m.instanceMatrix.array as Float32Array).set(this.mesh.instanceMatrix.array as Float32Array); this.parent.remove(this.mesh); this.mesh.dispose(); } this.mesh = m; this.parent.add(m); if (!this.ghost) this.reg(m);
  }
  add(m: THREE.Matrix4, c: THREE.Color, seed: number, sel: number) {
    if (this.n >= this.cap) { const t = this.tint.array.slice(0), s = this.state.array.slice(0); this.cap *= 2; this.make(); (this.tint.array as Float32Array).set(t); (this.state.array as Float32Array).set(s); }
    m.toArray(this.mesh.instanceMatrix.array as Float32Array, this.n * 16); const i = this.n++; this.tint.setXYZ(i, c.r, c.g, c.b); this.state.setXY(i, seed, sel);
  }
  flush() { const m = this.mesh; m.count = this.n; m.visible = this.n > 0; if (this.n) { for (const a of [m.instanceMatrix, this.tint, this.state]) { a.clearUpdateRanges(); a.addUpdateRange(0, this.n * a.itemSize); a.needsUpdate = true; } } this.n = 0; }
}
