import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { chart, type Flow } from '../engine/src/index.ts';
import { UTILITY } from '../engine/src/catalog.ts';
import { openCatalog, readFolder } from './chart.ts';

/*
 * Draws every Terraform folder below the given ones and reports what looks wrong:
 *   node --import tsx scripts/check-corpus.ts <folder> ...
 */
const catalog = await openCatalog();
const totals = { flows: 0, boxes: 0, arrows: 0, resources: 0, nowhere: 0, alone: 0, slowest: 0 };
const alone = new Map<string, number>();
const failures: string[] = [];
const lost = new Set<string>();
const unlisted = new Set<string>();

function look(flow: Flow) {
  totals.flows++;
  totals.boxes += flow.nodes.length;
  totals.arrows += flow.edges.length;
  totals.resources += flow.resources.filter((r) => r.mode === 'managed').length;
  for (const r of flow.resources) if (r.mode === 'managed' && !r.on.length && !UTILITY.test(r.type)) lost.add(`${flow.root}: ${r.address}`);
  const linked = new Set(flow.edges.flatMap((e) => [e.from, e.to]));
  for (const n of flow.nodes) {
    if (linked.has(n.id)) continue;
    totals.alone++;
    const type = flow.resources.find((r) => r.address === n.id)?.type ?? n.id;
    alone.set(type, (alone.get(type) ?? 0) + 1);
  }
  for (const t of flow.unlisted) unlisted.add(t);
}

for (const folder of process.argv.slice(2)) {
  for (const entry of (await readdir(folder, { withFileTypes: true })).filter((e) => e.isDirectory())) {
    const at = join(folder, entry.name);
    const from = performance.now();
    try {
      for (const flow of (await chart(await readFolder(at), catalog)).flows) look(flow);
    } catch (error) {
      failures.push(`${entry.name}: ${(error as Error).stack?.split('\n').slice(0, 3).join(' | ')}`);
    }
    totals.slowest = Math.max(totals.slowest, Math.round(performance.now() - from));
  }
}
totals.nowhere = lost.size;
console.log(JSON.stringify(totals));
console.log('alone:', [...alone].sort((a, b) => b[1] - a[1]).slice(0, 45).map(([t, n]) => `${t} ${n}`).join(', '));
if (lost.size) console.log('nowhere:', [...lost].slice(0, 15).join('; '));
if (unlisted.size) console.log('not in the lists:', [...unlisted].slice(0, 40).join(' '));
if (failures.length) console.log(`FAILED ${failures.length}:\n${failures.slice(0, 10).join('\n')}`);
