import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parse } from '@cdktf/hcl2json';
import { parseHcl, type Body, type Expr } from '../engine/src/hcl.ts';

/*
 * Compares this project's parser with HashiCorp's, on every .tf file below the given folders:
 *   node --import tsx scripts/compare-parser.ts <folder> ...
 * Both must accept the same files and find the same blocks, attributes and plain values.
 */
type Json = null | string | number | boolean | Json[] | { [key: string]: Json };
let items = 0;

function compareBody(body: Body, json: Json, path: string): string | undefined {
  if (!json || typeof json !== 'object' || Array.isArray(json)) return `${path}: not a body`;
  const seen = new Set<string>();
  for (const a of body.attrs) {
    items++;
    seen.add(a.name);
    if (!(a.name in json)) return `${path}.${a.name}: only ours`;
    const differ = compareValue(a.expr, json[a.name], `${path}.${a.name}`);
    if (differ) return differ;
  }
  const groups = new Map<string, Body[]>();
  for (const b of body.blocks) {
    items++;
    seen.add(b.type);
    const key = JSON.stringify([b.type, ...b.labels]);
    groups.set(key, [...(groups.get(key) ?? []), b.body]);
  }
  for (const [key, bodies] of groups) {
    const keys = JSON.parse(key) as string[];
    let at: Json | undefined = json;
    for (const k of keys) at = at && typeof at === 'object' && !Array.isArray(at) ? at[k] : undefined;
    const name = `${path}.${keys.join('.')}`;
    if (!Array.isArray(at) || at.length !== bodies.length) return `${name}: ${bodies.length} blocks, theirs ${Array.isArray(at) ? at.length : typeof at}`;
    for (let i = 0; i < bodies.length; i++) {
      const differ = compareBody(bodies[i], at[i], name);
      if (differ) return differ;
    }
  }
  const extra = Object.keys(json).find((k) => !seen.has(k));
  return extra && `${path}.${extra}: only theirs`;
}

function compareValue(expr: Expr, json: Json, path: string): string | undefined {
  if (expr.k === 'lit') {
    // hcl2json writes "$${" back as it was
    const ours = typeof expr.v === 'string' ? expr.v.replaceAll('${', () => '$${').replaceAll('%{', '%%{') : expr.v;
    return ours === json || expr.v === json ? undefined : `${path}: ${JSON.stringify(expr.v)?.slice(0, 80)}, theirs ${JSON.stringify(json)?.slice(0, 80)}`;
  }
  if (expr.k === 'arr' && Array.isArray(json)) {
    if (expr.items.length !== json.length) return `${path}: ${expr.items.length} items, theirs ${json.length}`;
    for (let i = 0; i < json.length; i++) {
      const differ = compareValue(expr.items[i], json[i], `${path}[${i}]`);
      if (differ) return differ;
    }
  }
  if (expr.k === 'obj' && json && typeof json === 'object' && !Array.isArray(json)) {
    for (const [key, value] of expr.items) {
      if (key.k !== 'lit') continue;
      if (!(String(key.v) in json)) return `${path}.${key.v}: only ours`;
      const differ = compareValue(value, json[String(key.v)], `${path}.${key.v}`);
      if (differ) return differ;
    }
  }
  return undefined;
}

const files: string[] = [];
for (const folder of process.argv.slice(2)) {
  for (const entry of await readdir(folder, { recursive: true, withFileTypes: true })) {
    if (entry.isFile() && entry.name.endsWith('.tf') && !entry.parentPath.includes('.terraform')) files.push(join(entry.parentPath, entry.name));
  }
}

let ms = 0;
const wrong: string[] = [];
for (const file of files) {
  const src = await readFile(file, 'utf8');
  const theirs = await parse(file, src).then((json) => ({ json: json as Json }), (error: Error) => ({ error: String(error.message ?? error) }));
  const from = performance.now();
  const ours = parseHcl(src, file);
  ms += performance.now() - from;
  let differ: string | undefined;
  if ('error' in theirs) differ = ours.problems.length ? undefined : `only HashiCorp's parser refuses it: ${theirs.error.slice(0, 160)}`;
  else if (ours.problems.length) differ = `line ${ours.problems[0].line}: ${ours.problems[0].message}`;
  else differ = compareBody(ours.body, theirs.json, '');
  if (differ) wrong.push(`${file}: ${differ}`);
}
console.log(`${files.length} files, ${items} blocks and attributes, ${wrong.length} files differ, ${Math.round(ms)} ms for ours`);
for (const w of wrong.slice(0, 25)) console.log(w);
if (wrong.length) process.exitCode = 1;
