export type Tier = 'mini' | 'low' | 'medium' | 'high';
export const TIERS: Tier[] = ['mini', 'low', 'medium', 'high'];
export interface Settings { dpr: number; minScale: number; ao: boolean; samples: number; shadow: number; shadowEvery: number; city: number; budget: number; drops: number; dof: number }
/** What each tier spends. The look (light, palette, motion) stays the same; density and resolution change. */
export const SETTINGS: Record<Tier, Settings> = {
  high: { dpr: 1.75, minScale: 0.75, ao: true, samples: 4, shadow: 4096, shadowEvery: 2, city: 1, budget: 260e6, drops: 9000, dof: 1 },
  medium: { dpr: 1.25, minScale: 0.75, ao: true, samples: 4, shadow: 2048, shadowEvery: 2, city: 0.78, budget: 180e6, drops: 6000, dof: 1 },
  low: { dpr: 1.25, minScale: 0.65, ao: false, samples: 2, shadow: 2048, shadowEvery: 3, city: 0.56, budget: 110e6, drops: 3500, dof: 0.8 },
  mini: { dpr: 1.5, minScale: 0.5, ao: false, samples: 0, shadow: 1024, shadowEvery: 4, city: 0.4, budget: 70e6, drops: 1800, dof: 0 },
};
export const isPhone = () => matchMedia('(pointer: coarse)').matches && Math.min(screen.width, screen.height) < 820;
/** A starting guess only; the frame loop corrects it within seconds. */
export function guessTier(gpu: string): Tier | 'software' {
  const g = gpu.toLowerCase(), mem = (navigator as any).deviceMemory ?? 8, cores = navigator.hardwareConcurrency ?? 4;
  if (/swiftshader|llvmpipe|softpipe|basic render|software/.test(g)) return 'software';
  if (isPhone()) return /adreno \(tm\) (7[3-9]|8)|apple gpu|immortalis|xclipse/.test(g) && mem >= 6 ? 'low' : 'mini';
  if (/rtx|gtx|radeon (rx|pro)|geforce|quadro|\barc\b.*[ab]\d{3}|apple m\d/.test(g)) return /mx\d{3}|gt \d{3}|gtx (7|9)\d0m/.test(g) ? 'medium' : 'high';
  if (/intel.*(hd graphics|uhd)|mali|adreno|videocore/.test(g) || cores <= 4 || mem <= 4) return 'low';
  return 'medium'; // Iris Xe, integrated Radeon, masked strings
}
