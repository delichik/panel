import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { messages } from './index';

const SRC = join(process.cwd(), 'src');

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name)) out.push(full);
  }
  return out;
}

describe('i18n static key coverage', () => {
  it('every literal t() key exists in en and zh-CN', () => {
    const missingEn = new Map<string, string[]>();
    const missingZh = new Map<string, string[]>();
    for (const file of walk(SRC)) {
      const text = readFileSync(file, 'utf8');
      const rel = relative(SRC, file);
      const re = /\bt\(\s*['"]([A-Za-z0-9_.\-]+)['"]/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(text))) {
        const key = m[1];
        if (!(key in messages.en)) {
          const list = missingEn.get(key) ?? [];
          if (!list.includes(rel)) list.push(rel);
          missingEn.set(key, list);
        }
        if (!(key in messages['zh-CN'])) {
          const list = missingZh.get(key) ?? [];
          if (!list.includes(rel)) list.push(rel);
          missingZh.set(key, list);
        }
      }
      const reTemplate = /\bt\(\s*`([^`$]+)`/g;
      while ((m = reTemplate.exec(text))) {
        const key = m[1];
        if (!(key in messages.en)) missingEn.set(key, [...(missingEn.get(key) ?? []), rel]);
        if (!(key in messages['zh-CN'])) missingZh.set(key, [...(missingZh.get(key) ?? []), rel]);
      }
    }
    const fmt = (map: Map<string, string[]>) =>
      [...map.entries()].map(([k, files]) => `${k} <- ${files.join(', ')}`).join('\n');
    expect(`MISSING EN:\n${fmt(missingEn)}\nMISSING ZH-CN:\n${fmt(missingZh)}`).toBe(
      'MISSING EN:\n\nMISSING ZH-CN:\n',
    );
  });
});
