import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { SourceRecord } from '../../../shared/model.ts';
import type { Adapter } from './adapter.ts';

export const ROOT = fileURLToPath(new URL('../../../', import.meta.url));

/** Every .ts under adapters/ that default-exports adapters is picked up. Files starting with _ are helpers. */
export async function loadAdapters(only?: RegExp): Promise<Adapter[]> {
  const dir = join(ROOT, 'server/src/adapters'), out: Adapter[] = [], seen = new Set<string>();
  for (const f of readdirSync(dir, { recursive: true }) as string[]) {
    if (!f.endsWith('.ts') || /(^|[\\/])_|\.test\.ts$/.test(f)) continue;
    try {
      const m = await import(pathToFileURL(join(dir, f)).href);
      for (const a of [m.default].flat().filter(Boolean) as Adapter[]) {
        if (only && !only.test(a.id)) continue;
        if (seen.has(a.id)) { console.error(`duplicate adapter id ${a.id} in ${f}`); continue; }
        seen.add(a.id); out.push(a);
      }
    } catch (e) { console.error(`adapter ${f} failed to load:`, e); }
  }
  return out;
}

export function loadRegistry(): SourceRecord[] {
  const dir = join(ROOT, 'registry'), out: SourceRecord[] = [];
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.json') && !x.startsWith('_')).sort()) {
    try { out.push(...(JSON.parse(readFileSync(join(dir, f), 'utf8')) as SourceRecord[])); } catch (e) { console.error(`registry ${f}:`, e); }
  }
  return out;
}
