import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { Catalog, chart, isTerraform, type SourceFile } from '../engine/src/index.ts';

/*
 * Prints the flow of a folder as text:
 *   npm run chart -- ../aung-assistant
 */
const catalogDir = new URL('../engine/catalog/', import.meta.url);
const json = async (file: string) => JSON.parse(await readFile(new URL(`${file}.json`, catalogDir), 'utf8'));
export const openCatalog = async () => new Catalog(await json('index'), json);

export async function readFolder(folder: string): Promise<SourceFile[]> {
  const files: SourceFile[] = [];
  for (const entry of await readdir(folder, { recursive: true, withFileTypes: true })) {
    const path = relative(folder, join(entry.parentPath, entry.name)).replaceAll('\\', '/');
    if (entry.isFile() && !/(^|\/)(node_modules|\.terraform|\.git)\//.test(path) && (isTerraform(path) || /\.(tftpl|tpl)$/.test(path))) files.push({ path, text: await readFile(join(folder, path), 'utf8') });
  }
  return files;
}

if (process.argv[1]?.endsWith('chart.ts')) {
  const from = performance.now();
  const { flows } = await chart(await readFolder(process.argv[2]), await openCatalog());
  console.log(`${flows.length} flows in ${Math.round(performance.now() - from)} ms`);
  for (const flow of flows.slice(0, Number(process.argv[3] ?? 5))) {
    console.log(`\n=== ${flow.root || '(root)'}: ${flow.nodes.length} boxes, ${flow.edges.length} arrows, ${flow.resources.length} resources, ${flow.off.length} off, ${flow.problems.length} problems`);
    const name = (id: string) => {
      const n = flow.nodes.find((x) => x.id === id)!;
      return `${n.service}${n.name ? ` "${n.name}"` : ''}${n.count > 1 ? ` x${n.count}` : ''}${n.role === 'service' ? '' : ` [${n.role}]`}`;
    };
    for (const e of flow.edges) console.log(`  ${name(e.from)} --${e.label || '-'}${e.kind === 'flow' ? '' : ` (${e.kind})`}--> ${name(e.to)}`);
    const linked = new Set(flow.edges.flatMap((e) => [e.from, e.to]));
    const alone = flow.nodes.filter((n) => !linked.has(n.id));
    if (alone.length) console.log(`  alone: ${alone.map((n) => `${name(n.id)} (${n.kind})`).join(', ')}`);
    for (const f of flow.frames) console.log(`  frame ${f.kind} "${f.name}"${f.parent ? ` in ${f.parent}` : ''}: ${flow.nodes.filter((n) => n.frame === f.id).map((n) => name(n.id)).join(', ')} (${f.parts.length} parts)`);
    if (flow.off.length) console.log(`  off: ${flow.off.join(', ')}`);
    if (flow.unlisted.length) console.log(`  not in the lists: ${flow.unlisted.join(', ')}`);
    const lost = flow.resources.filter((r) => r.mode === 'managed' && !r.on.length);
    if (lost.length) console.log(`  nowhere: ${lost.map((r) => r.address).join(', ')}`);
    for (const p of flow.problems.slice(0, 5)) console.log(`  problem ${p.file}:${p.line} ${p.message}`);
  }
}
